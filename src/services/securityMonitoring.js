const crypto=require('node:crypto');
const db=require('../config/database');
const env=require('../config/env');
const {monotonicFactory}=require('ulid');
const makeId=monotonicFactory();
let readyAt=0,readyValue=false;
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await read(...args))[0];
async function ready(){if(Date.now()-readyAt<30000)return readyValue;readyValue=!!(await one("SELECT to_regclass('security_monitoring_policy') IS NOT NULL AS yes"))?.yes;readyAt=Date.now();return readyValue;}
const hash=value=>crypto.createHash('sha256').update(String(value)).digest('hex');
const thresholdFor=(p,type)=>({pin_failure:p.pin_failures,payment_failure:p.payment_failures,withdrawal_attempt:p.withdrawal_attempts,unauthorized_access:p.unauthorized_attempts})[type];
async function evaluate(type,userId,subjectHash){
 const p=await one('SELECT * FROM security_monitoring_policy WHERE singleton');if(!p?.enabled)return;
 const threshold=thresholdFor(p,type);const group=await one(`SELECT user_id,subject_hash,count(*)::int AS n,min(created_at) AS first_seen,max(created_at) AS last_seen,
  (array_agg(operation_id ORDER BY created_at DESC) FILTER(WHERE operation_id IS NOT NULL))[1] AS operation_id
  FROM security_events WHERE event_type=$1 AND created_at>now()-make_interval(mins=>$2)
  AND (($3::uuid IS NOT NULL AND user_id=$3) OR ($3::uuid IS NULL AND subject_hash=$4))
  GROUP BY user_id,subject_hash HAVING count(*) >= $5`,[type,p.window_minutes,userId,subjectHash,threshold]);if(!group)return;
 const slot=Math.floor(new Date(group.first_seen).getTime()/(p.window_minutes*60000));
 const fingerprint=hash([type,group.user_id||group.subject_hash,slot]);
 const severity=group.n>=threshold*3?'high':group.n>=threshold*2?'medium':'low';
 await read(`INSERT INTO security_alerts(public_id,fingerprint,event_type,severity,user_id,operation_id,subject_hash,occurrence_count,window_started_at,last_seen_at,evidence)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,jsonb_build_object('window_minutes',$11,'threshold',$12))
  ON CONFLICT(fingerprint) DO UPDATE SET occurrence_count=greatest(security_alerts.occurrence_count,excluded.occurrence_count),
  last_seen_at=greatest(security_alerts.last_seen_at,excluded.last_seen_at),severity=excluded.severity`,
 [makeId(),fingerprint,type,severity,group.user_id,group.operation_id,group.subject_hash,group.n,group.first_seen,group.last_seen,p.window_minutes,threshold]);
}
async function record(type,{userId=null,operationId=null,ip=null,route=null,metadata={}}={}){
 if(!['pin_failure','payment_failure','withdrawal_attempt','unauthorized_access'].includes(type)||!await ready())return;
 if(!(await one('SELECT enabled FROM security_monitoring_policy WHERE singleton'))?.enabled)return;
 const safe={}; if(typeof metadata.code==='string')safe.code=metadata.code.slice(0,48); if(Number.isSafeInteger(metadata.http_status))safe.http_status=metadata.http_status;
 const subject=ip?crypto.createHmac('sha256',env.jwt.secret).update(String(ip)).digest('hex'):null;
 try{await read('INSERT INTO security_events(event_type,user_id,subject_hash,operation_id,route_group,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[type,userId,subject,operationId,route?String(route).split('/').filter(Boolean).slice(0,2).join('/'):'',JSON.stringify(safe)]);await evaluate(type,userId,subject);}catch{}
}
async function scan(){
 if(!await ready())throw Object.assign(new Error('SECURITY_SCHEMA_UNAVAILABLE'),{status:503});
 const p=await one('SELECT * FROM security_monitoring_policy WHERE singleton');
 if(!p.enabled)return;
 const candidates=await read(`SELECT DISTINCT event_type,user_id,subject_hash FROM security_events WHERE created_at>now()-make_interval(mins=>$1)
  AND (user_id IS NOT NULL OR subject_hash IS NOT NULL)`,[p.window_minutes]);
 for(const row of candidates)await evaluate(row.event_type,row.user_id,row.subject_hash);
}
async function list(filters={}){
 await scan(); const values=[],where=[];
 for(const [key,column] of [['status','a.status'],['severity','a.severity'],['event_type','a.event_type']])if(filters[key]){values.push(filters[key]);where.push(`${column}=$${values.length}`)}
 if(filters.q){values.push(`%${filters.q.slice(0,100)}%`);where.push(`(u.full_name ILIKE $${values.length} OR u.email ILIKE $${values.length} OR a.public_id ILIKE $${values.length})`)}
 const clause=where.length?`WHERE ${where.join(' AND ')}`:'';
 const [alerts,counts]=await Promise.all([
  read(`SELECT a.public_id,a.event_type,a.severity,a.status,a.occurrence_count,a.window_started_at,a.last_seen_at,a.evidence,
   a.operation_id,a.created_at,u.id AS user_id,u.full_name,u.email,a.decision_reason,a.decided_at,
   coalesce(r.suspended AND r.reason LIKE '[security-alert:'||a.public_id||']%',false) AS managed_suspension
   FROM security_alerts a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN user_restrictions r ON r.user_id=a.user_id ${clause} ORDER BY (a.status='pending') DESC,
   CASE a.severity WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,a.last_seen_at DESC LIMIT 100`,values),
  one("SELECT count(*) FILTER(WHERE status='pending')::int AS pending,count(*) FILTER(WHERE severity='high' AND status='pending')::int AS high FROM security_alerts")
 ]);return {alerts,counts,policy:await one('SELECT enabled,window_minutes,pin_failures,payment_failures,withdrawal_attempts,unauthorized_attempts,version,updated_at FROM security_monitoring_policy WHERE singleton')};
}
async function events(publicId){const [signals,decisions]=await Promise.all([read(`SELECT e.event_type,e.route_group,e.metadata,e.created_at FROM security_events e
 JOIN security_alerts a ON a.user_id=e.user_id OR (a.user_id IS NULL AND a.subject_hash=e.subject_hash)
 WHERE a.public_id=$1 AND e.event_type=a.event_type AND e.created_at BETWEEN a.window_started_at AND a.last_seen_at
 ORDER BY e.created_at DESC LIMIT 100`,[publicId]),read(`SELECT h.action,h.reason,h.created_at,u.full_name AS administrator FROM security_alert_events h
 JOIN security_alerts a ON a.id=h.alert_id JOIN users u ON u.id=h.actor_id WHERE a.public_id=$1 ORDER BY h.created_at DESC`,[publicId])]);return {signals,decisions};}
async function configure(actor,input){
 const ints=['window_minutes','pin_failures','payment_failures','withdrawal_attempts','unauthorized_attempts'];
 if(typeof input.enabled!=='boolean'||ints.some(k=>!Number.isSafeInteger(input[k]))||input.window_minutes<1||input.window_minutes>1440||input.pin_failures<2||input.pin_failures>100||input.payment_failures<2||input.payment_failures>100||input.withdrawal_attempts<2||input.withdrawal_attempts>100||input.unauthorized_attempts<2||input.unauthorized_attempts>200)throw Object.assign(new Error('Configuration de sécurité invalide'),{status:400});
 return db.transaction(async tx=>{
  const before=await one('SELECT enabled,window_minutes,pin_failures,payment_failures,withdrawal_attempts,unauthorized_attempts,version FROM security_monitoring_policy WHERE singleton FOR UPDATE',[],tx);
  const next=await one(`UPDATE security_monitoring_policy SET enabled=$1,window_minutes=$2,pin_failures=$3,payment_failures=$4,withdrawal_attempts=$5,unauthorized_attempts=$6,updated_by=$7,updated_at=now(),version=version+1 WHERE singleton RETURNING enabled,window_minutes,pin_failures,payment_failures,withdrawal_attempts,unauthorized_attempts,version,updated_at`,[input.enabled,input.window_minutes,input.pin_failures,input.payment_failures,input.withdrawal_attempts,input.unauthorized_attempts,actor.id],tx);
  await read('INSERT INTO security_policy_events(actor_id,previous,next) VALUES($1,$2::jsonb,$3::jsonb)',[actor.id,JSON.stringify(before),JSON.stringify(next)],tx);return next;
 });
}
async function policyHistory(){return read(`SELECT h.previous,h.next,h.created_at,u.full_name AS administrator FROM security_policy_events h
 JOIN users u ON u.id=h.actor_id ORDER BY h.created_at DESC LIMIT 100`);}
async function decide(actor,id,input){
 if(!['dismiss','confirm','suspend','reactivate'].includes(input.action)||typeof input.reason!=='string'||input.reason.trim().length<10||input.reason.trim().length>500)throw Object.assign(new Error('Action et motif requis (10 à 500 caractères).'),{status:400});
 return db.transaction(async tx=>{
  const a=await one('SELECT id,public_id,user_id,status FROM security_alerts WHERE public_id=$1 FOR UPDATE',[id],tx);if(!a)throw Object.assign(new Error('Alerte introuvable'),{status:404});
  if(input.action==='suspend'||input.action==='reactivate'){
   if(!a.user_id)throw Object.assign(new Error('Cette alerte ne concerne aucun compte identifié.'),{status:409});
   const restriction=await one('SELECT suspended,reason FROM user_restrictions WHERE user_id=$1 FOR UPDATE',[a.user_id],tx);
   const marker=`[security-alert:${a.public_id}]`;
   if(input.action==='suspend'&&restriction?.suspended)throw Object.assign(new Error('Ce compte est déjà suspendu. Consultez son dossier avant toute modification.'),{status:409});
   if(input.action==='reactivate'&&(!restriction?.suspended||!restriction.reason?.startsWith(marker)))throw Object.assign(new Error('La suspension ne provient pas de cette alerte; réactivation refusée.'),{status:409});
   await read(`INSERT INTO user_restrictions(user_id,suspended,reason,updated_by) VALUES($1,$2,$3,$4)
    ON CONFLICT(user_id) DO UPDATE SET suspended=excluded.suspended,level='suspended',reason_code=NULL,message=NULL,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=now()`,[a.user_id,input.action==='suspend',`${marker} ${input.reason.trim()}`.slice(0,500),actor.id],tx);
  }
  const status=input.action==='dismiss'?'dismissed':input.action==='confirm'?'confirmed':a.status;
  await read('UPDATE security_alerts SET status=$2,decision_reason=$3,decided_by=$4,decided_at=now() WHERE id=$1',[a.id,status,input.reason.trim(),actor.id],tx);
  await read('INSERT INTO security_alert_events(alert_id,actor_id,action,reason) VALUES($1,$2,$3,$4)',[a.id,actor.id,input.action,input.reason.trim()],tx);
  return {ok:true,status};
 });
}
module.exports={record,list,events,configure,policyHistory,decide,ready};
