const crypto=require('node:crypto');
const db=require('../config/database');
const env=require('../config/env');
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await read(...args))[0];
const fail=(message,status=400,code='WITHDRAWAL_OTP_INVALID')=>Object.assign(new Error(message),{status,code});
const secret=()=>{const value=(process.env.WITHDRAWAL_OTP_SECRET||env.jwt.secret||'').trim();if(value.length<32)throw fail('La confirmation par email est temporairement indisponible.',503,'WITHDRAWAL_OTP_UNAVAILABLE');return value;};
const hmac=(...parts)=>crypto.createHmac('sha256',secret()).update(JSON.stringify(['withdrawal-authorization-v1',...parts])).digest('hex');
const constant=(left,right)=>typeof left==='string'&&/^[a-f0-9]{64}$/.test(left)&&crypto.timingSafeEqual(Buffer.from(left,'hex'),Buffer.from(right,'hex'));
const code=()=>crypto.randomInt(100000,1000000).toString();
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
 ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const stable=value=>JSON.stringify(canonical(value));

async function issue(binding,{transaction=null}={}){
 const id=crypto.randomUUID(),pin=code();
 const bound={...binding};
 const digest=hmac('code',id,pin,stable(bound));
 const persist=async tx=>{
  await read("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[bound.actor_id],tx);
  await read('UPDATE withdrawal_authorizations SET used_at=clock_timestamp() WHERE actor_id=$1 AND used_at IS NULL',[bound.actor_id],tx);
  await read(`INSERT INTO withdrawal_authorizations(id,actor_id,actor_kind,organizer_id,request_digest,binding,otp_digest,expires_at)
   VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,clock_timestamp()+interval '10 minutes')`,
   [id,bound.actor_id,bound.actor_kind,bound.organizer_id,hmac('request',stable(bound)),JSON.stringify(bound),digest],tx);
 };
 if(transaction)await persist(transaction);else await db.transaction(persist);
 return {id,code:pin,binding:bound};
}
// L'essai est compté et enregistré avant toute vérification, hors de la transaction du retrait : un échec
// l'annulerait sinon avec elle. À appeler avant d'ouvrir cette transaction ; sans essai compté, le code est refusé.
async function attempt(id,actorId){
 return Boolean(await one(`UPDATE withdrawal_authorizations SET attempts=attempts+1
  WHERE id=$1 AND actor_id=$2 AND used_at IS NULL AND attempts<5 AND expires_at>clock_timestamp() RETURNING id`,[id,actorId]));
}
async function consume(id,pin,binding,transaction,counted){
 const row=await one(`SELECT * FROM withdrawal_authorizations WHERE id=$1 FOR UPDATE`,[id],transaction);
 const expected=hmac('code',id,pin,stable(binding));
 const valid=counted===true&&row&&row.used_at==null&&new Date(row.expires_at).getTime()>Date.now()&&
   row.actor_id===binding.actor_id&&row.actor_kind===binding.actor_kind&&row.organizer_id===binding.organizer_id&&
   constant(row.request_digest,hmac('request',stable(binding)))&&constant(row.otp_digest,expected);
 if(!valid){
  const exhausted=row?.actor_id===binding.actor_id&&row.attempts>=5;
  throw fail(exhausted?'Trop de codes incorrects. Demandez un nouveau code.':'Code invalide ou expiré.',exhausted?429:400);
 }
 await read('UPDATE withdrawal_authorizations SET used_at=clock_timestamp() WHERE id=$1 AND used_at IS NULL',[id],transaction);
 return row.binding;
}
async function sendChallenge(challenge,user,{language='fr',kind='withdrawalAuthorization'}={}){
 await require('../services/email').sendVerificationEmail(user.email,challenge.code,user.full_name,{kind,language,expiryMinutes:10});
}
async function discard(id){await read('UPDATE withdrawal_authorizations SET used_at=clock_timestamp() WHERE id=$1 AND used_at IS NULL',[id]);}
module.exports={issue,attempt,consume,sendChallenge,discard};
