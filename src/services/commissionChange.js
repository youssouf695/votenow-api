const {createHash,randomUUID}=require('node:crypto');
const {monotonicFactory}=require('ulid');
const db=require('../config/database');
const debts=require('./organizerDebts');
const conversations=require('./conversations');
const {rate:validRate}=require('./campaignCommission');
const {campaignMoney}=require('./campaignFunds');
const {PAID,REAL}=require('./campaignRefund');
const adjusted=require('./commissionAdjusted');
const {q,one,book,receivable}=debts;
const ulid=monotonicFactory();
const fail=(message,status=409,code)=>Object.assign(new Error(message),{status,...(code?{code}:{})});
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const percent=value=>`${Number(value).toLocaleString('fr-FR',{maximumFractionDigits:2})} %`;
const amount=value=>`${Number(value).toLocaleString('fr-FR')} FCFA`;
const part=(base,rate)=>Number((BigInt(base)*BigInt(Math.round(rate*100))+5000n)/10000n);

// Verrous dans l'ordre commun : organisateur, campagne, contrôle.
async function lock(id,transaction,owner=null){
 if(!uuid(id))throw fail('Campagne introuvable.',404);
 const found=await one('SELECT organizer_id FROM events WHERE id=$1 AND ($2::uuid IS NULL OR organizer_id=$2)',[id,owner],transaction);
 if(!found)throw fail('Campagne introuvable.',404);
 const organizer=await one('SELECT id,full_name FROM users WHERE id=$1 FOR UPDATE',[found.organizer_id],transaction);
 const event=await one('SELECT id,title,organizer_id,commission_rate::float AS rate,archived_at FROM events WHERE id=$1 FOR UPDATE',[id],transaction);
 const control=await one('SELECT state,funds,claim_id FROM campaign_controls WHERE event_id=$1 FOR UPDATE',[id],transaction);
 if(event.archived_at||control?.state==='deleted')throw fail('Cette campagne n’est plus modifiable.');
 if(control?.funds==='refunding')throw fail('Les votants sont remboursés : la commission ne change plus.');
 return {organizer,event,control};
}
// Seuls les votes réellement encaissés et inscrits au grand livre sont corrigés, changements précédents compris.
async function collected(id,transaction){
 const booked="EXISTS(SELECT 1 FROM financial_book b WHERE b.source_id=p.id AND b.kind IN ('mobile_vote','card_vote'))";
 const row=await one(`SELECT count(*)::int AS payments,coalesce(sum(p.amount_fcfa) FILTER(WHERE ${booked}),0)::bigint AS base,
   coalesce(sum(p.commission_amount) FILTER(WHERE ${booked}),0)::bigint+${adjusted('$1')}::bigint AS commission,
   (SELECT coalesce(sum(a.amount_fcfa),0)::bigint FROM partner_commission_entries a JOIN payments x ON x.id=a.payment_id WHERE a.kind='accrual' AND x.event_id=$1) AS partners
  ${PAID} AND ${REAL}`,[id],transaction);
 return {payments:row.payments,base:Number(row.base),commission:Number(row.commission),partners:Number(row.partners)};
}
const pendingOf=(id,transaction)=>one("SELECT * FROM campaign_commission_changes WHERE event_id=$1 AND status='pending' FOR UPDATE",[id],transaction);
const contractOf=(id,transaction)=>one("SELECT id,version FROM organizer_contracts WHERE event_id=$1 AND status='accepted' ORDER BY version DESC LIMIT 1",[id],transaction);

