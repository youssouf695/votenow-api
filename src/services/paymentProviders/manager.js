const db = require('../../config/database');
const {randomUUID} = require('node:crypto');
const kpay = require('./kpay');
const campay = require('./campay');
const runtime = require('./runtime');
const {outgoing} = require('../operationKinds');

const scale = 100000000n;
const active = () => process.env.PAYMENT_PROVIDER_MANAGER_ENABLED === 'true';
const unavailable = () => Object.assign(new Error('Aucun service de paiement disponible'), {status: 503, code: 'NO_PAYMENT_PROVIDER'});
const invalid = message => Object.assign(new Error(message), {status: 400});
const rails = ['mtn_momo', 'orange_money'];
const directions = ['deposit', 'payout'];
const view = `
 SELECT c.*, coalesce(service_rank.priority,c.priority) AS service_priority,
   a.provider_code,a.account_key,a.environment,a.enabled AS account_enabled,p.enabled AS provider_enabled,
   h.failures,h.suspended_until,h.updated_at AS health_updated_at, config.cooldown_seconds,config.failure_threshold
 FROM provider_capabilities c JOIN provider_accounts a ON a.id=c.account_id JOIN payment_providers p ON p.code=a.provider_code
 LEFT JOIN (SELECT a.provider_code,c.direction,min(c.priority) AS priority
   FROM provider_capabilities c JOIN provider_accounts a ON a.id=c.account_id GROUP BY a.provider_code,c.direction) service_rank
   ON service_rank.provider_code=a.provider_code AND service_rank.direction=c.direction
 LEFT JOIN provider_runtime_health h ON h.capability_id=c.id
 CROSS JOIN provider_routing_policy config
`;
const query = async (sql,replacements={},transaction) => (await db.query(sql,{replacements,transaction}))[0];
const validInt = (n,min=0,max=2147483647) => Number.isInteger(n) && n>=min && n<=max;
const uuid = id => {
  if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) throw invalid('Référence invalide');
  return id;
};
function price(amount, tariff, direction) {
  if (!validInt(amount,1) || !validInt(tariff.rate_units,0,99999999)) throw invalid('Montant ou taux invalide');
  const raw=BigInt(amount)*BigInt(tariff.rate_units);
  let fee=raw/scale+BigInt(tariff.fixed_fee);
  const remainder=raw%scale;
  if (tariff.rounding==='ceil_fee' && remainder) fee++;
  if (tariff.rounding==='round_fee' && remainder*2n>=scale) fee++;
  const floor=BigInt(tariff.min_fee);
  const ceiling=tariff.max_fee===null?null:BigInt(tariff.max_fee);
  if(fee<floor) fee=floor;
  else if(ceiling!==null&&fee>=ceiling) fee=ceiling;
  else if(tariff.rounding==='exact'&&remainder) throw Object.assign(invalid('Ce montant nécessite un arrondi non confirmé.'),{status:422});
  const other=direction==='payout'?BigInt(amount)-fee:BigInt(amount)+fee;
  if(other<1n||other>2147483647n)throw invalid('Montant calculé hors limites');
  return {gross:direction==='payout'?amount:Number(other),fee:Number(fee),net:direction==='payout'?Number(other):amount};
}

