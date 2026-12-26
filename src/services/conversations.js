const db=require('../config/database');
const claims=require('./financialClaims');
const {monotonicFactory}=require('ulid');
const makeId=monotonicFactory();
const categories=new Set(['account','campaign','vote','payment','withdrawal','wallet_card','partnership','technical','other']);
const statuses=new Set(['open','working','documents','provider','resolved','closed']);
const q=(sql,bind=[],tx)=>db.query(sql,{bind,transaction:tx,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await q(...args))[0];
const fail=(m,s=400)=>Object.assign(new Error(m),{status:s});
const ready=async()=>!!(await one("SELECT to_regclass('financial_claim_reads') IS NOT NULL AND to_regclass('conversation_admin_audit') IS NOT NULL AS yes"))?.yes;
function publicId(value){if(!claims.ulid(value))throw fail('Conversation introuvable.',404);return value;}
async function requireReady(){if(!await ready())throw fail('Messagerie indisponible : migration conversations requise.',503);}
async function scoped(user,id,admin,tx,lock=false){publicId(id);const row=await one(`SELECT * FROM financial_claims WHERE id=$1 AND ($2::uuid IS NULL OR organizer_id=$2)${lock?' FOR UPDATE':''}`,[id,admin?null:user.id],tx);if(!row)throw fail('Conversation introuvable.',404);return row;}
async function queue(claim,event,admin,tx){
 if(admin)await q('INSERT INTO financial_claim_mail(event_id,claim_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[event,claim.id,claim.organizer_id],tx);
 else await q(`INSERT INTO financial_claim_mail(event_id,claim_id,user_id) SELECT $1,$2,u.id FROM users u LEFT JOIN user_restrictions r ON r.user_id=u.id WHERE u.role='admin' AND NOT coalesce(r.suspended,false) ON CONFLICT DO NOTHING`,[event,claim.id],tx);
}
async function append(claim,actor,role,body,requestKey,tx,{status=null,event=null,files=[]}={}){
 const mid=makeId();
 const row=await one(`INSERT INTO financial_claim_messages(id,claim_id,actor_id,admin,author_role,body,status,idempotency_key,system_event)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,author_role,body,status,created_at`,[mid,claim.id,actor?.id||null,role!=='user',role,body,status,requestKey||null,event],tx);
 for(const file of files)await q('INSERT INTO financial_claim_message_files(message_id,file_id) VALUES($1,$2)',[row.id,file],tx);
 await q('UPDATE financial_claims SET updated_at=clock_timestamp(),last_activity_at=clock_timestamp(),status=coalesce($2,status),closed_at=CASE WHEN $2=\'closed\' THEN clock_timestamp() WHEN $2 IS NOT NULL THEN NULL ELSE closed_at END WHERE id=$1',[claim.id,status],tx);
 if(role!=='system')await queue(claim,row.id,role==='admin',tx);
 else await queue(claim,row.id,true,tx);
 return row;
}
async function operationFor(user,reference,tx){
 return q(`SELECT o.id,o.kind,o.status,o.expected_amount,coalesce(e.id,w.event_id) AS event_id FROM kpay_operations o
  LEFT JOIN payments p ON o.kind='DEPOSIT' AND p.id=o.domain_id LEFT JOIN events e ON e.id=p.event_id
  LEFT JOIN withdrawals w ON o.kind='PAYOUT' AND w.id=o.domain_id
  LEFT JOIN wallet_topups t ON o.kind='WALLET_TOPUP' AND t.id=o.domain_id LEFT JOIN wallet_accounts a ON a.id=t.wallet_id
  WHERE $1 IN (e.organizer_id,w.organizer_id,a.user_id,p.wallet_user_id)
   AND ($2 IN (o.external_id,o.provider_id,o.provider_reference,p.provider_ref,w.transaction_ref) OR o.domain_id::text=$2) LIMIT 2`,[user.id,reference],tx);
}
async function cardPaymentFor(user,reference,tx){return one(`SELECT p.provider_ref AS reference,p.status,p.amount_fcfa,p.method,e.id AS event_id
 FROM payments p JOIN candidates c ON c.id=p.candidate_id JOIN events e ON e.id=c.event_id
 WHERE (p.provider_ref=$2 OR p.id::text=$2) AND p.method='votenow_card' AND (p.wallet_user_id=$1 OR e.organizer_id=$1)`,[user.id,reference],tx);}
async function options(user,input={}){await requireReady();const [campaigns,operations]=await Promise.all([
 q(`SELECT DISTINCT e.slug AS reference,e.title FROM events e LEFT JOIN candidates c ON c.event_id=e.id LEFT JOIN payments p ON p.candidate_id=c.id
  WHERE e.organizer_id=$1 OR p.wallet_user_id=$1 ORDER BY e.title LIMIT 100`,[user.id]),
 q(`SELECT coalesce(nullif(o.provider_reference,''),nullif(o.provider_id,''),o.external_id) AS reference,o.kind,o.status,o.expected_amount AS amount,
  e.slug AS campaign_reference,e.title AS campaign,o.updated_at FROM kpay_operations o
  LEFT JOIN payments p ON o.kind='DEPOSIT' AND p.id=o.domain_id LEFT JOIN events e ON e.id=p.event_id
  LEFT JOIN withdrawals w ON o.kind='PAYOUT' AND w.id=o.domain_id LEFT JOIN wallet_topups t ON o.kind='WALLET_TOPUP' AND t.id=o.domain_id LEFT JOIN wallet_accounts a ON a.id=t.wallet_id
  WHERE $1 IN (e.organizer_id,w.organizer_id,a.user_id,p.wallet_user_id)
   AND ($2::text IS NULL OR $2 IN (o.external_id,o.provider_id,o.provider_reference,p.provider_ref,w.transaction_ref) OR o.domain_id::text=$2)
  ORDER BY o.updated_at DESC LIMIT 100`,[user.id,typeof input.operation_reference==='string'?input.operation_reference:null])
 ]);const cardOperations=await q(`SELECT p.provider_ref AS reference,'CARD_VOTE' AS kind,p.status,p.amount_fcfa AS amount,e.slug AS campaign_reference,e.title AS campaign,p.updated_at
  FROM payments p JOIN candidates c ON c.id=p.candidate_id JOIN events e ON e.id=c.event_id
  WHERE p.method='votenow_card' AND (p.wallet_user_id=$1 OR e.organizer_id=$1)
   AND ($2::text IS NULL OR p.provider_ref=$2 OR p.id::text=$2) ORDER BY p.updated_at DESC LIMIT 100`,[user.id,typeof input.operation_reference==='string'?input.operation_reference:null]);
 return {campaigns,operations:[...operations,...cardOperations].sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at)).slice(0,100)};}