function avenant({change,event,organizer,contract,adjustment,base,agreedAt}){
 const lines=[`AVENANT ${change.id}`,contract?`Contrat ${contract.id}, version ${contract.version}`:'',`Campagne : ${event.title}`,`Organisateur : ${organizer.full_name}`,
  `Commission de VoteNow : ${percent(change.old_rate)} jusqu’ici, ${percent(change.new_rate)} désormais.`,
  change.scope==='next'?'Ce taux s’applique aux prochains votes. Les votes déjà reçus gardent leur taux.'
   :`Ce taux s’applique aux prochains votes et aux ${amount(base)} de votes déjà reçus.`,
  adjustment?`${amount(Math.abs(adjustment))} passent ${adjustment>0?'de l’organisateur à VoteNow':'de VoteNow à l’organisateur'}.`:'',
  change.agreement_required?`Accepté par l’organisateur depuis son espace le ${agreedAt}.`:`Appliqué par VoteNow le ${agreedAt}.`,
  'Les autres conditions du contrat ne changent pas.'];
 return lines.filter(Boolean).join('\n');
}
// Déplace la différence par une écriture neuve : aucun vote ni aucune transaction n'est réécrit.
async function move(change,event,organizer,adjustment,transaction){
 if(!adjustment)return;
 const campaign=`organizer_campaign_available:${event.id}`;
 if(adjustment<0){
  await q('UPDATE users SET balance_fcfa=balance_fcfa+$2,updated_at=now() WHERE id=$1',[organizer.id,-adjustment],transaction);
  return book('commission_adjustment',change.entry_id,{commercial_commission:-adjustment,[campaign]:adjustment},transaction);
 }
 const money=await campaignMoney(event.id,transaction);
 const isolated=Math.min(adjustment,Math.max(0,money.isolated)),shared=Math.min(adjustment-isolated,money.shared),missing=adjustment-isolated-shared;
 const lines={commercial_commission:-adjustment};
 if(isolated)lines[await debts.take(organizer.id,event.id,isolated,transaction)]=isolated;
 if(shared)lines[await debts.take(organizer.id,null,shared,transaction)]=shared;
 if(missing){
  // Argent déjà retiré : repris sur les prochains votes de cette campagne.
  lines[receivable(organizer.id)]=missing;
  await debts.record({organizer:organizer.id,event:event.id,kind:'commission',amount:missing},transaction);
 }
 return book('commission_adjustment',change.entry_id,lines,transaction);
}
async function apply(actor,change,{event,organizer},expected,transaction){
 const now=await collected(event.id,transaction),all=change.scope==='all';
 const adjustment=all?part(now.base,Number(change.new_rate))-now.commission:0;
 if(all&&expected!==adjustment)throw fail('De nouveaux votes sont arrivés. Vérifiez le montant, puis confirmez.',409,'COMMISSION_AMOUNT_CHANGED');
 const contract=await contractOf(event.id,transaction),base=all?now.base:0;
 const agreedAt=new Date().toLocaleString('fr-FR',{timeZone:'Africa/Douala',dateStyle:'long',timeStyle:'short'});
 const document=avenant({change,event,organizer,contract,adjustment,base,agreedAt});
 await move(change,event,organizer,adjustment,transaction);
 await q('UPDATE events SET commission_rate=$2,commission_rate_override=$2,updated_at=now() WHERE id=$1',[event.id,change.new_rate],transaction);
 const done=await one(`UPDATE campaign_commission_changes SET status='applied',decided_by=$2,decided_at=clock_timestamp(),base_fcfa=$3,adjustment_fcfa=$4,document=$5,digest=$6,contract_id=$7
  WHERE id=$1 RETURNING *`,[change.id,actor.id,base,adjustment,document,createHash('sha256').update(document).digest('hex'),contract?.id||null],transaction);
 await q(`INSERT INTO transaction_admin_actions(actor_id,actor_name,action,entity_type,entity_id,reason,details) VALUES($1,$2,'CAMPAIGN_COMMISSION_CHANGED','campaign_commission',$3,$4,$5::jsonb)`,
  [actor.id,actor.full_name||'VoteNow',event.id,`Avenant ${change.id}`,JSON.stringify({old_rate:Number(change.old_rate),new_rate:Number(change.new_rate),scope:change.scope,adjustment})],transaction);
 return done;
}
const close=(change,status,actor,transaction)=>q('UPDATE campaign_commission_changes SET status=$2,decided_by=$3,decided_at=clock_timestamp() WHERE id=$1',[change.id,status,actor.id],transaction);
const effect=(change,adjustment)=>change.scope==='next'?'Pour les prochains votes seulement.'
 :adjustment?`${amount(Math.abs(adjustment))} ${adjustment>0?'passent de votre solde à VoteNow':'sont ajoutés à votre solde'}.`:'';