function createManager(adapters = {kpay,campay}) {
  function adapter(code) {
    const item=Object.hasOwn(adapters,code)&&adapters[code];
    if(!item)throw unavailable();
    return item;
  }
  async function select({environment,direction,amount,rail=null,phone=null,capabilityId=null,simulation=false,asOf=null,exactNet=false,customerFees=null,commercialSupplement=0,accept=null}) {
    if((exactNet && (direction!=='payout'||simulation))||!directions.includes(direction)||!validInt(amount,1)||!['sandbox','production'].includes(environment)||(rail&&!rails.includes(rail)))throw invalid('Devis invalide');
    if(asOf!==null&&(!simulation||typeof asOf!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(asOf)||!Number.isFinite(Date.parse(asOf))))throw invalid('Date avec fuseau requise');
    const rows=await query(`${view}
      WHERE a.environment=:environment AND c.direction=:direction AND (:exactNet OR :priceCustomer OR :amount BETWEEN c.min_amount AND c.max_amount)
        AND p.enabled AND a.enabled AND c.enabled AND (:rail IS NULL OR c.rail=:rail)
        AND (:capabilityId IS NULL OR c.id=:capabilityId)
      ORDER BY service_priority,a.provider_code,a.account_key,c.rail
    `,{environment,direction,amount,rail,capabilityId,exactNet,priceCustomer:customerFees!==null});
    if(simulation)rows.sort((a,b)=>a.service_priority-b.service_priority);
    else rows.sort((a,b)=>runtime.routingHealth({...a,priority:a.service_priority??a.priority}).effective_priority-
      runtime.routingHealth({...b,priority:b.service_priority??b.priority}).effective_priority);
    for(const route of rows) {
      if(!simulation&&runtime.routingHealth(route).suspended)continue;
      const driver=Object.hasOwn(adapters,route.provider_code)&&adapters[route.provider_code];
      if(!driver)continue;
      try {
        if(!driver.supports(route,{simulation})||(!simulation&&!await driver.eligible(route,phone)))continue;
      } catch (_) {continue;}
      const [version]=await query(`SELECT * FROM provider_tariff_versions WHERE capability_id=:id
        AND effective_at<=COALESCE(CAST(:asOf AS timestamptz),now())
        ORDER BY effective_at DESC LIMIT 1`,{id:route.id,asOf});
      if(!version)continue;
      let terms=version;
      if(version.source==='adapter'){
        try{terms={...version,...await driver.tariff(route)};}catch(_){continue;}
      }
      if(direction==='payout'&&!validInt(terms.rate_units,0,99999999))continue;
      let total;
      const feeBps=customerFees===null?null:(version.customer_fee_bps??customerFees);
      const customerFee=feeBps===null?null:Number((BigInt(amount)*BigInt(feeBps)+5000n)/10000n);
      const dispatched=customerFee===null?amount+commercialSupplement:amount+customerFee+commercialSupplement;
      if(!exactNet&&(!validInt(dispatched,route.min_amount,route.max_amount)||(customerFees!==null&&dispatched>1000000)))continue;
      if(exactNet){
        try{total=direction==='payout'&&driver.quoteMerchantPayout
          ? await driver.quoteMerchantPayout(route,amount,terms)
          : await driver.quoteExactNet?.(route,amount,terms);}catch{continue;}
        const merchantNet=total?.net_contract==='merchant_pays_fee_v1';
        if(!total||(!merchantNet&&total.net_contract!=='gross_less_fee_v1')||total.net!==amount||
          !validInt(total.gross,route.min_amount,route.max_amount)||!validInt(total.fee)||
          (merchantNet?(total.gross!==amount||total.cash_required!==amount+total.fee||total.payout_amount_mode!=='recipient_net'):
            total.gross-total.fee!==amount))continue;
      }else if(direction==='deposit'&&customerFee!==null){
        // The customer checkout amount is fixed by VoteNow's tariff. Provider
        // pricing is an estimate of our cost and must never inflate that amount
        // or reject small checkouts because a provider fee cannot be exact.
        let costEstimate=null;
        if(validInt(terms.rate_units,0,99999999)&&validInt(terms.fixed_fee,0)){
          let estimate=(BigInt(dispatched)*BigInt(terms.rate_units)+scale/2n)/scale+BigInt(terms.fixed_fee);
          if(validInt(terms.min_fee,0)&&estimate<BigInt(terms.min_fee))estimate=BigInt(terms.min_fee);
          if(terms.max_fee!==null&&validInt(terms.max_fee,0)&&estimate>BigInt(terms.max_fee))estimate=BigInt(terms.max_fee);
          if(estimate<=2147483647n)costEstimate=Number(estimate);
        }
        total={gross:dispatched,fee:customerFee,net:amount,provider_cost_estimate_fcfa:costEstimate};
      }else{
        total=terms.rate_units===null&&direction==='deposit'
          ? {gross:null,fee:null,net:dispatched}
          : null;
        if(!total){
          try{total=price(dispatched,terms,direction);}catch(error){if(error.status===422)continue;throw error;}
        }
      }
      const choice={
        ...total, ...(customerFee===null?{}:{customer_fee_bps:feeBps,customer_fee_fcfa:customerFee,requested_amount_fcfa:dispatched}), environment, rail:route.rail, network:driver.network(route.rail),
        provider_selection:{capability_id:route.id,account_id:route.account_id,account_key:route.account_key,
          provider_code:route.provider_code,tariff_id:version.id,direction,amount:dispatched,rail:route.rail},
        tariff_terms:{source:version.source,rate_units:terms.rate_units,fixed_fee:terms.fixed_fee,min_fee:terms.min_fee,
          max_fee:terms.max_fee,rounding:terms.rounding,effective_at:version.effective_at,
          basis:direction==='payout'?'gross':'principal',fee_mode:direction==='payout'?'deducted':
            (customerFee!==null?'votenow_customer_total_provider_cost_estimate':'provider_checkout')}
      };
      if(!accept||await accept(choice,route,driver))return choice;
    }
    throw unavailable();
  }
  function operationAdapter(operation) {
    return adapter(operation.pricing_snapshot?.provider_selection?.provider_code||'kpay');
  }
  async function depositCapabilities(environment,amount) {
    const rows=await query(`${view} WHERE a.environment=:environment AND c.direction='deposit'
      AND (:amount IS NULL OR :amount BETWEEN c.min_amount AND c.max_amount)
      AND p.enabled AND a.enabled AND c.enabled
      AND EXISTS (SELECT 1 FROM provider_tariff_versions t WHERE t.capability_id=c.id AND t.effective_at<=now())
      ORDER BY c.priority`,{environment,amount});
    const eligible=rows.filter(route=>{
      const driver=Object.hasOwn(adapters,route.provider_code)&&adapters[route.provider_code];
      try{return Boolean(driver?.supports(route))&&!runtime.routingHealth(route).suspended;}catch{return false;}
    });
    return Promise.all(eligible.map(async route=>{
      let state='unknown';
      try{state=await adapter(route.provider_code).health?.(route)||state;}catch{}
      return {rail:route.rail,state};
    }));
  }
  async function assertDispatch(operation,transaction) {
    const selection=operation.pricing_snapshot?.provider_selection;
    if(!active()&&!selection)return;
    const network=operation.request_payload?.provider;
    const rail=selection?.rail||({MTN_MOMO_CMR:'mtn_momo',ORANGE_CMR:'orange_money'})[network];
    const direction=outgoing(operation.kind)?'payout':'deposit';
    const [route]=await query(`${view}
      WHERE a.environment=:environment AND c.direction=:direction AND c.rail=:rail
        AND a.provider_code=:code AND a.account_key=:accountKey
        AND (:capabilityId IS NULL OR c.id=:capabilityId)
        AND :amount BETWEEN c.min_amount AND c.max_amount FOR SHARE OF c,a,p
    `,{environment:operation.environment,direction,rail:rail||null,code:selection?.provider_code||'kpay',
      accountKey:selection?.account_key||'default',capabilityId:selection?.capability_id||null,amount:operation.expected_amount},transaction);
    const driver=operationAdapter(operation);
    if(!route?.enabled||runtime.routingHealth(route).suspended||!route.account_enabled||!route.provider_enabled||!driver.supports(route)||
      (selection&&(route.account_id!==selection.account_id||driver.network(rail)!==network)))throw unavailable();
  }
  async function replaceUnsentDeposit(operation,transaction,excluded=null) {
    const original=operation.pricing_snapshot?.provider_selection;
    if(!original||outgoing(operation.kind)||operation.started_at||operation.provider_id||operation.last_event)throw unavailable();
    const fee=operation.pricing_snapshot.votenow_payment_fee_fcfa??0;
    const choice=await select({environment:operation.environment,direction:'deposit',
      amount:operation.expected_amount-fee,rail:original.rail,phone:operation.request_payload.phoneNumber,
      customerFees:operation.pricing_snapshot.votenow_payment_fee_bps??null,
      accept:next=>next.provider_selection.capability_id!==excluded&&(next.requested_amount_fcfa??next.provider_selection.amount)===operation.expected_amount&&
        (fee===0||next.customer_fee_bps===operation.pricing_snapshot.votenow_payment_fee_bps)});
    const externalId=choice.provider_selection.provider_code==='campay'?randomUUID():`vn-${operation.kind==='DEPOSIT'?'v':'w'}-${operation.domain_id}`;
    const snapshot={...operation.pricing_snapshot,provider_selection:choice.provider_selection,tariff_terms:choice.tariff_terms};
    await operation.update({external_id:externalId,pricing_snapshot:snapshot,
      request_payload:{...operation.request_payload,externalId,provider:choice.network}},{transaction});
  }
  async function accountBalance(id) {
    const [account]=await query('SELECT * FROM provider_accounts WHERE id=:id',{id:uuid(id)});
    if(!account)throw Object.assign(invalid('Compte introuvable'),{status:404});
    return runtime.balance(account,adapter(account.provider_code),{refresh:true});
  }
  return {select,operationAdapter,assertDispatch,depositCapabilities,replaceUnsentDeposit,accountBalance,adapter};
}