async function create(user,input){
 await requireReady();
 const subject=claims.value(input.subject,150),category=input.category;
 const body=typeof input.message==='string'&&input.message.trim()?claims.value(input.message,8000):input.has_attachments===true?'':claims.value(input.message,8000);
 if(!categories.has(category))throw fail('Catégorie de conversation invalide.');
 if(!claims.ulid(input.request_id))throw fail('Référence de demande requise.');
 return db.transaction(async tx=>{
  await q('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`conversation-create:${user.id}:${input.request_id}`],tx);
  const duplicate=await one('SELECT m.claim_id,m.id FROM financial_claim_messages m WHERE m.actor_id=$1 AND m.idempotency_key=$2',[user.id,input.request_id],tx);
  if(duplicate)return {reference:duplicate.claim_id,first_message:duplicate.id,duplicate:true};
  let event=null,op=null,operationId=null,operationReference=null;
  if(input.campaign_reference){const campaign=await one('SELECT id FROM events WHERE slug=$1 AND (organizer_id=$2 OR EXISTS(SELECT 1 FROM candidates c JOIN payments p ON p.candidate_id=c.id WHERE c.event_id=events.id AND p.wallet_user_id=$2))',[input.campaign_reference,user.id],tx);if(!campaign)throw fail('Campagne introuvable.',404);event=campaign.id;}
  if(input.operation_reference){if(typeof input.operation_reference!=='string'||input.operation_reference.length>160)throw fail('Opération introuvable.',404);const matches=await operationFor(user,input.operation_reference,tx);
   if(matches.length===1){op=matches[0];operationId=op.id;operationReference=input.operation_reference;}
   else if(matches.length===0){op=await cardPaymentFor(user,input.operation_reference,tx);if(!op)throw fail('Aucune opération unique accessible avec cette référence.',404);operationReference=op.reference;}
   else throw fail('Aucune opération unique accessible avec cette référence.',404);
   if(event&&event!==op.event_id)throw fail('Opération introuvable.',404);event=op.event_id||null;}
  const id=makeId();const claim=await one(`INSERT INTO financial_claims(id,organizer_id,event_id,operation_id,reference,subject,category,priority,last_activity_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,2,clock_timestamp()) RETURNING id,organizer_id`,[id,user.id,event,operationId,operationReference||(input.reference?claims.value(input.reference,150):null),subject,category],tx);
  const first=await append(claim,user,'user',body,input.request_id,tx);
  return {reference:id,first_message:first.id};
 });
}
// Fil ouvert ou poursuivi par VoteNow pour prévenir une personne d'une décision ; elle peut y répondre.
async function openOrReuse(user,{event=null,claim=null,category,subject},tx){
 const existing=claim&&await one("SELECT id,organizer_id FROM financial_claims WHERE id=$1 AND organizer_id=$2 AND status<>'closed' FOR UPDATE",[claim,user],tx);
 return existing||one(`INSERT INTO financial_claims(id,organizer_id,event_id,subject,category,priority,last_activity_at)
  VALUES($1,$2,$3,$4,$5,2,clock_timestamp()) RETURNING id,organizer_id`,[makeId(),user,event,String(subject||'VoteNow').slice(0,150),category],tx);
}
async function notice(actor,{user,body,...thread},tx){
 const claim=await openOrReuse(user,thread,tx);
 await append(claim,actor,'admin',body,null,tx,{status:'documents'});
 return claim.id;
}
async function request(user,{body,...thread},tx){
 const claim=await openOrReuse(user.id,thread,tx);
 await append(claim,user,'user',body,null,tx,{status:'open'});
 return claim.id;
}
function filtersFor(input,admin){
 const status=input.status||null,filter=input.filter||'all';if(status&&!statuses.has(status))throw fail('Statut invalide.');
 if(!['all','unread','waiting_reply','working','closed'].includes(filter))throw fail('Filtre invalide.');
 const category=input.category||null;if(category&&!categories.has(category))throw fail('Catégorie invalide.');
 const vals=[],where=[];if(!admin){vals.push(input.user_id);where.push(`c.organizer_id=$${vals.length}`)}
 if(status){vals.push(status);where.push(`c.status=$${vals.length}`)}
 if(category){vals.push(category);where.push(`c.category=$${vals.length}`)}
 if(input.q){vals.push('%'+String(input.q).slice(0,120)+'%');where.push(`(c.subject ILIKE $${vals.length} OR c.id ILIKE $${vals.length} OR u.full_name ILIKE $${vals.length} OR u.email ILIKE $${vals.length})`)}
 return {vals,where,filter};
}
async function list(user,input,admin){
 await requireReady();const {vals,where,filter}=filtersFor({...input,user_id:user.id},admin),current=Math.max(1,Math.min(10000,Number.parseInt(input.page,10)||1)),limit=Math.max(1,Math.min(50,Number.parseInt(input.limit,10)||20));
 const reader=admin?user.id:user.id;vals.push(reader);const readerIdx=vals.length;vals.push(admin?'admin':'user');const roleIdx=vals.length;vals.push(limit+1);const limitIdx=vals.length;vals.push((current-1)*limit);const offsetIdx=vals.length;
 // Le rôle est référencé ici pour que le comptage, qui partage ces paramètres, les utilise tous.
 const base=`FROM financial_claims c JOIN users u ON u.id=c.organizer_id LEFT JOIN users assignment ON assignment.id=c.assigned_admin
 LEFT JOIN financial_claim_reads r ON r.claim_id=c.id AND r.reader_id=$${readerIdx} AND $${roleIdx}::text IS NOT NULL
 LEFT JOIN LATERAL(SELECT id,body,author_role,created_at FROM financial_claim_messages WHERE claim_id=c.id AND author_role<>'system' ORDER BY id DESC LIMIT 1) lm ON true
 LEFT JOIN LATERAL(SELECT author_role FROM financial_claim_messages WHERE claim_id=c.id AND author_role<>'system' ORDER BY id DESC LIMIT 1) actionm ON true`;
 const unread=`(SELECT count(*)::int FROM financial_claim_messages m WHERE m.claim_id=c.id AND m.id>coalesce(r.last_message_id,'') AND m.author_role<>$${roleIdx} AND (m.author_role<>'system' OR m.actor_id IS DISTINCT FROM $${readerIdx}))`;
 if(filter==='unread')where.push(`${unread}>0`);
 if(filter==='waiting_reply')where.push(`actionm.author_role='${admin?'user':'admin'}' AND c.status NOT IN ('closed','resolved')`);
 if(filter==='working')where.push(`c.status IN ('working','documents','provider')`);
 if(filter==='closed')where.push(`c.status IN ('closed','resolved')`);
 const rows=await q(`SELECT c.id AS reference,c.subject,c.category,c.status,CASE WHEN $${roleIdx}='admin' THEN c.priority END AS priority,CASE WHEN $${roleIdx}='admin' THEN assignment.full_name END AS assigned_admin,c.last_activity_at,
  CASE WHEN $${roleIdx}='admin' THEN u.full_name ELSE 'VoteNow' END AS interlocutor,
  CASE WHEN coalesce(lm.body,'')='' AND EXISTS(SELECT 1 FROM financial_claim_message_files mf JOIN financial_claim_files f ON f.id=mf.file_id WHERE mf.message_id=lm.id AND f.mime LIKE 'audio/%') THEN 'Message vocal'
   WHEN coalesce(lm.body,'')='' AND EXISTS(SELECT 1 FROM financial_claim_message_files mf WHERE mf.message_id=lm.id) THEN 'Pièce jointe' ELSE lm.body END AS last_message,
  lm.author_role AS last_message_role,lm.created_at AS last_message_at,${unread} AS unread_count,
  (actionm.author_role='${admin?'user':'admin'}') AS waiting_reply ${base} ${where.length?'WHERE '+where.join(' AND '):''}
  ORDER BY c.last_activity_at DESC,c.id DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,vals);
 const count=await one(`SELECT count(*)::int AS total ${base} ${where.length?'WHERE '+where.join(' AND '):''}`,vals.slice(0,offsetIdx-2));
 return {items:rows.slice(0,limit),has_more:rows.length>limit,page:current,unread_total:rows.reduce((n,x)=>n+Number(x.unread_count||0),0),total:count.total};
}
async function counters(user,admin){
 await requireReady();const role=admin?'admin':'user';
 const row=await one(`SELECT count(*) FILTER(WHERE unread>0)::int AS unread_conversations,
  count(*) FILTER(WHERE needs_admin)::int AS needs_admin FROM (
   SELECT c.id,(SELECT count(*) FROM financial_claim_messages m WHERE m.claim_id=c.id AND m.id>coalesce(r.last_message_id,'') AND m.author_role<>$2 AND (m.author_role<>'system' OR m.actor_id IS DISTINCT FROM $1)) AS unread,
    (c.status NOT IN ('closed','resolved') AND EXISTS(SELECT 1 FROM financial_claim_messages m WHERE m.claim_id=c.id AND m.author_role='user' AND m.id=(SELECT x.id FROM financial_claim_messages x WHERE x.claim_id=c.id AND x.author_role<>'system' ORDER BY x.id DESC LIMIT 1))) AS needs_admin
   FROM financial_claims c LEFT JOIN financial_claim_reads r ON r.claim_id=c.id AND r.reader_id=$1 WHERE ($2='admin' OR c.organizer_id=$1)
  ) x`,[user.id,role]);return admin?row:{unread_conversations:row.unread_conversations,needs_admin:0};
}
async function messages(user,key,input,admin){
 await requireReady();await scoped(user,key,admin);
 const limit=Math.max(1,Math.min(100,Number.parseInt(input.limit,10)||50));let condition='',params=[key,admin];
 if(input.after){if(!claims.ulid(input.after))throw fail('Curseur invalide.');condition=' AND m.id>$3';params.push(input.after);}
 else if(input.before){if(!claims.ulid(input.before))throw fail('Curseur invalide.');condition=' AND m.id<$3';params.push(input.before);}
 params.push(limit+1);
 let rows=await q(`SELECT m.id,m.author_role,m.body,m.status,m.system_event,m.created_at,
  CASE WHEN m.author_role='system' THEN 'VoteNow' WHEN m.author_role='admin' THEN 'Équipe VoteNow' WHEN $2 THEN u.full_name ELSE 'Vous' END AS author,
  (SELECT coalesce(json_agg(json_build_object('reference',f.id,'name',f.name,'mime',f.mime) ORDER BY f.id),'[]'::json) FROM financial_claim_message_files x JOIN financial_claim_files f ON f.id=x.file_id WHERE x.message_id=m.id AND ($2::boolean OR NOT f.internal)) AS attachments
  FROM financial_claim_messages m LEFT JOIN users u ON u.id=m.actor_id WHERE m.claim_id=$1${condition} ORDER BY m.id ${input.after?'ASC':'DESC'} LIMIT $${params.length}`,params);
 const has_more=rows.length>limit;rows=rows.slice(0,limit);if(!input.after)rows.reverse();
 return {items:rows,has_more,next_before:has_more?rows[0]?.id:null,next_after:rows.at(-1)?.id||null};
}
async function markRead(user,key,admin){await requireReady();return db.transaction(async tx=>{await scoped(user,key,admin,tx,true);const [last]=await q('SELECT id FROM financial_claim_messages WHERE claim_id=$1 ORDER BY id DESC LIMIT 1',[key],tx);if(!last)return {read_at:null};const row=await one(`INSERT INTO financial_claim_reads(claim_id,reader_id,last_message_id,read_at) VALUES($1,$2,$3,clock_timestamp())
  ON CONFLICT(claim_id,reader_id) DO UPDATE SET last_message_id=greatest(financial_claim_reads.last_message_id,excluded.last_message_id),read_at=excluded.read_at RETURNING read_at`,[key,user.id,last.id],tx);return row;});}
async function markAllRead(user){
 await requireReady();
 await q(`INSERT INTO financial_claim_reads(claim_id,reader_id,last_message_id,read_at)
  SELECT claim_id,$1,max(id),clock_timestamp() FROM financial_claim_messages GROUP BY claim_id
  ON CONFLICT(claim_id,reader_id) DO UPDATE SET last_message_id=greatest(financial_claim_reads.last_message_id,excluded.last_message_id),read_at=excluded.read_at`,[user.id]);
}
async function reply(user,key,input,admin){
 await requireReady();const body=typeof input.body==='string'&&input.body.trim()?claims.value(input.body,8000):'';if(!claims.ulid(input.request_id))throw fail('Référence de message requise.');
 const files=Array.isArray(input.files)?input.files:[];if(files.length>3||files.some(x=>!claims.ulid(x)))throw fail('Trois pièces jointes maximum par message.');if(!body&&!files.length)throw fail('Écrivez un message ou ajoutez une pièce jointe.');
 return db.transaction(async tx=>{const claim=await scoped(user,key,admin,tx,true);const duplicate=await one('SELECT id FROM financial_claim_messages WHERE claim_id=$1 AND actor_id=$2 AND idempotency_key=$3',[key,user.id,input.request_id],tx);if(duplicate)return {id:duplicate.id,duplicate:true};
  if(claim.status==='closed')throw fail('Cette conversation est clôturée.',409);
  if(files.length){const owned=await one('SELECT count(*)::int AS n FROM financial_claim_files WHERE claim_id=$1 AND actor_id=$2 AND id=ANY($3::varchar[]) AND NOT internal',[key,user.id,files]);if(owned.n!==files.length)throw fail('Une pièce jointe est inaccessible.',404);}
  const status=!admin&&['documents','resolved'].includes(claim.status)?'working':null;
  const row=await append(claim,user,admin?'admin':'user',body,input.request_id,tx,{status,files});return {id:row.id};
 });
}
async function adminUpdate(user,key,input){
 await requireReady();const actions=['take','priority','status','link_operation'];if(!actions.includes(input.action))throw fail('Action invalide.');
 const reason=claims.value(input.reason,500,10);
 return db.transaction(async tx=>{const c=await scoped(user,key,true,tx,true);const previousAdmin=c.assigned_admin?await one('SELECT full_name FROM users WHERE id=$1',[c.assigned_admin],tx):null;
  const previous={status:c.status,priority:c.priority,assigned_admin:previousAdmin?.full_name||null,linked_operation:!!c.operation_id};
  let status=c.status,priority=c.priority,assignedId=c.assigned_admin,eventId=c.event_id,operationId=c.operation_id,operationReference=c.reference,linkedSummary=null,body;
  if(input.action==='take'){assignedId=user.id;body='Demande prise en charge par un administrateur / Conversation assigned to an administrator.';}
  else if(input.action==='priority'){if(!Number.isInteger(input.priority)||input.priority<1||input.priority>3)throw fail('Priorité invalide.');priority=input.priority;}
  else if(input.action==='link_operation'){
   if(c.operation_id||typeof input.operation_reference!=='string'||input.operation_reference.length>160)throw fail('Association d’opération indisponible.',409);
   if(c.reference&&await one(`SELECT p.provider_ref FROM payments p JOIN candidates ca ON ca.id=p.candidate_id JOIN events e ON e.id=ca.event_id
    WHERE p.provider_ref=$1 AND p.method='votenow_card' AND (p.wallet_user_id=$2 OR e.organizer_id=$2)`,[c.reference,c.organizer_id],tx))throw fail('Une opération est déjà associée.',409);
   const rows=await q(`SELECT o.id,o.kind,o.status,o.expected_amount,coalesce(e.id,w.event_id) AS event_id, e.slug AS campaign_reference FROM kpay_operations o
    LEFT JOIN payments p ON o.kind='DEPOSIT' AND p.id=o.domain_id LEFT JOIN events e ON e.id=p.event_id
    LEFT JOIN withdrawals w ON o.kind='PAYOUT' AND w.id=o.domain_id LEFT JOIN wallet_topups t ON o.kind='WALLET_TOPUP' AND t.id=o.domain_id LEFT JOIN wallet_accounts a ON a.id=t.wallet_id
    WHERE $1 IN (o.domain_id::text,o.external_id,o.provider_id,o.provider_reference,p.provider_ref,w.transaction_ref)
      AND $2 IN (e.organizer_id,w.organizer_id,a.user_id,p.wallet_user_id) AND ($3::uuid IS NULL OR $3=coalesce(e.id,w.event_id)) LIMIT 2`,[input.operation_reference,c.organizer_id,c.event_id],tx);
   if(rows.length===1){operationId=rows[0].id;eventId=rows[0].event_id||c.event_id;operationReference=input.operation_reference;linkedSummary={kind:rows[0].kind,status:rows[0].status,amount_fcfa:rows[0].expected_amount,campaign_reference:rows[0].campaign_reference};}
   else if(!rows.length){const payment=await one(`SELECT p.provider_ref,p.status,p.amount_fcfa,e.id AS event_id,e.slug AS campaign_reference FROM payments p JOIN candidates ca ON ca.id=p.candidate_id JOIN events e ON e.id=ca.event_id
     WHERE p.provider_ref=$1 AND p.method='votenow_card' AND (p.wallet_user_id=$2 OR e.organizer_id=$2) AND ($3::uuid IS NULL OR e.id=$3)`,[input.operation_reference,c.organizer_id,c.event_id],tx);
    if(!payment)throw fail('Aucune opération accessible trouvée.',404);operationId=null;operationReference=payment.provider_ref;eventId=payment.event_id;linkedSummary={kind:'CARD_VOTE',status:payment.status,amount_fcfa:payment.amount_fcfa,campaign_reference:payment.campaign_reference};}
   else throw fail('Aucune opération unique trouvée.',404);
   body='Une opération financière a été associée à cette conversation.';
  } else {if(!statuses.has(input.status))throw fail('Statut invalide.');if(input.status==='closed'&&await one("SELECT id FROM financial_claim_refunds WHERE claim_id=$1 AND status IN ('reserved','uncertain','pending')",[key],tx))throw fail('Rapprochez le remboursement avant de clôturer.',409);status=input.status;body=`État de la conversation modifié : ${input.status}.`;}
  await q(`UPDATE financial_claims SET status=$2,priority=$3,assigned_admin=$4,event_id=$5,operation_id=$6,reference=$7,
   closed_at=CASE WHEN $2='closed' THEN clock_timestamp() WHEN $2 IS DISTINCT FROM status THEN NULL ELSE closed_at END,
   updated_at=clock_timestamp(),last_activity_at=clock_timestamp() WHERE id=$1`,[key,status,priority,assignedId,eventId,operationId,operationReference],tx);
  const nextAdmin=assignedId?await one('SELECT full_name FROM users WHERE id=$1',[assignedId],tx):null;
  const next={status,priority,assigned_admin:nextAdmin?.full_name||null,linked_operation:!!operationId,...(linkedSummary?{operation:linkedSummary}:{})};
  await q('INSERT INTO conversation_admin_audit(conversation_id,actor_id,action,reason,previous,next) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',[key,user.id,input.action,reason,JSON.stringify(previous),JSON.stringify(next)],tx);
  // La priorité est une information interne : elle figure dans l'audit, jamais dans le fil de l'utilisateur.
  const event=input.action==='priority'?null:await append(c,user,'system',body,null,tx,{status:input.action==='status'?status:null,event:input.action});return {reference:key,event_reference:event?.id||null,status,priority,assigned_admin:nextAdmin?.full_name||null};
 });
}
async function detail(user,key,admin){await requireReady();const c=await scoped(user,key,admin);const [campaign,operation,assignment]=await Promise.all([
 q('SELECT slug,title FROM events WHERE id=$1',[c.event_id]),c.operation_id?one('SELECT kind,status,expected_amount,coalesce(pricing_snapshot#>>\'{provider_selection,provider_code}\',\'\') AS provider FROM kpay_operations WHERE id=$1',[c.operation_id]):c.reference?one(`SELECT 'CARD_VOTE' AS kind,p.status,p.amount_fcfa AS expected_amount,NULL::text AS provider FROM payments p JOIN candidates ca ON ca.id=p.candidate_id JOIN events e ON e.id=ca.event_id WHERE p.provider_ref=$1 AND p.method='votenow_card' AND (p.wallet_user_id=$2 OR e.organizer_id=$2) AND ($3::uuid IS NULL OR e.id=$3)`,[c.reference,c.organizer_id,c.event_id]):null,
 c.assigned_admin?one('SELECT full_name FROM users WHERE id=$1',[c.assigned_admin]):null]);
 const [reads,audit,participant]=admin?await Promise.all([q(`SELECT u.full_name AS administrator,last_message_id,read_at FROM financial_claim_reads r JOIN users u ON u.id=r.reader_id WHERE claim_id=$1`,[key]),q(`SELECT a.action,a.reason,a.previous,a.next,a.created_at,u.full_name AS administrator FROM conversation_admin_audit a JOIN users u ON u.id=a.actor_id WHERE a.conversation_id=$1 ORDER BY a.id DESC LIMIT 50`,[key]),one('SELECT full_name,email FROM users WHERE id=$1',[c.organizer_id])]):[[],[],null];
 return {reference:key,subject:c.subject,category:c.category,status:c.status,priority:admin?c.priority:null,assigned_admin:admin?assignment?.full_name||null:null,participant,campaign:campaign[0]?{reference:campaign[0].slug,title:campaign[0].title}:null,operation:operation?{kind:operation.kind,status:operation.status,amount_fcfa:operation.expected_amount,provider:admin?operation.provider:undefined}:null,reads,audit};}
module.exports={create,list,counters,messages,markRead,markAllRead,reply,adminUpdate,detail,ready,notice,request};
