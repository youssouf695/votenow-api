const db=require('../config/database');
const access=require('./accountAccess');
const conversations=require('./conversations');
const refunds=require('./campaignRefund');
const {publicationFailure,publicationMessage}=require('./organizerContracts');
const q=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await q(...args))[0];
const fail=(message,status=409,code)=>Object.assign(new Error(message),{status,...(code?{code}:{})});
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);

const reasons={
 content:'Contenu inapproprié',deception:'Tromperie ou fausse identité',photos:'Photos utilisées sans accord',
 rules:'Règles de VoteNow non respectées',request:'Demande de l’organisateur',other:'Autre motif'
};
const published=['active','paused','closed'];
const VISIBLE=event=>`NOT EXISTS (SELECT 1 FROM campaign_controls cc WHERE cc.event_id=${event}.id AND cc.state='deleted')`;

function decision(input){
 if(!Object.hasOwn(reasons,input.reason_code))throw fail('Choisissez un motif.',400);
 const message=typeof input.message==='string'?input.message.trim():'';
 if(message.length<3||message.length>1000)throw fail('Écrivez un message à l’organisateur (1 000 caractères maximum).',400);
 return {code:input.reason_code,message};
}
async function log(actor,action,type,id,reason,details,transaction){
 await q(`INSERT INTO transaction_admin_actions(actor_id,actor_name,action,entity_type,entity_id,reason,details) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
  [actor.id,actor.full_name||'VoteNow',action,type,id,reason,JSON.stringify(details||{})],transaction);
}
const control=(id,transaction)=>one('SELECT * FROM campaign_controls WHERE event_id=$1 FOR UPDATE',[id],transaction);
// Toujours l'organisateur avant la campagne : même ordre que les retraits et les paiements Card.
async function lock(id,transaction,organizerId=null){
 if(!uuid(id))throw fail('Campagne introuvable.',404);
 const found=await one('SELECT organizer_id FROM events WHERE id=$1 AND ($2::uuid IS NULL OR organizer_id=$2)',[id,organizerId],transaction);
 if(!found)throw fail('Campagne introuvable.',404);
 const owner=await one('SELECT id,full_name,role FROM users WHERE id=$1 FOR UPDATE',[found.organizer_id],transaction);
 const event=await one('SELECT id,organizer_id,title,status::text AS status,archived_at,total_votes FROM events WHERE id=$1 FOR UPDATE',[id],transaction);
 return {owner,event,current:await control(id,transaction)};
}
async function save(event,actor,kind,values,transaction){
 const columns=Object.keys(values);
 return one(`INSERT INTO campaign_controls(event_id,updated_by,actor_kind,${columns}) VALUES($1,$2,$3,${columns.map((_,i)=>`$${i+4}`)})
  ON CONFLICT(event_id) DO UPDATE SET updated_by=excluded.updated_by,actor_kind=excluded.actor_kind,updated_at=clock_timestamp(),
  ${columns.map(name=>`${name}=excluded.${name}`)} RETURNING *`,[event.id,actor.id,kind,...Object.values(values)],transaction);
}
const place=(event,status,archived,transaction)=>q('UPDATE events SET status=$2,archived_at=$3,updated_at=now() WHERE id=$1',[event.id,status,archived],transaction);
// Une même conversation suit la campagne du premier avis jusqu'à la décision finale.
async function tell(actor,owner,event,claimId,subject,body,transaction){
 return conversations.notice(actor,{user:owner.id,event:event?.id||null,claim:claimId,category:event?'campaign':'account',subject,body},transaction);
}
const frozenAfter=current=>current?.funds==='refunding'?'refunding':'frozen';

async function disableLocked(actor,{owner,event,current},choice,transaction,claimId=null){
 const claim=await tell(actor,owner,event,claimId||current?.claim_id,`${event.title} : campagne désactivée`,`${reasons[choice.code]}. ${choice.message}`,transaction);
 await place(event,'paused',null,transaction);
 await save(event,actor,'admin',{state:'disabled',previous_status:event.status==='paused'?'active':event.status,previous_archived_at:null,
  reason_code:choice.code,message:choice.message,funds:frozenAfter(current),claim_id:claim,stop_requested_at:null},transaction);
 await log(actor,'CAMPAIGN_DISABLED','campaign',event.id,reasons[choice.code],{message:choice.message},transaction);
 return claim;
}
async function removeLocked(actor,kind,{owner,event,current},choice,transaction,notify=true){
 const known=current&&current.state!=='online';
 const claim=notify&&kind==='admin'
  ?await tell(actor,owner,event,current?.claim_id,`${event.title} : campagne supprimée`,`${reasons[choice.code]}. ${choice.message}`,transaction):current?.claim_id||null;
 await place(event,event.status==='draft'?'draft':'paused',event.archived_at||new Date(),transaction);
 await save(event,actor,kind,{state:'deleted',previous_status:known?current.previous_status:event.status==='paused'?'active':event.status,
  previous_archived_at:known?current.previous_archived_at:event.archived_at,reason_code:choice?.code||null,message:choice?.message||null,
  funds:kind==='organizer'?'free':frozenAfter(current),claim_id:claim,stop_requested_at:null},transaction);
 await log(actor,'CAMPAIGN_DELETED','campaign',event.id,choice?reasons[choice.code]:'Supprimée par l’organisateur',{message:choice?.message||null,by:kind},transaction);
}

const actions={
 async disable(actor,state,input,transaction){
  if(state.event.archived_at||!published.includes(state.event.status)||(state.current&&state.current.state!=='online'))
   throw fail('Cette campagne n’est pas en ligne.');
  await disableLocked(actor,state,decision(input),transaction);
 },
 async delete(actor,state,input,transaction){
  if(state.current?.state==='deleted')throw fail('Cette campagne est déjà supprimée.');
  await removeLocked(actor,'admin',state,decision(input),transaction);
 },
 async enable(actor,{owner,event,current},input,transaction){
  if(current?.funds==='refunding')throw fail('Les votants sont remboursés : cette campagne ne peut plus revenir en ligne.');
  if(event.archived_at||event.status!=='paused')throw fail('Cette campagne n’est pas désactivée.');
  if((await access.read(owner.id,transaction)).access!=='active')throw fail('Débloquez le compte avant de réactiver la campagne.');
  await save(event,actor,'admin',{state:'online',funds:'free',reason_code:null,message:null,stop_requested_at:null},transaction);
  await place(event,current?.previous_status==='closed'?'closed':'active',null,transaction);
  if(current?.claim_id)await tell(actor,owner,event,current.claim_id,null,'Votre campagne est de nouveau en ligne.',transaction);
  await log(actor,'CAMPAIGN_ENABLED','campaign',event.id,'Campagne réactivée',{},transaction);
 },
 async restore(actor,{owner,event,current},input,transaction){
  if(current?.state!=='deleted')throw fail('Cette campagne n’est pas supprimée.');
  // Un brouillon ou une campagne déjà archivée n'a jamais été en ligne : elle retrouve simplement son état.
  const direct=current.funds!=='refunding'&&(current.previous_status==='draft'||current.previous_archived_at!==null);
  await save(event,actor,'admin',{state:direct?'online':'disabled',funds:current.funds==='refunding'?'refunding':direct?'free':'frozen'},transaction);
  await place(event,direct?current.previous_status:'paused',current.previous_archived_at,transaction);
  if(current.claim_id)await tell(actor,owner,event,current.claim_id,null,'Votre campagne est restaurée. Elle reste désactivée pour le moment.',transaction);
  await log(actor,'CAMPAIGN_RESTORED','campaign',event.id,'Campagne restaurée',{},transaction);
 },
 async release(actor,{owner,event,current},input,transaction){
  if(!current||current.state==='online'||current.funds!=='frozen')throw fail('Aucun argent gelé à libérer sur cette campagne.');
  if((await access.read(owner.id,transaction)).access!=='active')throw fail('Débloquez le compte avant de libérer l’argent.');
  await save(event,actor,'admin',{state:current.state,funds:'released'},transaction);
  if(current.claim_id)await tell(actor,owner,event,current.claim_id,null,'L’argent de cette campagne est libéré : vous pouvez le retirer.',transaction);
  await log(actor,'CAMPAIGN_FUNDS_RELEASED','campaign',event.id,'Argent libéré',{},transaction);
 },
 async refund(actor,state,input,transaction){
  const {owner,event,current}=state,amounts=await refunds.launch(actor,state,transaction);
  await save(event,actor,'admin',{state:current.state,funds:'refunding'},transaction);
  await tell(actor,owner,event,current.claim_id,`${event.title} : votants remboursés`,`Les votants de cette campagne sont remboursés.${amounts.missing?` Il manque ${amounts.missing.toLocaleString('fr-FR')} FCFA, déjà retirés : vos autres gains les règlent d’abord.`:''} Les frais d’envoi sont à votre charge.`,transaction);
  await log(actor,'CAMPAIGN_REFUND_STARTED','campaign',event.id,'Remboursement des votants',{amount:amounts.total,payments:amounts.payments,missing:amounts.missing},transaction);
 },
 async refund_retry(actor,{event},input,transaction){
  const done=await refunds.retry(actor,event.id,input,transaction);
  await log(actor,'CAMPAIGN_REFUND_RETRIED','campaign',event.id,'Renvoi à un votant',done,transaction);
 },
 async refund_mark(actor,{event},input,transaction){
  const done=await refunds.mark(actor,event.id,input,transaction);
  await log(actor,'CAMPAIGN_REFUND_MARKED','campaign',event.id,`Votant remboursé à la main, référence ${done.reference}`,done,transaction);
 }
};
async function act(actor,id,input){
 if(!Object.hasOwn(actions,input.action))throw fail('Action inconnue.',400);
 if(input.action==='refund'&&uuid(id))await refunds.prepare(actor,id);
 if(input.action==='refund_mark'&&uuid(id))await refunds.verify(id,input.transfer);
 try{
  await db.transaction(async transaction=>actions[input.action](actor,await lock(id,transaction),input,transaction));
 }catch(error){
  if(publicationFailure(error))throw fail(publicationMessage,409,'CONTRACT_REQUIRED');
  throw error;
 }
 return detail(id);
}

// ---------- Organisateur ----------
async function activity(id,transaction){
 return one(`SELECT (SELECT coalesce(total_votes,0)>0 FROM events WHERE id=$1) OR EXISTS(SELECT 1 FROM votes WHERE event_id=$1)
   OR EXISTS(SELECT 1 FROM payments WHERE event_id=$1 AND status IN ('success','refunded')) AS voted,
  EXISTS(SELECT 1 FROM payments WHERE event_id=$1 AND status='pending') AS pending`,[id],transaction);
}
async function remove(user,id){
 return db.transaction(async transaction=>{
  const state=await lock(id,transaction,user.id);
  if(state.current?.state==='deleted')throw fail('Campagne introuvable.',404);
  if(state.current?.state==='disabled')throw fail('Cette campagne est désactivée par VoteNow. Répondez dans la messagerie.');
  const used=await activity(id,transaction);
  if(used.voted)throw fail('Des votants ont déjà payé. Demandez l’arrêt de la campagne à VoteNow.',409,'CAMPAIGN_HAS_VOTES');
  if(used.pending)throw fail('Un paiement est en cours sur cette campagne. Réessayez plus tard ou demandez son arrêt.',409,'CAMPAIGN_PAYMENT_PENDING');
  await removeLocked(user,'organizer',state,null,transaction);
  return {message:'Campagne supprimée.'};
 });
}
async function requestStop(user,id,input){
 const message=typeof input.message==='string'?input.message.trim():'';
 if(message.length<3||message.length>1000)throw fail('Expliquez votre demande (1 000 caractères maximum).',400);
 return db.transaction(async transaction=>{
  const {event,current}=await lock(id,transaction,user.id);
  if(event.archived_at||!published.includes(event.status)||(current&&current.state!=='online'))throw fail('Cette campagne n’est pas en ligne.');
  if(current?.stop_requested_at)throw fail('Votre demande est déjà envoyée.');
  const claim=await conversations.request(user,{event:event.id,claim:current?.claim_id||null,category:'campaign',subject:`${event.title} : demande d’arrêt`,body:message},transaction);
  await save(event,user,'organizer',{state:'online',claim_id:claim,stop_requested_at:new Date(),message},transaction);
  await log(user,'CAMPAIGN_STOP_REQUESTED','campaign',event.id,'Demande d’arrêt',{message},transaction);
  return {message:'Demande envoyée.',conversation:claim};
 });
}
// Un brouillon ou une campagne sans vote se supprime ; une campagne terminée s'archive.
async function assertArchivable(id,transaction){
 if(await one("SELECT 1 FROM campaign_controls WHERE event_id=$1 AND state<>'online'",[id],transaction))
  throw fail('Cette campagne est désactivée par VoteNow. Répondez dans la messagerie.');
 const event=await one("SELECT status::text AS status,(status='closed' OR (ends_at IS NOT NULL AND ends_at<=now())) AS finished FROM events WHERE id=$1",[id],transaction);
 if(event.finished)return;
 const used=await activity(id,transaction);
 if(used.voted||used.pending)throw fail('Des votants ont déjà payé. Demandez l’arrêt de la campagne à VoteNow.',409,'CAMPAIGN_HAS_VOTES');
}
// Avancer la fin ou repousser le début arrête les votes : dès le premier paiement, la fin garde un préavis de 48 heures.
const NOTICE=48*3600e3;
function scheduleDate(value){
 if(value===null||value==='')return null;
 const date=value instanceof Date?value:typeof value==='string'&&/^\d{4}-\d{2}-\d{2}/.test(value)?new Date(value):null;
 if(!date||!Number.isFinite(date.getTime()))throw fail('Date invalide.',400);
 return date;
}
async function assertSchedule(event,updates,transaction){
 const time=value=>value===null||value===undefined?null:new Date(value).getTime(),now=Date.now();
 // La date contrôlée est exactement celle qui sera enregistrée.
 for(const key of ['starts_at','ends_at'])if(updates[key]!==undefined)updates[key]=scheduleDate(updates[key]);
 const changed=key=>updates[key]!==undefined&&time(updates[key])!==time(event[key]);
 const end=time(updates.ends_at),previous=time(event.ends_at);
 const stops=changed('ends_at')&&end!==null&&(previous===null||end<previous)&&end<now+NOTICE;
 const delays=changed('starts_at')&&time(updates.starts_at)>now;
 if(!stops&&!delays)return;
 const used=await activity(event.id,transaction);
 if(!used.voted&&!used.pending)return;
 throw fail(stops?'Des votants ont déjà payé. Choisissez une fin dans au moins 48 heures, ou demandez l’arrêt de la campagne à VoteNow.'
  :'Des votants ont déjà payé. Le début de la campagne ne peut plus être repoussé.',409,'CAMPAIGN_HAS_VOTES');
}
const summary=row=>row&&(row.state!=='online'||row.stop_requested_at)?{state:row.state,by:row.actor_kind,reason_code:row.reason_code,message:row.message,
 funds:row.funds,conversation:row.claim_id,stop_requested_at:row.stop_requested_at,replied:row.replied??false}:null;
const REPLIED=`EXISTS(SELECT 1 FROM financial_claim_messages m WHERE m.claim_id=c.claim_id AND m.author_role='user' AND m.created_at>c.updated_at)`;
async function forEvents(ids,transaction){
 if(!ids.length)return new Map();
 const rows=await q(`SELECT c.*,${REPLIED} AS replied FROM campaign_controls c WHERE c.event_id=ANY($1::uuid[])`,[ids],transaction);
 return new Map(rows.map(row=>[row.event_id,summary(row)]));
}
async function deletable(ids){
 if(!ids.length)return new Set();
 const rows=await q(`SELECT e.id FROM events e WHERE e.id=ANY($1::uuid[]) AND coalesce(e.total_votes,0)=0
  AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.event_id=e.id AND p.status IN ('success','refunded','pending'))
  AND NOT EXISTS(SELECT 1 FROM votes v WHERE v.event_id=e.id)
  AND NOT EXISTS(SELECT 1 FROM campaign_controls c WHERE c.event_id=e.id AND c.state<>'online')`,[ids]);
 return new Set(rows.map(row=>row.id));
}
// Paramètre de route : une campagne supprimée n'existe plus que pour l'administrateur.
async function hideDeleted(req,res,next,id){
 // PostgreSQL accepte aussi un identifiant sans tirets ou entre accolades : toute autre forme est refusée.
 if(!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))return res.status(404).json({error:'Campagne introuvable'});
 if(req.user?.role==='admin')return next();
 try{
  if(await one("SELECT 1 FROM campaign_controls WHERE event_id=$1 AND state='deleted'",[id]))return res.status(404).json({error:'Campagne introuvable'});
  return next();
 }catch{return res.status(503).json({error:'Campagne temporairement indisponible'});}
}
const unavailable=slug=>one("SELECT 1 FROM events e JOIN campaign_controls c ON c.event_id=e.id WHERE e.slug=$1 AND c.state<>'online' AND coalesce(c.previous_status,'')<>'draft'",[slug]);

// ---------- Administrateur : lecture ----------
async function detail(id){
 if(!uuid(id))throw fail('Campagne introuvable.',404);
 const event=await one('SELECT id,organizer_id,status::text AS status,archived_at FROM events WHERE id=$1',[id]);
 if(!event)throw fail('Campagne introuvable.',404);
 const [row,money,account,history,refund]=await Promise.all([
  one(`SELECT c.*,${REPLIED} AS replied FROM campaign_controls c WHERE c.event_id=$1`,[id]),
  require('./campaignFunds').campaignMoney(id),
  access.read(event.organizer_id),
  q(`SELECT action,reason,details->>'message' AS message,actor_name,created_at FROM transaction_admin_actions
   WHERE entity_type='campaign' AND entity_id=$1 ORDER BY id DESC LIMIT 30`,[id]),
  refunds.view(id)
 ]);
 const count=await one("SELECT count(*)::int AS n FROM events WHERE organizer_id=$1 AND archived_at IS NULL AND status IN ('active','closed')",[event.organizer_id]);
 return {control:{state:row?.state==='deleted'?'deleted':row?.state==='disabled'||(event.status==='paused'&&!event.archived_at)?'disabled':event.status==='draft'?'draft':event.archived_at?'archived':'online',
   by:row?.actor_kind||null,reason_code:row?.reason_code||null,message:row?.message||null,funds:row?.funds||'free',conversation:row?.claim_id||null,
   stop_requested_at:row?.stop_requested_at||null,replied:row?.replied||false},
  money,refund,refund_quote:!refund&&refunds.eligible(row)?await refunds.figures(id):null,
  account:{...account,published_campaigns:count.n},history};
}

// ---------- Compte ----------
async function target(actor,id,transaction){
 if(!uuid(id))throw fail('Compte introuvable.',404);
 const user=await one('SELECT id,full_name,email,role::text AS role FROM users WHERE id=$1 FOR UPDATE',[id],transaction);
 if(!user)throw fail('Compte introuvable.',404);
 if(user.role==='admin'||user.id===actor.id)throw fail('Le compte d’un administrateur ne se bloque ni ne se supprime ici.',403);
 return user;
}
const restrict=(actor,user,values,transaction)=>q(`INSERT INTO user_restrictions(user_id,suspended,level,reason,reason_code,message,claim_id,updated_by)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_id) DO UPDATE SET suspended=excluded.suspended,level=excluded.level,reason=excluded.reason,
 reason_code=excluded.reason_code,message=excluded.message,claim_id=coalesce(excluded.claim_id,user_restrictions.claim_id),updated_by=excluded.updated_by,updated_at=now()`,
 [user.id,values.suspended,values.level,values.reason,values.code||null,values.message||null,values.claim||null,actor.id],transaction);
const campaignsOf=(id,transaction,archived)=>q(`SELECT e.id FROM events e WHERE e.organizer_id=$1 ${archived?'':"AND e.archived_at IS NULL AND e.status IN ('active','paused','closed')"} ORDER BY e.id`,[id],transaction);

const accountActions={
 async block(actor,user,input,transaction){
  const choice=decision(input),current=await access.read(user.id,transaction);
  if(current.access!=='active')throw fail('L’accès de ce compte est déjà restreint.');
  const claim=await tell(actor,user,null,current.claim_id,'Votre compte est bloqué',`${reasons[choice.code]}. ${choice.message}`,transaction);
  await restrict(actor,user,{suspended:true,level:'blocked',reason:reasons[choice.code],code:choice.code,message:choice.message,claim},transaction);
  for(const {id} of await campaignsOf(user.id,transaction)){
   const state=await lock(id,transaction);
   if(!state.current||state.current.state==='online')await disableLocked(actor,state,choice,transaction,state.current?.claim_id||claim);
  }
  await log(actor,'ACCOUNT_BLOCKED','account',user.id,reasons[choice.code],{message:choice.message},transaction);
 },
 async unblock(actor,user,input,transaction){
  const current=await access.read(user.id,transaction);
  if(current.access!=='blocked')throw fail('Ce compte n’est pas bloqué.');
  await restrict(actor,user,{suspended:false,level:'suspended',reason:'Compte débloqué'},transaction);
  await tell(actor,user,null,current.claim_id,'Votre compte est débloqué','Votre compte est débloqué. Vos campagnes restent désactivées jusqu’à leur réactivation par VoteNow.',transaction);
  await log(actor,'ACCOUNT_UNBLOCKED','account',user.id,'Compte débloqué',{},transaction);
 },
 async delete(actor,user,input,transaction){
  const choice=decision(input);
  if((await access.read(user.id,transaction)).access==='deleted')throw fail('Ce compte est déjà supprimé.');
  for(const {id} of await campaignsOf(user.id,transaction,true)){
   const state=await lock(id,transaction);
   if(state.current?.state!=='deleted')await removeLocked(actor,'admin',state,choice,transaction,false);
  }
  await restrict(actor,user,{suspended:true,level:'deleted',reason:reasons[choice.code],code:choice.code,message:choice.message},transaction);
  await q('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[user.id],transaction);
  await log(actor,'ACCOUNT_DELETED','account',user.id,reasons[choice.code],{message:choice.message},transaction);
 },
 async restore(actor,user,input,transaction){
  if((await access.read(user.id,transaction)).access!=='deleted')throw fail('Ce compte n’est pas supprimé.');
  await restrict(actor,user,{suspended:false,level:'suspended',reason:'Compte restauré'},transaction);
  await log(actor,'ACCOUNT_RESTORED','account',user.id,'Compte restauré',{},transaction);
 }
};
async function actOnAccount(actor,id,input){
 if(!Object.hasOwn(accountActions,input.action))throw fail('Action inconnue.',400);
 const user=await db.transaction(async transaction=>{
  const row=await target(actor,id,transaction);
  await accountActions[input.action](actor,row,input,transaction);
  return row;
 });
 // Un compte clos n'ouvre plus la messagerie : le motif part par e-mail.
 if(input.action==='delete')require('./email').sendTransactionalEmail(user.email,{subject:'VoteNow : votre compte est fermé',
  textContent:`Votre compte VoteNow est fermé. ${reasons[input.reason_code]}. ${input.message.trim()}\n\nVotre historique et vos opérations financières sont conservés.`},user.full_name)
  .catch(()=>console.warn('[account.closed]',{code:'EMAIL_UNAVAILABLE'}));
 return require('./transactionAudit').account(id);
}
module.exports={act,detail,remove,requestStop,assertArchivable,assertSchedule,forEvents,deletable,hideDeleted,unavailable,actOnAccount,reasons,VISIBLE,log};