const list = async () => {
  const [providers,accounts,capabilities,tariffs,fees,policy,activity]=await Promise.all([
    query('SELECT * FROM payment_providers ORDER BY code'),
    query(`SELECT a.*,b.total,b.mtn,b.orange,b.observed_at FROM provider_accounts a
      LEFT JOIN provider_balance_observations b ON b.account_id=a.id ORDER BY a.provider_code,a.environment,a.account_key`),
    query(`${view} ORDER BY a.provider_code,a.environment,c.direction,c.rail`),
    query(`SELECT id,capability_id,effective_at,source,rate_units,fixed_fee,min_fee,max_fee,rounding,customer_fee_bps
      FROM provider_tariff_versions ORDER BY capability_id,effective_at DESC`),
    query(`SELECT provider_code,
      coalesce(-sum(line.amount) FILTER(WHERE line.account='payment_fee'),0) AS collected,
      coalesce(sum(line.amount) FILTER(WHERE line.account='collection_cost'),0) AS collection_cost,
      coalesce(sum(line.amount) FILTER(WHERE line.account='payout_cost'),0) AS payout_cost
      FROM financial_book CROSS JOIN LATERAL jsonb_to_recordset(lines) AS line(account text,amount numeric)
      WHERE provider_code IS NOT NULL GROUP BY provider_code`),
    runtime.getPolicy(),
    query(`SELECT a.id AS account_id,
      coalesce(o.pricing_snapshot#>>'{provider_selection,rail}',
        CASE o.request_payload->>'provider' WHEN 'MTN_MOMO_CMR' THEN 'mtn_momo' WHEN 'ORANGE_CMR' THEN 'orange_money' END) AS rail,
      count(*)::integer AS transactions,
      coalesce(sum(coalesce(o.provider_net,o.expected_amount)),0) AS volume
      FROM kpay_operations o JOIN provider_accounts a
        ON a.provider_code=coalesce(o.pricing_snapshot#>>'{provider_selection,provider_code}','kpay')
        AND a.account_key=coalesce(o.pricing_snapshot#>>'{provider_selection,account_key}','default')
        AND a.environment=o.environment
      WHERE o.status='COMPLETED' AND o.kind IN ('DEPOSIT','WALLET_TOPUP','PAYOUT','VOTE_REFUND')
      GROUP BY a.id,2`)
  ]);
  const activityByAccount=new Map();
  for(const row of activity){
    if(!row.rail)continue;
    const grouped=activityByAccount.get(row.account_id)||{};
    grouped[row.rail]={transactions:Number(row.transactions),volume:Number(row.volume)};
    activityByAccount.set(row.account_id,grouped);
  }
  const accountsWithActivity=accounts.map(account=>({...account,operator_activity:activityByAccount.get(account.id)||{}}));
  const enriched=await Promise.all(capabilities.map(async row=>{
    const servicePriority=row.service_priority??row.priority;
    const health=runtime.routingHealth({...row,priority:servicePriority});
    if(!row.enabled||!row.provider_enabled||!row.account_enabled||health.suspended)return {...row,...health,priority:servicePriority,operational:'unavailable'};
    const driver=row.provider_code==='campay'?campay:kpay;
    let operational='unknown';
    try{
      if(!driver.supports(row))operational='unavailable';
      else if(row.provider_code==='kpay')operational=await driver.health(row);
      else if(row.direction==='payout'&&!row.exact_net_confirmed)operational='unavailable';
    }catch{}
    return {...row,...health,priority:servicePriority,operational};
  }));
  return {providers,accounts:accountsWithActivity,capabilities:enriched,tariffs,fees,policy};
};
async function accountHistory(id,filters) {
  const {start_date,end_date,page=1}=filters;
  if(!validInt(page,1,1000)||![start_date,end_date].every(value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value))||start_date>end_date)
    throw invalid('Période ou page invalide.');
  const [account]=await query('SELECT * FROM provider_accounts WHERE id=:id',{id:uuid(id)});
  if(account?.provider_code!=='campay'||!campay.supports(account))throw unavailable();
  return campay.history(account,{start_date,end_date,page,items_per_page:50});
}
async function audit(actor,action,id,details,tx) {
  await query(`INSERT INTO transaction_admin_actions(actor_id,actor_name,action,entity_type,entity_id,reason,details)
    VALUES(:actor,:name,:action,'payment_provider',CAST(:id AS uuid),:reason,CAST(:details AS jsonb))`,
  {actor:actor.id,name:actor.full_name,action,id,reason:details.reason,details:JSON.stringify(details)},tx);
}
function payload(input,fields) {
  if(!input||Object.keys(input).some(key=>!fields.includes(key))||typeof input.reason!=='string'||input.reason.trim().length<10||input.reason.length>500)throw invalid('Paramètres ou motif invalides');
}
async function update(actor,kind,id,input) {
  const tables={provider:'payment_providers',account:'provider_accounts',capability:'provider_capabilities'};
  const table=tables[kind];
  const fields=kind==='capability'?['enabled','priority','min_amount','max_amount','exact_net_confirmed','contract_confirmed']:['enabled'];
  payload(input,[...fields,'reason']);
  const keys=fields.filter(key=>Object.hasOwn(input,key));
  if(!keys.length||keys.some(key=>['enabled','exact_net_confirmed','contract_confirmed'].includes(key)?typeof input[key]!=='boolean':!validInt(input[key],key==='priority'?0:1)))throw invalid('Paramètres invalides');
  if(kind!=='provider')uuid(id);
  const key=kind==='provider'?'code':'id';
  return db.transaction(async tx=>{
    if(kind==='capability')await query('SELECT pg_advisory_xact_lock(82114740)',{},tx);
    const [before]=await query(`SELECT * FROM ${table} WHERE ${key}=:id FOR UPDATE`,{id},tx);
    if(!before)throw Object.assign(invalid('Configuration introuvable'),{status:404});
    if(kind==='capability'&&Object.hasOwn(input,'priority')&&input.priority!==before.priority)
      throw invalid('Modifiez la position depuis la liste des fournisseurs.');
    if(kind==='capability'&&input.enabled===true&&!(input.contract_confirmed??before.contract_confirmed)){
      const [owner]=await query('SELECT provider_code FROM provider_accounts WHERE id=:id',{id:before.account_id},tx);
      if(owner?.provider_code==='campay')throw invalid('Confirmez le contrat de cette capacité CamPay avant de l’activer.');
    }
    if((input.min_amount??before.min_amount)>(input.max_amount??before.max_amount))throw invalid('Limites incohérentes');
    const [after]=await query(`UPDATE ${table} SET ${keys.map(k=>`${k}=:${k}`).join(',')} WHERE ${key}=:id RETURNING *`,{id,...input},tx);
    await audit(actor,'PROVIDER_CONFIG_UPDATED',after.id,{reason:input.reason,before,after},tx);
    return after;
  });
}
async function reorder(actor,code,input) {
  payload(input,['direction','position','reason']);
  if(!directions.includes(input.direction)||!validInt(input.position,1))throw invalid('Service ou position invalide');
  return db.transaction(async tx=>{
    await query('SELECT pg_advisory_xact_lock(82114740)',{},tx);
    const rows=await query(`SELECT p.id,p.code,min(c.priority) AS priority
      FROM payment_providers p JOIN provider_accounts a ON a.provider_code=p.code
      JOIN provider_capabilities c ON c.account_id=a.id AND c.direction=:direction
      GROUP BY p.id,p.code ORDER BY min(c.priority),p.code`,{direction:input.direction},tx);
    const index=rows.findIndex(row=>row.code===code);
    if(index<0||input.position>rows.length)throw invalid('Position ou fournisseur invalide');
    const before=rows.map(row=>({code:row.code,priority:row.priority}));
    const [provider]=rows.splice(index,1);
    rows.splice(input.position-1,0,provider);
    const after=rows.map((row,index)=>({code:row.code,priority:index+1}));
    await query(`UPDATE provider_capabilities c SET priority=r.priority
      FROM provider_accounts a, jsonb_to_recordset(CAST(:ranks AS jsonb)) AS r(code text,priority integer)
      WHERE c.account_id=a.id AND a.provider_code=r.code AND c.direction=:direction AND c.priority<>r.priority`,
      {ranks:JSON.stringify(after),direction:input.direction},tx);
    await audit(actor,'PROVIDER_PRIORITY_REORDERED',provider.id,{reason:input.reason,direction:input.direction,before,after},tx);
    return {direction:input.direction,ranking:after};
  });
}

