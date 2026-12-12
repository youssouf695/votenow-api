const db=require('../config/database');
const {monotonicFactory}=require('ulid');
const id=monotonicFactory();
const q=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async (...args)=>(await q(...args))[0];
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const uuid=value=>typeof value==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const ulid=value=>typeof value==='string'&&/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value);
const value=(input,max,min=1)=>{
 if(typeof input!=='string'||input.trim().length<min||input.length>max||input.includes('\0'))throw fail('Vérifiez les champs de la réclamation.');
 return input.trim();
};
const statuses=['open','working','documents','provider','resolved','closed'];
const page=value=>Math.max(1,Math.min(10000,parseInt(value,10)||1));

async function scoped(user,key,admin,transaction,locked=false){
 if(!ulid(key))throw fail('Réclamation introuvable.',404);
 const row=await one(`SELECT * FROM financial_claims WHERE id=$1 AND ($2::uuid IS NULL OR organizer_id=$2)${locked?' FOR UPDATE':''}`,[key,admin?null:user.id],transaction);
 if(!row)throw fail('Réclamation introuvable.',404);
 return row;
}
const scopedOps=`FROM kpay_operations o
 LEFT JOIN payments p ON o.kind='DEPOSIT' AND p.id=o.domain_id
 LEFT JOIN events e ON e.id=p.event_id
 LEFT JOIN withdrawals w ON o.kind='PAYOUT' AND w.id=o.domain_id
 LEFT JOIN wallet_topups t ON o.kind='WALLET_TOPUP' AND t.id=o.domain_id
 LEFT JOIN wallet_accounts a ON a.id=t.wallet_id
 WHERE $1 IN (e.organizer_id,w.organizer_id,a.user_id,p.wallet_user_id)`;
