const {randomUUID}=require('node:crypto');
const {monotonicFactory}=require('ulid');
const db=require('../config/database');
const debts=require('./organizerDebts');
const {campaignMoney}=require('./campaignFunds');
const {normalizePhone}=require('./kpayAmounts');
const {q,one,book,receivable}=debts;
const ulid=monotonicFactory();
const fail=(message,status=409,code)=>Object.assign(new Error(message),{status,...(code?{code}:{})});
const payable=event=>`voter_refund_payable:${event}`;
const UNCERTAIN=['UNKNOWN','RECONCILIATION','AWAITING_DETAILS'];
const RETRY_SECONDS=120,PER_SWEEP=5;

// Seuls les paiements réellement encaissés sont rendus : Mobile Money confirmé en production ou VoteNow Card.
const adjusted=require('./commissionAdjusted');
const PAID=`FROM payments p LEFT JOIN kpay_operations o ON o.kind='DEPOSIT' AND o.domain_id=p.id
 LEFT JOIN wallet_accounts w ON w.user_id=p.wallet_user_id AND p.method='votenow_card'
 WHERE p.event_id=$1 AND p.status='success' AND NOT EXISTS(SELECT 1 FROM campaign_refund_items i WHERE i.payment_id=p.id)`;
const REAL=`(w.id IS NOT NULL OR (o.environment='production' AND o.status='COMPLETED'))`;
const GROSS='CASE WHEN w.id IS NOT NULL THEN coalesce((SELECT -sum(x.amount_delta) FROM wallet_entries x WHERE x.source_kind=\'vote\' AND x.source_id=p.id),p.amount_fcfa) ELSE o.expected_amount END';

// Commission corrigée après coup : ce que l'organisateur a vraiment gagné, et ce que VoteNow a vraiment pris.
const correction=async(event,transaction)=>Number((await one(`SELECT ${adjusted.all('$1')}::bigint AS n`,[event],transaction)).n);
// Commission corrigée mais pas encore reçue : l'organisateur a déjà retiré cet argent, il le doit aux votants.
const unpaidCommission=async(event,transaction)=>Number((await one("SELECT coalesce(sum(amount_fcfa-paid_fcfa),0)::bigint AS n FROM organizer_debts WHERE event_id=$1 AND kind='commission'",[event],transaction)).n);
async function figures(event,transaction){
 const row=await one(`SELECT count(*) FILTER(WHERE ${REAL})::int AS payments,coalesce(sum(${GROSS}) FILTER(WHERE ${REAL}),0)::bigint AS total,
  coalesce(sum(p.net_to_organizer) FILTER(WHERE ${REAL}),0)::bigint AS net,count(*) FILTER(WHERE ${REAL} IS NOT TRUE)::int AS untraced ${PAID}`,[event],transaction);
 const total=Number(row.total),net=Number(row.net)-await correction(event,transaction),money=await campaignMoney(event,transaction),available=Math.min(net,money.remaining),due=await unpaidCommission(event,transaction);
 return {payments:row.payments,total,available,votenow:total-net-due,missing:net-available+due,untraced:row.untraced};
}