async function updatePolicy(actor,input) {
  payload(input,['failure_threshold','cooldown_seconds','reason']);
  if(!validInt(input.failure_threshold,1,100)||!validInt(input.cooldown_seconds,5,86400))throw invalid('Paramètres de fiabilité invalides.');
  return db.transaction(async tx=>{
    const [before]=await query('SELECT * FROM provider_routing_policy FOR UPDATE',{},tx);
    if(!before)throw unavailable();
    const [after]=await query(`UPDATE provider_routing_policy SET failure_threshold=:failure_threshold,
      cooldown_seconds=:cooldown_seconds,updated_at=clock_timestamp() WHERE id=:id RETURNING *`,
      {...input,id:before.id},tx);
    await audit(actor,'PROVIDER_ROUTING_POLICY_UPDATED',before.id,{reason:input.reason,before,after},tx);
    return after;
  });
}

async function publish(actor,id,input) {
  uuid(id);
  payload(input,['rate_units','fixed_fee','min_fee','max_fee','rounding','effective_at','reason','customer_fee_bps']);
  const {rate_units,fixed_fee,min_fee,max_fee=null,rounding,effective_at,customer_fee_bps=null}=input;
  if((customer_fee_bps!==null&&!validInt(customer_fee_bps,0,10000))||!validInt(rate_units,0,99999999)||!validInt(fixed_fee)||!validInt(min_fee)||
    (max_fee!==null&&!validInt(max_fee,min_fee))||!['exact','ceil_fee','floor_fee','round_fee'].includes(rounding))throw invalid('Tarif invalide');
  const effective=new Date(effective_at);
  if(typeof effective_at!=='string'||!Number.isFinite(effective.getTime())||!/(Z|[+-]\d\d:\d\d)$/.test(effective_at))throw invalid('Date avec fuseau requise');
  return db.transaction(async tx=>{
    const [cap]=await query('SELECT id FROM provider_capabilities WHERE id=:id FOR UPDATE',{id},tx);
    if(!cap)throw Object.assign(invalid('Capacité introuvable'),{status:404});
    const [allowed]=await query('SELECT CAST(:effective AS timestamptz)>=clock_timestamp() AS future',{effective:effective.toISOString()},tx);
    if(!allowed.future)throw invalid('La date d’effet doit être future');
    const [conflict]=await query('SELECT id FROM provider_tariff_versions WHERE capability_id=:id AND effective_at=:effective',{id,effective:effective.toISOString()},tx);
    if(conflict)throw Object.assign(invalid('Une version existe déjà à cette date'),{status:409});
    const [version]=await query(`INSERT INTO provider_tariff_versions
      (id,capability_id,effective_at,source,rate_units,fixed_fee,min_fee,max_fee,rounding,published_by,customer_fee_bps)
      VALUES (:version,:id,:effective,'configured',:rate_units,:fixed_fee,:min_fee,:max_fee,:rounding,:actor,:customer_fee_bps)
      RETURNING id,capability_id,effective_at,source,rate_units,fixed_fee,min_fee,max_fee,rounding,customer_fee_bps`,
      {version:randomUUID(),id,effective:effective.toISOString(),rate_units,fixed_fee,min_fee,max_fee,rounding,customer_fee_bps,actor:actor.id},tx);
    await audit(actor,'PROVIDER_TARIFF_PUBLISHED',id,{reason:input.reason,version},tx);
    return version;
  });
}

module.exports={...createManager(),createManager,active,price,list,update,reorder,updatePolicy,publish,accountHistory};