async function options(user,input){
 const event=input.event_id||null;
 if(event&&(typeof event!=='string'||event.length>200))throw fail('Campagne invalide.');
 const [campaigns,operations]=await Promise.all([
  q('SELECT slug AS id,title FROM events WHERE organizer_id=$1 ORDER BY created_at DESC LIMIT 100',[user.id]),
  q(`SELECT coalesce(nullif(o.provider_reference,''),nullif(o.provider_id,''),o.external_id) AS id,o.kind,o.expected_amount AS amount,e.slug AS event_id,
    o.updated_at ${scopedOps} AND ($2::text IS NULL OR $2=e.slug OR $2=e.id::text OR $2=w.event_id::text)
    AND ($3::text IS NULL OR o.domain_id::text=$3 OR $3 IN (o.external_id,o.provider_id,o.provider_reference,p.provider_ref,w.transaction_ref)) ORDER BY o.updated_at DESC LIMIT 50`,
   [user.id,event,typeof input.operation==='string'?input.operation:null])
 ]);
 return {campaigns,operations};
}
async function queue(claim,event,admin,transaction){
 if(admin)await q('INSERT INTO financial_claim_mail(event_id,claim_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[event,claim.id,claim.organizer_id],transaction);
 else await q(`INSERT INTO financial_claim_mail(event_id,claim_id,user_id)
  SELECT $1,$2,u.id FROM users u LEFT JOIN user_restrictions r ON r.user_id=u.id
  WHERE u.role='admin' AND NOT coalesce(r.suspended,false) ON CONFLICT DO NOTHING`,[event,claim.id],transaction);
}
async function message(claim,user,admin,body,status,transaction){
 const key=id();
 await q('INSERT INTO financial_claim_messages(id,claim_id,actor_id,admin,body,status) VALUES($1,$2,$3,$4,$5,$6)',
  [key,claim.id,user.id,admin,body,status],transaction);
 await q('UPDATE financial_claims SET updated_at=clock_timestamp(),status=coalesce($2,status) WHERE id=$1',
  [claim.id,status],transaction);
 await queue(claim,key,admin,transaction);
 return {id:key};
}
async function create(user,input){
 const subject=value(input.subject,150),body=value(input.body,8000);
 return db.transaction(async transaction=>{
  let event=input.event_id||null,operation=null;
  if(event&&(typeof event!=='string'||event.length>200||!await one('SELECT id FROM events WHERE (id::text=$1 OR slug=$1) AND organizer_id=$2',[event,user.id],transaction)))
   throw fail('Campagne introuvable.',404);
  if(event)event=(await one('SELECT id FROM events WHERE (id::text=$1 OR slug=$1) AND organizer_id=$2',[event,user.id],transaction))?.id||null;
  if(input.operation){
   if(typeof input.operation!=='string'||input.operation.length>160)throw fail('Opération introuvable.',404);
   const matches=await q(`SELECT o.id,coalesce(e.id,w.event_id) AS event_id ${scopedOps}
    AND (o.domain_id::text=$2 OR $2 IN (o.external_id,o.provider_id,o.provider_reference,p.provider_ref,w.transaction_ref)) LIMIT 2`,[user.id,input.operation],transaction);
   if(matches.length!==1)throw fail('Opération introuvable.',404);operation=matches[0];
   if(event&&event!==operation.event_id)throw fail('Opération introuvable.',404);
   event=operation.event_id||null;
  }
  const claim=await one(`INSERT INTO financial_claims(id,organizer_id,event_id,operation_id,reference,subject)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id,organizer_id`,
   [id(),user.id,event,operation?.id||null,input.reference?value(input.reference,150):null,subject],transaction);
  await message(claim,user,false,body,null,transaction);
  return {id:claim.id};
 });
}
async function list(user,input,admin){
 const status=input.status||null;
 if(status&&!statuses.includes(status))throw fail('Statut invalide.');
 const rows=await q(`SELECT c.id,c.subject,c.status,c.updated_at,e.title AS campaign,u.full_name AS organizer
    FROM financial_claims c JOIN users u ON u.id=c.organizer_id LEFT JOIN events e ON e.id=c.event_id
    WHERE ($1::uuid IS NULL OR c.organizer_id=$1) AND ($2::text IS NULL OR c.status=$2)
    AND (NOT $5 OR c.status IN ('open','working','provider'))
    AND strpos(lower(concat_ws(' ',c.id,c.subject,c.reference,e.title,u.full_name,u.email)),lower($3))>0
    ORDER BY c.updated_at DESC,c.id DESC LIMIT 26 OFFSET $4`,
  [admin?null:user.id,status,typeof input.q==='string'?input.q.trim().slice(0,150):'',(page(input.page)-1)*25,admin&&input.attention==='true']);
 return {items:rows.slice(0,25),has_more:rows.length>25};
}
async function detail(user,key,admin){
 const claim=await scoped(user,key,admin);
 const [thread,files,context,checks,refund]=await Promise.all([
  q(`SELECT m.id,m.admin,m.body,m.status,m.created_at FROM financial_claim_messages m WHERE m.claim_id=$1 ORDER BY m.id`,[key]),
  q('SELECT id,name,mime,internal,created_at FROM financial_claim_files WHERE claim_id=$1 AND ($2 OR NOT internal) ORDER BY id',[key,admin]),
  one(`SELECT e.title AS campaign,u.full_name AS organizer,o.kind,o.status AS operation_status,
    o.expected_amount,o.provider_id,o.provider_reference,o.external_id,
    coalesce(o.pricing_snapshot#>>'{provider_selection,provider_code}','kpay') AS provider,
    o.pricing_snapshot#>>'{provider_selection,account_key}' AS account
    FROM financial_claims c JOIN users u ON u.id=c.organizer_id LEFT JOIN events e ON e.id=c.event_id
    LEFT JOIN kpay_operations o ON o.id=c.operation_id WHERE c.id=$1`,[key]),
  admin?q('SELECT id,provider,evidence,created_at FROM financial_claim_checks WHERE claim_id=$1 ORDER BY id DESC LIMIT 30',[key]):[],
  one(`SELECT id,amount,status,category,updated_at,${admin?'method,reason,provider_ref,external_proof,funding_file,proof_file,':' '} claim_id
    FROM financial_claim_refunds WHERE operation_id=$1`,[claim.operation_id])
 ]);
 if(!admin){delete context.provider_id;delete context.provider_reference;delete context.external_id;delete context.account;}
 return {id:key,subject:claim.subject,status:claim.status,reference:claim.reference,thread,files,context,checks,refund};
}
async function reply(user,key,input,admin){
 return db.transaction(async transaction=>{
  const claim=await scoped(user,key,admin,transaction,true);
  if(claim.status==='closed')throw fail('Cette réclamation est clôturée.',409);
  const next=input.status||(!admin&&claim.status==='documents'?'working':null);
  if(input.status&&(!admin||!statuses.includes(input.status)))throw fail('Statut invalide.');
  if(next==='closed'&&await one("SELECT id FROM financial_claim_refunds WHERE claim_id=$1 AND status IN ('reserved','uncertain','pending')",[key],transaction))
   throw fail('Rapprochez le remboursement avant de clôturer.',409);
  await message(claim,user,admin,value(input.body,8000),next,transaction);
  return {ok:true};
 });
}
function mime(buffer){
 if(buffer.subarray(0,5).toString()==='%PDF-')return 'application/pdf';
 if(buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
 if(buffer.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
 return null;
}
async function upload(user,key,admin,name,buffer,privateFile=false){
 if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>1048576||!mime(buffer))throw fail('Justificatif PDF, PNG ou JPEG de 1 Mo maximum.');
 return db.transaction(async transaction=>{
  const claim=await scoped(user,key,admin,transaction,true);
  if(claim.status==='closed')throw fail('Cette réclamation est clôturée.',409);
  const count=await one('SELECT count(*)::int AS total FROM financial_claim_files WHERE claim_id=$1',[key],transaction);
  if(count.total>=20)throw fail('Limite de justificatifs atteinte.',409);
  const file=await one('INSERT INTO financial_claim_files(id,claim_id,actor_id,name,mime,content,internal) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',
   [id(),key,user.id,value(name,150).replace(/[\x00-\x1f\x7f]/g,''),mime(buffer),buffer,admin&&privateFile],transaction);
  let messageId=null;
  if(!(admin&&privateFile)){
   messageId=(await message(claim,user,admin,'📎 '+name,null,transaction)).id;
   const [ready]=await db.query("SELECT to_regclass('financial_claim_message_files') IS NOT NULL AS yes",{transaction,type:db.QueryTypes.SELECT,logging:false});
   if(ready?.yes)await q('INSERT INTO financial_claim_message_files(message_id,file_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[messageId,file.id],transaction);
  }
  return {...file,message_id:messageId};
 });
}
async function file(user,key,admin,fileId){
 await scoped(user,key,admin);
 if(!ulid(fileId))throw fail('Justificatif introuvable.',404);
 const row=await one('SELECT name,mime,content FROM financial_claim_files WHERE id=$1 AND claim_id=$2 AND ($3 OR NOT internal)',[fileId,key,admin]);
 if(!row)throw fail('Justificatif introuvable.',404);
 return row;
}
async function link(user,key,input){
 const ref=value(input.reference,150);
 return db.transaction(async transaction=>{
  const claim=await scoped(user,key,true,transaction,true);
  if(claim.operation_id||claim.status==='closed')throw fail('Action indisponible.',409);
  const rows=await q(`SELECT o.id,coalesce(e.id,w.event_id) AS event_id ${scopedOps}
   AND (o.domain_id::text=$2 OR o.external_id=$2 OR o.provider_id=$2 OR o.provider_reference=$2)
   AND ($3::uuid IS NULL OR $3=coalesce(e.id,w.event_id)) LIMIT 2`,[claim.organizer_id,ref,claim.event_id],transaction);
  if(rows.length!==1)throw fail('Aucune opération unique accessible avec cette référence.',404);
  await q('UPDATE financial_claims SET operation_id=$2,event_id=coalesce(event_id,$3) WHERE id=$1',[key,rows[0].id,rows[0].event_id],transaction);
  await message(claim,user,true,'Opération associée / Operation linked.','working',transaction);
  return {ok:true};
 });
}
async function interventionCount(){
 return (await one("SELECT count(*)::int AS total FROM financial_claims WHERE status IN ('open','working','provider')")).total;
}
async function notify(){
 const [claimColumn]=await q("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='financial_claim_mail' AND column_name='claimed_at') AS ready");
 const stale=claimColumn?.ready?"status='pending' OR (status='claimed' AND claimed_at<clock_timestamp()-interval '5 minutes')":"status='pending'";
 const stamp=claimColumn?.ready?',claimed_at=clock_timestamp()':'';
 const clear=claimColumn?.ready?',claimed_at=NULL':'';
 const jobs=await q(`WITH picked AS (
  SELECT event_id,user_id FROM financial_claim_mail WHERE ${stale}
  ORDER BY event_id LIMIT 10 FOR UPDATE SKIP LOCKED
 ), claimed AS (
  UPDATE financial_claim_mail n SET status='claimed'${stamp} FROM picked p
  WHERE (n.event_id,n.user_id)=(p.event_id,p.user_id) RETURNING n.*
 )
 SELECT c.*,u.email,u.role AS recipient_role,coalesce(r.suspended,false) AS suspended,
   (u.role='admin' OR f.organizer_id=u.id) AS allowed
 FROM claimed c JOIN users u ON u.id=c.user_id JOIN financial_claims f ON f.id=c.claim_id
 LEFT JOIN user_restrictions r ON r.user_id=u.id`);
 for(const job of jobs){
  let sent=false;
  if(job.allowed&&(job.recipient_role!=='admin'||!job.suspended)){
   try{
    const base=require('../config/env').clientUrl.replace(/\/$/,'');
    const path=job.recipient_role==='admin'?'/admin/claims':'/dashboard/claims';
    const url=`${base}${path}?claim=${encodeURIComponent(job.claim_id)}`;
    await require('./email').sendTransactionalEmail(job.email,{subject:'VoteNow — Nouveau message / New message',
     textContent:`Une conversation ${job.claim_id} a reçu une mise à jour. Ouvrez-la : ${url}\n\nConversation ${job.claim_id} was updated. Open it: ${url}`});
    sent=true;
   }catch{}
  }
  await q(`UPDATE financial_claim_mail SET status=$3${clear} WHERE event_id=$1 AND user_id=$2`,[job.event_id,job.user_id,sent?'sent':'failed']);
 }
}
const notificationTimer=setInterval(()=>notify().catch(()=>{}),15000);notificationTimer.unref?.();
module.exports={q,one,fail,id,uuid,ulid,value,scoped,options,create,link,list,detail,reply,upload,file,message,notify,interventionCount};