// ---------- Lancement ----------
// Prend en charge les paiements pas encore rattachés : au lancement, puis pour ceux confirmés plus tard.
async function absorb(refund,transaction,first=false){
 await one('SELECT id FROM users WHERE id=$1 FOR UPDATE',[refund.organizer_id],transaction);
 const rows=(await q(`SELECT p.id,p.net_to_organizer AS net,p.method::text AS method,p.voter_phone,w.id AS wallet,${GROSS} AS gross,
   o.request_payload->>'phoneNumber' AS payer,o.pricing_snapshot#>>'{provider_selection,rail}' AS rail,
   EXISTS(SELECT 1 FROM financial_book b WHERE b.source_id=p.id AND b.kind IN ('mobile_vote','card_vote')) AS booked
  ${PAID} AND ${REAL} ORDER BY p.created_at,p.id FOR UPDATE OF p`,[refund.event_id],transaction));
 if(!rows.length)return 0;
 const money=await campaignMoney(refund.event_id,transaction);
 const sum=pick=>rows.reduce((value,row)=>value+pick(row),0);
 const corrected=first?await correction(refund.event_id,transaction):0;
 const total=sum(row=>Number(row.gross)),net=sum(row=>row.net)-corrected;
 const isolated=Math.min(net,Math.max(0,money.isolated)),shared=Math.min(net-isolated,money.shared),missing=net-isolated-shared;
 // La part de VoteNow d'un vote antérieur au grand livre n'y figure pas en recette : elle n'en est pas retirée.
 const commission=await one(`SELECT coalesce(-sum(line.amount) FILTER(WHERE line.account='commercial_commission'),0)::bigint AS commission,
   coalesce(-sum(line.amount) FILTER(WHERE line.account='commercial_supplement'),0)::bigint AS supplement,
   coalesce(-sum(line.amount) FILTER(WHERE line.account='payment_fee'),0)::bigint AS fee
  FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) line(account text,amount numeric)
  WHERE b.kind IN ('mobile_vote','card_vote') AND b.source_id=ANY($1::uuid[])`,[rows.map(row=>row.id)],transaction);
 const share=Number(commission.commission)+corrected,fee=Number(commission.fee),supplement=Number(commission.supplement);
 const lines={commercial_commission:share,payment_fee:fee,commercial_supplement:supplement,pre_coverage_collection:total-net-share-fee-supplement,[payable(refund.event_id)]:-total};
 if(isolated)lines[await debts.take(refund.organizer_id,refund.event_id,isolated,transaction)]=isolated;
 if(shared)lines[await debts.take(refund.organizer_id,null,shared,transaction)]=shared;
 if(missing){
  lines[receivable(refund.organizer_id)]=missing;
  await debts.record({organizer:refund.organizer_id,event:refund.event_id,kind:'refund',amount:missing},transaction);
 }
 const due=first?await unpaidCommission(refund.event_id,transaction):0;
 if(due){
  // La dette de commission devient une dette envers les votants : même compte au grand livre, réglée sur tous ses gains.
  await q("UPDATE organizer_debts SET paid_fcfa=amount_fcfa,updated_at=clock_timestamp() WHERE event_id=$1 AND kind='commission'",[refund.event_id],transaction);
  await debts.record({organizer:refund.organizer_id,event:refund.event_id,kind:'refund',amount:due},transaction);
 }
 for(const row of rows){
  const phone=row.wallet?null:normalizePhone(row.payer||row.voter_phone);
  await q('INSERT INTO campaign_refund_items(payment_id,event_id,amount_fcfa,wallet_id,phone,method) VALUES($1,$2,$3,$4,$5,$6)',
   [row.id,refund.event_id,row.gross,row.wallet,phone,row.wallet?null:row.rail||row.method],transaction);
 }
 await book('campaign_refund',first?refund.id:randomUUID(),lines,transaction);
 return rows.length;
}
const eligible=current=>['disabled','deleted'].includes(current?.state)&&current.funds!=='refunding';
// Une demande de retrait pas encore envoyée est annulée : son argent revient au solde, puis aux votants.
async function prepare(actor,event){
 const row=await one('SELECT c.state,c.funds,e.organizer_id FROM events e JOIN campaign_controls c ON c.event_id=e.id WHERE e.id=$1',[event]);
 if(!eligible(row))return;
 if(!(await figures(event)).payments)return;
 const cancel=async own=>{
  for(const {id} of await q(`SELECT id FROM withdrawals w WHERE organizer_id=$1 AND (status='pending' OR (status='processing' AND processing_mode IS NOT NULL AND EXISTS(
    SELECT 1 FROM kpay_operations o WHERE o.kind='PAYOUT' AND o.domain_id=w.id AND o.status='CREATED' AND o.started_at IS NULL AND o.provider_id IS NULL AND o.last_event IS NULL)))
   AND ${require('./withdrawalScope').organizerSql('w')} AND ($2::uuid IS NULL OR event_id=$2)`,[row.organizer_id,own?event:null]))
   await require('./withdrawalProcessing').processWithdrawal(id,'reject',actor,'Les votants d’une de vos campagnes sont remboursés.');
 };
 await cancel(true);
 if((await figures(event)).missing>0)await cancel(false);
}
async function launch(actor,{owner,event,current},transaction){
 if(!eligible(current))throw fail(current?.funds==='refunding'?'Le remboursement est déjà lancé.':'Désactivez la campagne avant de rembourser les votants.');
 const refund=await one(`INSERT INTO campaign_refunds(event_id,id,organizer_id,started_by) VALUES($1,$2,$3,$4) RETURNING *`,[event.id,randomUUID(),owner.id,actor.id],transaction);
 const expected=await figures(event.id,transaction);
 if(!expected.payments)throw fail('Aucun paiement à rendre sur cette campagne.');
 await absorb(refund,transaction,true);
 return expected;
}