// ---------- Administrateur ----------
async function change(actor,id,input={}){
 const next=validRate(input.commission_rate),scope=input.scope;
 if(!['next','all'].includes(scope))throw fail('Choisissez les votes concernés.',400);
 return db.transaction(async transaction=>{
  const state=await lock(id,transaction),{event,organizer,control}=state,now=await collected(id,transaction),old=await pendingOf(id,transaction);
  const adjustment=scope==='all'?part(now.base,next)-now.commission:0;
  if(next===event.rate&&!adjustment)throw fail('C’est déjà le taux de cette campagne.');
  if(old)await close(old,'cancelled',actor,transaction);
  // Avant le premier vote payé, aucun argent n'est en jeu : le taux s'applique directement.
  const agreement=now.payments>0&&(next>event.rate||adjustment>0);
  const row=await one(`INSERT INTO campaign_commission_changes(id,entry_id,event_id,organizer_id,old_rate,new_rate,scope,status,agreement_required,proposed_by)
   VALUES($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9) RETURNING *`,[ulid(),randomUUID(),id,organizer.id,event.rate,next,scope,agreement,actor.id],transaction);
  if(scope==='all'&&input.expected_fcfa!==adjustment)throw fail('De nouveaux votes sont arrivés. Vérifiez le montant, puis confirmez.',409,'COMMISSION_AMOUNT_CHANGED');
  const done=agreement?null:await apply(actor,row,state,input.expected_fcfa,transaction);
  const claim=await conversations.notice(actor,{user:organizer.id,event:id,claim:old?.claim_id||control?.claim_id||null,category:'campaign',subject:`${event.title} : commission`,
   body:agreement?`VoteNow propose une commission de ${percent(next)} au lieu de ${percent(event.rate)}. ${effect(row,adjustment)} Acceptez ou refusez depuis la page de votre campagne.`
    :`La commission de votre campagne passe de ${percent(event.rate)} à ${percent(next)}. ${effect(row,adjustment)}`},transaction);
  if(agreement)await q('UPDATE campaign_commission_changes SET claim_id=$2 WHERE id=$1',[row.id,claim],transaction);
  return {status:done?'applied':'pending'};
 });
}
async function cancel(actor,id){
 return db.transaction(async transaction=>{
  const {event,organizer}=await lock(id,transaction),row=await pendingOf(id,transaction);
  if(!row)throw fail('Aucune proposition en attente.');
  await close(row,'cancelled',actor,transaction);
  await conversations.notice(actor,{user:organizer.id,event:id,claim:row.claim_id,category:'campaign',subject:`${event.title} : commission`,body:'VoteNow retire sa proposition. Le taux actuel de votre contrat continue.'},transaction);
  return {status:'cancelled'};
 });
}
// ---------- Organisateur ----------
async function answer(user,id,input={}){
 return db.transaction(async transaction=>{
  const state=await lock(id,transaction,user.id),row=await pendingOf(id,transaction);
  if(!row||row.id!==input.id)throw fail('Cette proposition n’est plus en attente.');
  if(typeof input.accept!=='boolean')throw fail('Réponse invalide.',400);
  if(input.accept&&state.event.rate!==Number(row.old_rate))throw fail('Le taux de votre campagne a changé entre-temps. VoteNow doit vous faire une nouvelle proposition.');
  if(input.accept)await apply(user,row,state,input.expected_fcfa,transaction);
  else await close(row,'refused',user,transaction);
  await conversations.request(user,{event:id,claim:row.claim_id,category:'campaign',subject:`${state.event.title} : commission`,
   body:input.accept?`J’accepte la commission de ${percent(row.new_rate)}.`:`Je refuse la commission de ${percent(row.new_rate)}.`},transaction);
  return {status:input.accept?'applied':'refused'};
 });
}
const view=row=>({id:row.id,old_rate:Number(row.old_rate),new_rate:Number(row.new_rate),scope:row.scope,status:row.status,by_organizer:row.agreement_required,
 adjustment:Number(row.adjustment_fcfa),document:row.document,proposed_at:row.proposed_at,decided_at:row.decided_at});
async function detail(id,owner=null){
 if(!uuid(id))throw fail('Campagne introuvable.',404);
 const event=await one('SELECT id,commission_rate::float AS rate FROM events WHERE id=$1 AND ($2::uuid IS NULL OR organizer_id=$2)',[id,owner]);
 if(!event)throw fail('Campagne introuvable.',404);
 const [now,rows,money,due,partner]=await Promise.all([collected(id),q('SELECT * FROM campaign_commission_changes WHERE event_id=$1 ORDER BY id DESC LIMIT 30',[id]),campaignMoney(id),
  one("SELECT coalesce(sum(amount_fcfa-paid_fcfa),0)::bigint AS due FROM organizer_debts WHERE event_id=$1 AND kind='commission'",[id]),
  owner?null:one(`SELECT a.reward_share_bps AS share FROM events e JOIN partner_referrals r ON r.organizer_id=e.organizer_id JOIN partners x ON x.id=r.partner_id AND x.status='active'
   JOIN partner_agreements a ON a.id=x.agreement_id AND a.status='signed' WHERE e.id=$1 LIMIT 1`,[id])]);
 const pending=rows.find(row=>row.status==='pending');
 return {rate:event.rate,base:now.base,commission:now.commission,payments:now.payments,available:money.remaining,due:Number(due.due),
  pending:pending?{...view(pending),expected:pending.scope==='all'?part(now.base,Number(pending.new_rate))-now.commission:0}:null,
  changes:rows.filter(row=>row.status!=='pending'&&(!owner||row.status!=='cancelled')).map(view),
  ...(owner?{}:{partners:now.partners,partner_rate:partner?.share&&(now.partners||!now.payments)?Number(partner.share)/100:0})};
}
module.exports={change,cancel,answer,detail};
