const db=require('../config/database');
const {SHARE_COLUMNS,LINES,read,number,result,owed}=require('./votenowEarnings');
const ZONE='Africa/Douala',DAY=86400000;
const METHODS=['mtn_momo','orange_money','votenow_card'],MODES=['manual','registration'];
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const invalid=message=>Object.assign(new Error(message),{status:400});
const iso=time=>new Date(time).toISOString().slice(0,10);

// Période de même durée juste avant celle demandée.
function previousPeriod(from,to){
  const start=Date.parse(from),length=Date.parse(to)-start+DAY;
  return {from:iso(start-length),to:iso(start-DAY)};
}
function filters(input){
  const {from,to,method=null,mode=null}=input;
  if(!validDate(from)||!validDate(to)||from>to)throw invalid('Période invalide.');
  if(Date.parse(to)-Date.parse(from)>=1100*DAY)throw invalid('Choisissez une période de trois ans au plus.');
  if(method&&!METHODS.includes(method))throw invalid('Moyen de paiement invalide.');
  if(mode&&!MODES.includes(mode))throw invalid('Type de campagne invalide.');
  return {from,to,method:method||null,mode:mode||null};
}
const within=column=>`${column}>=($1::date::timestamp AT TIME ZONE '${ZONE}') AND ${column}<(($2::date+1)::timestamp AT TIME ZONE '${ZONE}')`;

async function revenue({from,to},transaction){
  const [share]=await read(`SELECT ${SHARE_COLUMNS} FROM ${LINES} WHERE ${within('b.recorded_at')}`,[from,to],transaction);
  const [rest]=await read(`SELECT
    (SELECT coalesce(sum(nominal_fcfa),0) FROM financial_book WHERE kind IN ('mobile_vote','card_vote') AND ${within('recorded_at')}) AS collected,
    (SELECT coalesce(sum(amount_fcfa),0) FROM partner_commission_entries WHERE kind='accrual' AND ${within('created_at')}) AS partners`,[from,to],transaction);
  const {collected,partners}=number(rest);
  return {collected,...result(number(share),partners)};
}

// Votes payés inscrits au grand livre, donc sans les essais ni les paiements refusés.
const VOTES=`FROM financial_book b JOIN payments p ON p.id=b.source_id JOIN events e ON e.id=p.event_id
  WHERE b.kind IN ('mobile_vote','card_vote') AND ${within('b.recorded_at')}
    AND ($3::text IS NULL OR p.method::text=$3) AND ($4::text IS NULL OR e.candidate_mode=$4)`;
const SUMS='coalesce(sum(p.votes_count),0) AS votes,coalesce(sum(p.amount_fcfa),0) AS amount,coalesce(sum(p.commission_amount),0) AS commission';
const amounts=row=>({votes:Number(row.votes),amount:Number(row.amount),commission:Number(row.commission)});

async function votes(current,previous,transaction){
  const bind=period=>[period.from,period.to,current.method,current.mode];
  const grouped=(key,extra='',tail='')=>period=>read(`SELECT ${key} AS key${extra},${SUMS} ${VOTES} GROUP BY 1${extra?',2':''} ORDER BY amount DESC,1 ${tail}`,bind(period),transaction);
  const [total,before,byMethod,methodBefore,byMode,modeBefore,byCampaign,series]=[
    await grouped("'total'")(current),await grouped("'total'")(previous),
    await grouped("coalesce(p.method::text,'other')")(current),await grouped("coalesce(p.method::text,'other')")(previous),
    await grouped('e.candidate_mode')(current),await grouped('e.candidate_mode')(previous),
    await grouped('e.id::text',',e.title','LIMIT 10')(current),
    await read(`SELECT to_char(date_trunc($5,b.recorded_at AT TIME ZONE '${ZONE}'),'YYYY-MM-DD') AS key,${SUMS} ${VOTES} GROUP BY 1 ORDER BY 1`,
      [...bind(current),(Date.parse(current.to)-Date.parse(current.from))/DAY>92?'month':'day'],transaction)
  ];
  const campaignBefore=byCampaign.length?await read(`SELECT e.id::text AS key,${SUMS} ${VOTES} AND e.id::text=ANY($5::text[]) GROUP BY 1`,
    [...bind(previous),byCampaign.map(row=>row.key)],transaction):[];
  // Commissions corrigées dans la période sur des votes déjà reçus ; sans moyen de paiement, elles sortent du filtre.
  const moved=current.method?[]:await read(`SELECT c.event_id::text AS key,sum(c.adjustment_fcfa) AS amount FROM campaign_commission_changes c JOIN events e ON e.id=c.event_id
    WHERE c.status='applied' AND ${within('c.decided_at')} AND ($3::text IS NULL OR e.candidate_mode=$3) GROUP BY 1`,[current.from,current.to,current.mode],transaction);
  const correction=key=>moved.reduce((sum,row)=>sum+(!key||row.key===key?Number(row.amount):0),0);
  const compare=(rows,old)=>rows.map(row=>({key:row.key,...(row.title?{title:row.title}:{}),...amounts(row),
    previous_amount:Number(old.find(item=>item.key===row.key)?.amount||0)}));
  const zero={votes:0,amount:0,commission:0};
  return {total:{...(total[0]?amounts(total[0]):zero),commission:Number(total[0]?.commission||0)+correction()},previous:before[0]?amounts(before[0]):zero,
    methods:compare(byMethod,methodBefore),modes:compare(byMode,modeBefore),campaigns:compare(byCampaign,campaignBefore).map(row=>({...row,commission:row.commission+correction(row.key)})),
    series:series.map(row=>({date:row.key,...amounts(row)}))};
}