// ---------- Envoi ----------
const markReturned=(ids,transaction)=>q(`WITH done AS (UPDATE campaign_refund_items SET returned_at=clock_timestamp() WHERE payment_id=ANY($1::uuid[]) AND returned_at IS NULL RETURNING payment_id)
 UPDATE payments p SET status='refunded',updated_at=now() FROM done WHERE p.id=done.payment_id`,[ids],transaction);

async function returnCards(event){
 return db.transaction(async transaction=>{
  const rows=await q(`SELECT i.* FROM campaign_refund_items i WHERE event_id=$1 AND wallet_id IS NOT NULL AND returned_at IS NULL ORDER BY payment_id LIMIT 200 FOR UPDATE SKIP LOCKED`,[event],transaction);
  const {WalletEntry}=require('../models/Wallet');
  for(const row of rows){
   await WalletEntry.create({wallet_id:row.wallet_id,amount_delta:Number(row.amount_fcfa),balance_after:0,source_kind:'refund',source_id:row.payment_id},{transaction});
   await book('card_refund',row.payment_id,{[payable(event)]:Number(row.amount_fcfa),[`card:${row.wallet_id}`]:-Number(row.amount_fcfa)},transaction);
  }
  if(rows.length)await markReturned(rows.map(row=>row.payment_id),transaction);
  return rows.length;
 });
}
// Regroupe par numéro ; ce que le prestataire ne peut pas envoyer est à rendre à la main.
async function group(event){
 const sponsored=require('./sponsoredPayout'),limits={};
 for(const {method} of await q('SELECT DISTINCT method FROM campaign_refund_items WHERE event_id=$1 AND phone IS NOT NULL AND transfer_id IS NULL',[event]))
  limits[method]=await sponsored.limits(method);
 if(!Object.keys(limits).length)return;
 await db.transaction(async transaction=>{
  await one('SELECT id FROM campaign_refunds WHERE event_id=$1 FOR NO KEY UPDATE',[event],transaction);
  const rows=await q('SELECT payment_id,phone,method,amount_fcfa FROM campaign_refund_items WHERE event_id=$1 AND phone IS NOT NULL AND transfer_id IS NULL ORDER BY phone,method,created_at,payment_id',[event],transaction);
  const batches=[];let batch=null;
  for(const row of rows){
   if(!limits[row.method])continue;
   const amount=Number(row.amount_fcfa);
   if(!batch||batch.phone!==row.phone||batch.method!==row.method||batch.amount+amount>limits[row.method].maximum)
    batches.push(batch={phone:row.phone,method:row.method,amount:0,ids:[]});
   batch.amount+=amount;batch.ids.push(row.payment_id);
  }
  for(const {phone,method,amount,ids} of batches){
   const id=randomUUID(),sendable=amount>=limits[method].minimum&&amount<=limits[method].maximum;
   await q('INSERT INTO campaign_refund_transfers(id,public_id,event_id,phone,method,amount_fcfa,status) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,ulid(),event,phone,method,amount,sendable?'pending':'manual'],transaction);
   await q('UPDATE campaign_refund_items SET transfer_id=$2 WHERE payment_id=ANY($1::uuid[])',[ids,id],transaction);
  }
 });
}
// Prépare l'opération avec le tarif du moment. Une opération déjà partie n'est jamais remplacée.
async function send(id){
 const {KpayOperation}=require('../models'),{dispatch,hash}=require('./kpayOperations');
 const transfer=await one("SELECT * FROM campaign_refund_transfers WHERE id=$1 AND status IN ('pending','sending')",[id]);
 if(!transfer)return;
 const amount=Number(transfer.amount_fcfa);
 const known=await KpayOperation.findOne({where:{kind:'VOTE_REFUND',domain_id:id}});
 if(known&&(known.status!=='CREATED'||known.started_at||known.provider_id||known.last_event))return;
 const quote=await require('./sponsoredPayout').quote(amount,transfer.method,null,transfer.phone);
 if(quote.environment!=='production')throw fail('Envoi réservé à l’environnement réel.',503,'REFUND_ENVIRONMENT');
 const operation=await db.transaction(async transaction=>{
  const current=await one('SELECT status FROM campaign_refund_transfers WHERE id=$1 FOR UPDATE',[id],transaction);
  if(!['pending','sending'].includes(current.status))return null;
  const externalId=quote.provider_selection.provider_code==='campay'?randomUUID():`vn-r-${id}`;
  const values={external_id:externalId,fingerprint:hash([id,amount,transfer.phone,quote.network]),environment:quote.environment,expected_amount:quote.gross,target_net:quote.net,pricing_snapshot:quote,
   request_payload:{amount:quote.gross,provider:quote.network,phoneNumber:transfer.phone,sourceCountry:'CMR',externalId,description:'Remboursement VoteNow',metadata:{refundId:transfer.public_id}}};
  let row=await KpayOperation.findOne({where:{kind:'VOTE_REFUND',domain_id:id},transaction,lock:transaction.LOCK.UPDATE});
  if(row&&(row.status!=='CREATED'||row.started_at||row.provider_id||row.last_event))return null;
  if(row)await row.update(values,{transaction});
  else row=await KpayOperation.create({...values,kind:'VOTE_REFUND',domain_id:id,request_key:id,status:'CREATED'},{transaction});
  await q("UPDATE campaign_refund_transfers SET status='sending',error_code=NULL WHERE id=$1",[id],transaction);
  return row.id;
 });
 if(operation)await dispatch(operation);
}
// Appelés par kpayOperations, dans la transaction qui enregistre le résultat du prestataire.
const sending=(id,transaction)=>one("SELECT * FROM campaign_refund_transfers WHERE id=$1 AND status='sending' FOR UPDATE",[id],transaction);
async function settle(transfer,{operation=null,fee=0,reference=null,actor=null},transaction){
 const amount=Number(transfer.amount_fcfa),selection=operation?.pricing_snapshot?.provider_selection;
 const source=operation?{operation:operation.id,provider:selection.provider_code,account:selection.account_id}:{};
 await book('refund_settle',transfer.id,{[payable(transfer.event_id)]:amount,provider_outflow:-amount},transaction,source);
 if(fee>0){
  // VoteNow avance les frais d'envoi ; l'organisateur les rend sur ses gains.
  await book('payout_cost',operation.id,{payout_cost:fee,provider_outflow:-fee},transaction,source);
  const {organizer_id}=await one('SELECT organizer_id FROM campaign_refunds WHERE event_id=$1',[transfer.event_id],transaction);
  await debts.record({organizer:organizer_id,event:transfer.event_id,kind:'refund_fee',amount:Math.ceil(fee)},transaction);
 }
 await q(`UPDATE campaign_refund_transfers SET status='done',error_code=NULL,reference=$2,closed_by=$3,completed_at=clock_timestamp() WHERE id=$1`,[transfer.id,reference,actor],transaction);
 await markReturned((await q('SELECT payment_id FROM campaign_refund_items WHERE transfer_id=$1',[transfer.id],transaction)).map(row=>row.payment_id),transaction);
}
const failed=(transfer,transaction)=>q("UPDATE campaign_refund_transfers SET status='failed',error_code='PROVIDER_REFUSED',completed_at=clock_timestamp() WHERE id=$1",[transfer.id],transaction);

// ---------- Suivi automatique ----------
async function advance(refund){
 await db.transaction(async transaction=>{
  const locked=await one('SELECT * FROM campaign_refunds WHERE event_id=$1 FOR NO KEY UPDATE SKIP LOCKED',[refund.event_id],transaction);
  if(locked&&await absorb(locked,transaction)&&locked.status==='done')
   await q("UPDATE campaign_refunds SET status='collecting',completed_at=NULL WHERE event_id=$1",[refund.event_id],transaction);
 });
 await debts.collect(refund.organizer_id);
 await q(`UPDATE campaign_refunds r SET status='sending' WHERE event_id=$1 AND status='collecting'
  AND NOT EXISTS(SELECT 1 FROM organizer_debts d WHERE d.event_id=r.event_id AND d.kind='refund' AND d.paid_fcfa<d.amount_fcfa)`,[refund.event_id]);
 if((await one('SELECT status FROM campaign_refunds WHERE event_id=$1',[refund.event_id])).status!=='sending')return;
 while(await returnCards(refund.event_id));
 await group(refund.event_id);
 const queue=await q(`WITH next AS (SELECT t.id FROM campaign_refund_transfers t LEFT JOIN kpay_operations o ON o.kind='VOTE_REFUND' AND o.domain_id=t.id
   WHERE t.event_id=$1 AND (t.status='pending' OR (t.status='sending' AND o.status='CREATED')) AND (t.attempted_at IS NULL OR t.attempted_at<now()-make_interval(secs=>${RETRY_SECONDS}))
   ORDER BY t.attempted_at NULLS FIRST,t.id LIMIT ${PER_SWEEP} FOR UPDATE OF t SKIP LOCKED)
  UPDATE campaign_refund_transfers t SET attempted_at=clock_timestamp() FROM next WHERE t.id=next.id RETURNING t.id`,[refund.event_id]);
 for(const {id} of queue){
  try{await send(id);}
  catch(error){
   const code=error.preSendCode||error.code||'SEND_FAILED';
   await q("UPDATE campaign_refund_transfers SET error_code=$2 WHERE id=$1 AND status IN ('pending','sending')",[id,/^[A-Z0-9_]{1,64}$/.test(code)?code:'SEND_FAILED']);
   console.warn('[campaign.refund]',{transfer:id,code});
  }
 }
 await finish(refund);
}
async function finish(refund){
 await db.transaction(async transaction=>{
  const done=await one(`UPDATE campaign_refunds r SET status='done',completed_at=clock_timestamp() WHERE event_id=$1 AND status='sending'
   AND NOT EXISTS(SELECT 1 FROM campaign_refund_items i WHERE i.event_id=r.event_id AND i.returned_at IS NULL) RETURNING *`,[refund.event_id],transaction);
  if(!done)return;
  const row=await one('SELECT u.id,u.full_name,e.title,c.claim_id FROM users u,events e LEFT JOIN campaign_controls c ON c.event_id=e.id WHERE u.id=$1 AND e.id=$2',[done.started_by,done.event_id],transaction);
  if(row.claim_id)await require('./conversations').notice({id:row.id,full_name:row.full_name,role:'admin'},{user:done.organizer_id,event:done.event_id,claim:row.claim_id,category:'campaign',subject:`${row.title} : votants remboursés`,
   body:'Tous les votants de cette campagne sont remboursés.'},transaction);
 });
}
let running=false;
async function sweep(){
 if(running)return;
 running=true;
 try{
  // Un paiement confirmé après la fin d'un remboursement le rouvre.
  const rows=await q(`SELECT r.* FROM campaign_refunds r WHERE r.status<>'done' OR EXISTS(SELECT 1 ${PAID.replace('$1','r.event_id')} AND ${REAL})`);
  for(const row of rows)await advance(row).catch(error=>console.warn('[campaign.refund]',{event:row.event_id,code:error.code||error.message}));
  await debts.collectAll();
 }finally{running=false;}
}

// ---------- Administrateur ----------
async function view(event,transaction){
 const refund=await one('SELECT * FROM campaign_refunds WHERE event_id=$1',[event],transaction);
 if(!refund)return null;
 const [items,transfers,due]=await Promise.all([
  one(`SELECT count(*)::int AS payments,coalesce(sum(amount_fcfa),0)::bigint AS total,count(*) FILTER(WHERE returned_at IS NOT NULL)::int AS returned_payments,
   coalesce(sum(amount_fcfa) FILTER(WHERE returned_at IS NOT NULL),0)::bigint AS returned FROM campaign_refund_items WHERE event_id=$1`,[event],transaction),
  one(`SELECT count(*) FILTER(WHERE status='manual')::int AS manual,count(*) FILTER(WHERE status='failed')::int AS failed FROM campaign_refund_transfers WHERE event_id=$1`,[event],transaction),
  q('SELECT kind,amount_fcfa,paid_fcfa FROM organizer_debts WHERE event_id=$1 AND kind<>$2',[event,'commission'],transaction)
 ]);
 const debt=kind=>{const row=due.find(item=>item.kind===kind);return row?Number(row.amount_fcfa)-Number(row.paid_fcfa):0;};
 return {status:refund.status,started_at:refund.created_at,completed_at:refund.completed_at,payments:items.payments,total:Number(items.total),
  returned_payments:items.returned_payments,returned:Number(items.returned),missing:debt('refund'),fees_due:debt('refund_fee'),...transfers};
}
const STATES={todo:['manual','failed','uncertain'],waiting:['pending','sending'],done:['done']};
async function transfers(event,input={}){
 if(!/^[a-f0-9-]{36}$/i.test(event))throw fail('Campagne introuvable.',404);
 const filter=Object.hasOwn(STATES,input.filter)?input.filter:'todo',page=Math.max(1,Math.min(10000,Number.parseInt(input.page,10)||1)),limit=20;
 const rows=await q(`WITH list AS (SELECT t.public_id AS id,t.phone,t.method,t.amount_fcfa::int AS amount,t.reference,t.error_code,t.created_at,t.completed_at,
   CASE WHEN t.status='sending' AND o.status=ANY($2) THEN 'uncertain' ELSE t.status END AS status,
   (SELECT count(*)::int FROM campaign_refund_items i WHERE i.transfer_id=t.id) AS payments
   FROM campaign_refund_transfers t LEFT JOIN kpay_operations o ON o.kind='VOTE_REFUND' AND o.domain_id=t.id WHERE t.event_id=$1)
  SELECT *,count(*) OVER()::int AS total FROM list WHERE status=ANY($3) ORDER BY coalesce(completed_at,created_at) DESC,id LIMIT ${limit} OFFSET $4`,
  [event,UNCERTAIN,STATES[filter],(page-1)*limit]);
 return {transfers:rows.map(({total,...row})=>row),total:rows[0]?.total||0,page,pages:Math.ceil((rows[0]?.total||0)/limit)};
}
const find=(event,publicId,transaction)=>one(`SELECT t.*,o.status AS operation_status FROM campaign_refund_transfers t LEFT JOIN kpay_operations o ON o.kind='VOTE_REFUND' AND o.domain_id=t.id
 WHERE t.event_id=$1 AND t.public_id=$2 FOR UPDATE OF t`,[event,String(publicId||'')],transaction);
// Un refus confirmé par le prestataire se renvoie avec une nouvelle opération ; l'ancienne reste dans l'historique.
async function retry(actor,event,input,transaction){
 const old=await find(event,input.transfer,transaction);
 if(old?.status!=='failed')throw fail('Cet envoi ne peut pas être relancé.');
 const id=randomUUID();
 await q("INSERT INTO campaign_refund_transfers(id,public_id,event_id,phone,method,amount_fcfa,status) VALUES($1,$2,$3,$4,$5,$6,'pending')",[id,ulid(),event,old.phone,old.method,old.amount_fcfa],transaction);
 await q('UPDATE campaign_refund_items SET transfer_id=$2 WHERE transfer_id=$1',[old.id,id],transaction);
 await q("UPDATE campaign_refund_transfers SET status='replaced' WHERE id=$1",[old.id],transaction);
 return {amount:Number(old.amount_fcfa)};
}
// Un envoi incertain est d'abord vérifié chez le prestataire : confirmé, il se règle seul et ne se marque plus.
async function verify(event,publicId){
 const row=await one(`SELECT o.id FROM campaign_refund_transfers t JOIN kpay_operations o ON o.kind='VOTE_REFUND' AND o.domain_id=t.id
  WHERE t.event_id=$1 AND t.public_id=$2 AND t.status='sending' AND o.status=ANY($3) AND o.provider_id IS NOT NULL`,[event,String(publicId||''),UNCERTAIN]);
 if(row)await require('./kpayOperations').reconcileDeposit(row.id).catch(()=>{});
}
// Rendu hors de l'envoi automatique : la référence de l'opérateur sert de preuve.
async function mark(actor,event,input,transaction){
 const reference=typeof input.reference==='string'?input.reference.trim():'';
 if(reference.length<4||reference.length>100)throw fail('Indiquez la référence du transfert (4 à 100 caractères).',400);
 const transfer=await find(event,input.transfer,transaction);
 if(!transfer||!(['manual','failed'].includes(transfer.status)||(transfer.status==='sending'&&UNCERTAIN.includes(transfer.operation_status))))throw fail('Cet envoi ne peut pas être marqué comme rendu.');
 // Le prestataire connaît cet envoi mais n'a pas confirmé son échec : il peut encore aboutir.
 if(transfer.status==='sending'&&await one(`SELECT 1 FROM kpay_operations WHERE kind='VOTE_REFUND' AND domain_id=$1 AND provider_id IS NOT NULL
   AND (status='UNKNOWN' OR error_code='PAYOUT_FAILURE_UNVERIFIED')`,[transfer.id],transaction))
  throw fail('Le prestataire n’a pas encore confirmé le résultat de cet envoi. Réessayez dans une minute.');
 if(await one('SELECT 1 FROM campaign_refund_transfers WHERE lower(reference)=lower($1)',[reference],transaction))throw fail('Cette référence est déjà utilisée pour un autre remboursement.');
 await settle(transfer,{reference,actor:actor.id},transaction);
 return {amount:Number(transfer.amount_fcfa),reference};
}
module.exports={PAID,REAL,figures,prepare,launch,eligible,sending,settle,failed,sweep,view,transfers,retry,verify,mark};
