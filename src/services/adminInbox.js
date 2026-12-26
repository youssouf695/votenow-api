// Icônes de l'en-tête administrateur : inscriptions, campagnes, messages et alertes, avec ce que chacun a déjà vu.
const db=require('../config/database');
const {read}=require('./votenowEarnings');
const conversations=require('./conversations');
const health=require('./systemHealth');
const LIMIT=8,COMPLAINTS=new Set(['payment','vote','withdrawal','wallet_card']);
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const SOURCES={
 users:{from:"users s WHERE s.role='organizer'",columns:'s.full_name AS title,s.is_verified AS done'},
 campaigns:{from:'events s WHERE s.archived_at IS NULL',columns:"s.title,(SELECT full_name FROM users WHERE id=s.organizer_id) AS person,s.status<>'draft' AS done"},
};
// Sans repère, un administrateur ne voit comme nouveau que ce qui suit la création de son compte.
const seen=topic=>`(s.created_at<=coalesce((SELECT seen_at FROM admin_inbox_seen WHERE admin_id=$1 AND topic='${topic}' AND item_key='*'),
  (SELECT created_at FROM users WHERE id=$1)) OR EXISTS(SELECT 1 FROM admin_inbox_seen WHERE admin_id=$1 AND topic='${topic}' AND item_key=s.id::text))`;
async function recent(user,topic){
 const {from,columns}=SOURCES[topic];
 const [items,[count]]=await Promise.all([
  read(`SELECT s.id::text AS key,s.created_at AS at,${columns},NOT ${seen(topic)} AS unread FROM ${from} ORDER BY s.created_at DESC LIMIT ${LIMIT}`,[user.id]),
  read(`SELECT count(*)::int AS n FROM ${from} AND NOT ${seen(topic)}`,[user.id])]);
 return {unread:count.n,items};
}
async function messages(user){
 const [counters,list]=await Promise.all([conversations.counters(user,true),conversations.list(user,{limit:LIMIT},true)]);
 return {unread:counters.unread_conversations,items:list.items.map(row=>({key:row.reference,title:row.subject,person:row.interlocutor,at:row.last_activity_at,
  unread:Number(row.unread_count)>0,complaint:COMPLAINTS.has(row.category)}))};
}
// Une alerte redevient nouvelle dès que sa situation change : son repère suit le dernier événement.
async function currentAlerts(){
 const [state,[pending]]=await Promise.all([health.status(),
  read("SELECT count(*)::int AS count,coalesce(sum(amount_fcfa),0)::bigint AS amount,extract(epoch FROM max(created_at))::bigint AS mark FROM withdrawals WHERE status='pending' AND processing_mode IS DISTINCT FROM 'automatic'")]);
 const list=state.checks.filter(row=>row.tone!=='success').map(row=>({...row,key:[row.code,row.provider,row.tone,row.count,row.mark].filter(Boolean).join(':')}));
 if(pending.count)list.push({code:'pending_withdrawals',tone:'warning',count:pending.count,amount:Number(pending.amount),key:`pending_withdrawals:${pending.count}:${pending.mark}`});
 return {level:state.level,to_check:state.to_check,list};
}
async function alerts(user){
 const {list}=await currentAlerts();
 // Une situation réglée est oubliée : si elle revient, elle est de nouveau annoncée.
 await read("DELETE FROM admin_inbox_seen WHERE admin_id=$1 AND topic='alerts' AND item_key<>ALL($2::text[])",[user.id,list.map(row=>row.key)]);
 const known=new Set((await read("SELECT item_key FROM admin_inbox_seen WHERE admin_id=$1 AND topic='alerts'",[user.id])).map(row=>row.item_key));
 const items=list.map(row=>({...row,unread:!known.has(row.key)}));
 return {unread:items.filter(row=>row.unread).length,items};
}
async function summary(user){
 const [users,campaigns,mail,warnings]=await Promise.all([recent(user,'users'),recent(user,'campaigns'),messages(user),alerts(user)]);
 return {users,campaigns,messages:mail,alerts:warnings};
}
const mark=(user,topic,key,transaction)=>read(`INSERT INTO admin_inbox_seen(admin_id,topic,item_key) VALUES($1,$2,$3)
 ON CONFLICT(admin_id,topic,item_key) DO UPDATE SET seen_at=now()`,[user.id,topic,key],transaction);
async function markRead(user,{topic,key}={}){
 if(topic==='messages'&&key===undefined)await conversations.markAllRead(user);
 else if(!['users','campaigns','alerts'].includes(topic))throw fail('Catégorie invalide.');
 else if(key!==undefined){
  if(typeof key!=='string'||!/^[A-Za-z0-9:_-]{1,100}$/.test(key))throw fail('Élément invalide.');
  await mark(user,topic,key);
 }else{
  const keys=topic==='alerts'?(await currentAlerts()).list.map(row=>row.key):['*'];
  await db.transaction(async transaction=>{
   await read('DELETE FROM admin_inbox_seen WHERE admin_id=$1 AND topic=$2',[user.id,topic],transaction);
   for(const item of keys)await mark(user,topic,item,transaction);
  });
 }
 return {ok:true};
}
module.exports={summary,markRead};