async function money(transaction){
  const accounts=await read(`SELECT a.id,a.provider_code,a.enabled,o.total,o.mtn,o.orange,o.observed_at
    FROM provider_accounts a LEFT JOIN provider_balance_observations o ON o.account_id=a.id
    WHERE a.environment='production' AND (a.enabled OR o.total IS NOT NULL) ORDER BY o.total DESC NULLS LAST,a.provider_code`,[],transaction);
  const amount=value=>value===null?null:Number(value);
  return accounts.map(row=>({id:row.id,provider:row.provider_code,enabled:row.enabled,total:amount(row.total),
    mtn:amount(row.mtn),orange:amount(row.orange),observed_at:row.observed_at}));
}

async function todo(user,transaction){
  const [row]=await read(`SELECT
    (SELECT count(*) FROM withdrawals WHERE status='pending' AND processing_mode IS DISTINCT FROM 'automatic') AS withdrawals,
    (SELECT coalesce(sum(amount_fcfa),0) FROM withdrawals WHERE status='pending' AND processing_mode IS DISTINCT FROM 'automatic') AS withdrawals_amount,
    (SELECT count(*) FROM kpay_operations WHERE environment='production' AND status IN ('RECONCILIATION','AWAITING_DETAILS','UNKNOWN')) AS blocked_payments,
    (SELECT count(*) FROM admin_outreach_notifications WHERE event_type='signup' AND contact_confirmed_at IS NULL) AS contacts`,[],transaction);
  const {needs_admin}=await require('./conversations').counters(user,true);
  return {...number(row),messages:needs_admin};
}

// Petits chiffres de la période ; les campagnes en cours sont comptées maintenant.
async function activity(period){
  const [transactions,health,[row]]=await Promise.all([require('./transactionAudit').activity(period),require('./systemHealth').status(),
    read(`SELECT (SELECT count(*) FROM events WHERE status='active' AND archived_at IS NULL AND (starts_at IS NULL OR starts_at<=now()) AND (ends_at IS NULL OR ends_at>now())) AS running_campaigns,
      (SELECT count(*) FROM users WHERE role='organizer' AND ${within('created_at')}) AS new_organizers`,[period.from,period.to])]);
  return {transactions,...number(row),health:{level:health.level,to_check:health.to_check}};
}
async function dashboard(input,user){
  const current=filters(input),previous=previousPeriod(current.from,current.to);
  const book=await db.transaction({isolationLevel:'REPEATABLE READ',readOnly:true},async transaction=>({
    revenue:await revenue(current,transaction),previous:await revenue(previous,transaction),
    votes:await votes(current,previous,transaction),owed:await owed(transaction),accounts:await money(transaction),
    coverage_since:(await read('SELECT min(recorded_at) AS since FROM financial_book',[],transaction))[0].since
  }));
  return {period:current,previous_period:previous,...book,todo:await todo(user),activity:await activity(current)};
}

module.exports={dashboard,previousPeriod,filters};
