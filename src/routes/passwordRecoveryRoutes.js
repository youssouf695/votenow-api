const router=require('express').Router();
const recovery=require('../services/passwordRecovery');
const {sendVerificationEmail}=require('../services/email');
const {emailLanguage}=require('../templates/transactionalEmail');
const {rateLimit}=require('../middleware/rateLimit');
const {policy}=recovery;
const ip=req=>req.ip;
const email=req=>recovery.normalize(req.body?.email)||'invalid';
const limit=(scope,max,seconds,identify)=>rateLimit({scope:'password-recovery-'+scope,limit:max,seconds,identify});

router.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
const run=handler=>async(req,res)=>{
 try{await handler(req,res);}
 catch(error){
  const status=error.status||503;
  res.status(status).json({code:status<500?error.code:'RECOVERY_UNAVAILABLE'});
 }
};
async function dispatch(pending,language){
 const user=await recovery.issue(pending);
 if(!user)return;
 try{
  await sendVerificationEmail(user.email,user.code,user.name,{kind:'passwordRecovery',language,expiryMinutes:policy.otpMinutes});
 }catch{
  await recovery.discard(pending.id);
 }
}
router.post('/forgot-password',
 limit('send-ip',policy.ipSendLimit,policy.ipWindow,ip),
 limit('resend',1,policy.resendSeconds,email),
 limit('send-quota',policy.sendLimit,policy.sendWindow,email),
 run(async(req,res)=>{
  const pending=recovery.prepare(req.body||{});
  const language=emailLanguage(req);
  res.status(202).json(pending.public);
  setImmediate(()=>dispatch(pending,language).catch(()=>{
   console.error('[password-recovery.delivery] unavailable');
  }));
 }));
router.post('/verify-recovery-code',limit('verify-ip',policy.ipVerifyLimit,policy.ipWindow,ip),
 run(async(req,res)=>res.json(await recovery.verify(req.body||{}))));
router.post('/reset-password',limit('reset-ip',policy.ipVerifyLimit,policy.ipWindow,ip),
 run(async(req,res)=>{await recovery.reset(req.body||{});res.json({ok:true});}));
module.exports=router;
