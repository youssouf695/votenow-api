const crypto=require('node:crypto');
const bcrypt=require('bcryptjs');
const db=require('../config/database');
const {User,LoginVerification}=require('../models');
const env=require('../config/env');
const {generate}=require('./beneficiaryCode');
const {normalizeIdentifier}=require('../utils/loginIdentity');

const option=(name,fallback,min,max)=>{
 const value=Number(process.env['PASSWORD_RECOVERY_'+name]??fallback);
 if(!Number.isInteger(value)||value<min||value>max) throw Error('Invalid PASSWORD_RECOVERY_'+name);
 return value;
};
const policy={
 otpMinutes:option('OTP_MINUTES',15,1,30),proofMinutes:option('PROOF_MINUTES',10,1,30),
 otpAttempts:option('OTP_ATTEMPTS',5,1,20),resendSeconds:option('RESEND_SECONDS',60,1,3600),
 sendLimit:option('SEND_LIMIT',5,1,25),sendWindow:option('SEND_WINDOW_SECONDS',3600,60,86400),
 ipSendLimit:option('IP_SEND_LIMIT',30,1,120),ipVerifyLimit:option('IP_VERIFY_LIMIT',30,1,120),
 ipWindow:option('IP_WINDOW_SECONDS',900,60,86400),
 passwordMin:option('PASSWORD_MIN',8,8,64),bcryptCost:option('BCRYPT_COST',12,10,15)
};
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async (...args)=>(await read(...args))[0];
const fail=(code,status=400)=>Object.assign(new Error(code),{status,code});
const invalid=()=>fail('RECOVERY_INVALID');
const normalize=value=>{
 const identifier=normalizeIdentifier(value);
 return identifier?.type==='email'?identifier.value:null;
};
const validId=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
function digest(...fields){
 const key=(process.env.PASSWORD_RECOVERY_SECRET||env.jwt.secret).trim();
 if(key.length<32)throw fail('RECOVERY_UNAVAILABLE',503);
 return crypto.createHmac('sha256',key).update(JSON.stringify(['password-recovery',...fields])).digest('hex');
}
const matches=(stored,expected)=>typeof stored==='string'&&/^[a-f0-9]{64}$/.test(stored)&&
 crypto.timingSafeEqual(Buffer.from(stored,'hex'),Buffer.from(expected,'hex'));

function prepare(input){
 const email=normalize(input.email);
 if(!email)throw fail('RECOVERY_EMAIL_INVALID');
 const id=crypto.randomUUID(),code=generate(),key=digest('email',email),otp=digest('otp',id,code);
 return {email,id,code,key,otp,public:{request_id:id,expires_in:policy.otpMinutes*60,retry_after:policy.resendSeconds}};
}
async function issue({email,id,code,key,otp}){
 return db.transaction(async transaction=>{
  const users=await read('SELECT id,email,full_name,auth_version FROM users WHERE lower(email)=$1 ORDER BY id LIMIT 2 FOR UPDATE',[email],transaction);
  if(users.length!==1)return null;
  const [user]=users;
  await read('DELETE FROM password_recoveries WHERE user_id=$1',[user.id],transaction);
  await read(`INSERT INTO password_recoveries(id,user_id,auth_version,email_key,otp_digest,expires_at)
    VALUES($1,$2,$3,$4,$5,clock_timestamp()+make_interval(mins=>$6))`,[id,user.id,user.auth_version,key,otp,policy.otpMinutes],transaction);
  return {email:user.email,name:user.full_name,code};
 });
}
async function verify(input){
 if(!validId(input.request_id)||typeof input.code!=='string'||!/^\d{6}$/.test(input.code))throw invalid();
 const otp=digest('otp',input.request_id,input.code);
 const proof=crypto.randomBytes(32).toString('hex');
 const result=await db.transaction(async transaction=>{
  const row=await one(`SELECT otp_digest,attempts FROM password_recoveries WHERE id=$1 AND used_at IS NULL
    AND proof_digest IS NULL AND expires_at>clock_timestamp() FOR UPDATE`,[input.request_id],transaction);
  const matching=matches(row?.otp_digest||'0'.repeat(64),otp);
  if(!row||row.attempts>=policy.otpAttempts||!matching){
   await read(`UPDATE password_recoveries SET attempts=attempts+1 WHERE id=$1 AND used_at IS NULL
    AND proof_digest IS NULL AND expires_at>clock_timestamp() AND attempts<$2`,[input.request_id,policy.otpAttempts],transaction);
   return false;
  }
  const updated=await one(`UPDATE password_recoveries SET proof_digest=$2,proof_expires_at=clock_timestamp()+make_interval(mins=>$3)
    WHERE id=$1 AND expires_at>clock_timestamp() RETURNING id`,[input.request_id,digest('proof',input.request_id,proof),policy.proofMinutes],transaction);
  return Boolean(updated);
 });
 if(!result)throw invalid();
 return {proof,expires_in:policy.proofMinutes*60,min_length:policy.passwordMin,max_bytes:72};
}
async function reset(input){
 const {request_id:id,proof,password,confirm_password}=input;
 if(!validId(id)||typeof proof!=='string'||!/^[0-9a-f]{64}$/.test(proof))throw invalid();
 if(typeof password!=='string'||password.length<policy.passwordMin||Buffer.byteLength(password,'utf8')>72||password!==confirm_password)
  throw fail('RECOVERY_PASSWORD_INVALID');
 const proofHash=digest('proof',id,proof);
 // Filter before bcrypt, then recheck the proof under the user lock.
 const candidate=await one(`SELECT user_id FROM password_recoveries WHERE id=$1 AND proof_digest=$2
   AND used_at IS NULL AND proof_expires_at>clock_timestamp()`,[id,proofHash]);
 if(!candidate)throw invalid();
 const passwordHash=await bcrypt.hash(password,policy.bcryptCost);
 await db.transaction(async transaction=>{
  const user=await User.findByPk(candidate.user_id,{transaction,lock:transaction.LOCK.UPDATE});
  const row=await one(`SELECT auth_version,email_key,proof_digest FROM password_recoveries WHERE id=$1 AND user_id=$2
    AND used_at IS NULL AND proof_expires_at>clock_timestamp() FOR UPDATE`,[id,candidate.user_id],transaction);
  if(!user||!row||row.auth_version!==user.auth_version||!matches(row.email_key,digest('email',normalize(user.email)))||
     !matches(row.proof_digest,proofHash))throw invalid();
  await user.update({password_hash:passwordHash,auth_version:user.auth_version+1},{transaction,logging:false});
  await LoginVerification.update({used:true},{where:{email:user.email,used:false},transaction,logging:false});
  await read('UPDATE password_recoveries SET used_at=clock_timestamp() WHERE id=$1',[id],transaction);
 });
}
async function discard(id){
 await read('DELETE FROM password_recoveries WHERE id=$1 AND proof_digest IS NULL',[id]);
}
async function cleanup(){return read('DELETE FROM password_recoveries WHERE greatest(expires_at,proof_expires_at)<clock_timestamp()');}
module.exports={prepare,issue,verify,reset,discard,cleanup,normalize,policy};
