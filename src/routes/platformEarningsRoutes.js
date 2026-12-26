const router=require('express').Router();
const {body,param,validationResult}=require('express-validator');
const service=require('../services/platformEarnings');
const beneficiary=require('../controllers/beneficiaryController');
const security=require('../services/securityMonitoring');
const {beneficiaryParam,beneficiaryBody}=require('../middleware/beneficiaryReference');
const {rateLimit}=require('../middleware/rateLimit');
const {emailLanguage}=require('../templates/transactionalEmail');

const UNLOCK_HEADER='X-Platform-Unlock';
const limited=(scope,limit,seconds)=>rateLimit({scope:`platform-${scope}`,limit,seconds,identify:req=>req.user.id});
const signal=(type,req,status)=>security.record(type,{userId:req.user.id,ip:req.ip,route:'/admin/platform',metadata:{http_status:status}}).catch(()=>{});
const run=action=>async(req,res)=>{
 if(!validationResult(req).isEmpty())return res.status(400).json({error:'Informations invalides.',code:'INVALID_INPUT'});
 try{res.json(await action(req));}
 catch(error){
  if(!error.status)console.error('[platform.earnings]',{code:error.original?.code||error.name});
  if(['PLATFORM_PASSWORD_INVALID','WITHDRAWAL_OTP_INVALID'].includes(error.code))signal('unauthorized_access',req,error.status);
  res.status(error.status||503).json({error:error.status?error.message:'Service momentanément indisponible.',code:error.status?error.code||'REFUSED':'UNAVAILABLE'});
 }
};
const publicId=field=>field.isString().matches(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);

// Un administrateur non autorisé reçoit la même réponse que pour une adresse qui n'existe pas.
router.use(async(req,res,next)=>{
 try{
  if(await service.permitted(req.user.id)){res.set('Cache-Control','no-store');return next();}
  signal('unauthorized_access',req,404);
 }catch(error){console.error('[platform.earnings]',{code:error.original?.code||error.name});}
 return next('router');
});
router.get('/access',(req,res)=>res.json({available:true}));
router.post('/unlock',limited('unlock',5,900),body('password').isString().isLength({min:1,max:200}),
 run(req=>service.requestUnlock(req.user,req.body.password,emailLanguage(req))));
router.post('/unlock/confirm',limited('unlock-code',10,900),body('authorization_id').isUUID(),body('code').isString().matches(/^\d{6}$/),
 run(req=>service.confirmUnlock(req.user,req.body)));

router.use(async(req,res,next)=>{
 try{if(await service.unlocked(req.user.id,req.get(UNLOCK_HEADER)))return next();}
 catch(error){console.error('[platform.earnings]',{code:error.original?.code||error.name});}
 return res.status(423).json({error:'Accès refermé. Confirmez à nouveau votre identité.',code:'PLATFORM_LOCKED'});
});
router.post('/lock',run(async req=>{await service.lock(req.user.id);return {locked:true};}));
router.get('/',run(req=>service.overview(req.user)));

router.post('/numbers',limited('number-send',5,3600),beneficiary.create);
router.post('/numbers/:id/resend',limited('number-send',5,3600),beneficiaryParam,beneficiary.resend);
router.post('/numbers/:id/verify',limited('number-verify',10,900),beneficiaryParam,beneficiary.verify);
router.post('/beneficiaries',limited('beneficiary',10,3600),beneficiaryBody,run(req=>service.addBeneficiary(req.user,req.body.beneficiary_id)));
router.delete('/beneficiaries/:id',publicId(param('id')),run(req=>service.removeBeneficiary(req.user,req.params.id)));

const withdrawal=[body('amount').isInt({min:1}).toInt(),publicId(body('beneficiary_id'))];
router.post('/quote',limited('quote',30,60),withdrawal,run(req=>service.quote(req.user,req.body)));
router.post('/withdrawals',limited('withdrawal',5,3600),withdrawal,body('request_key').isUUID(),run(req=>{
 signal('withdrawal_attempt',req,200);
 return service.withdraw(req.user,req.body);
}));
router.delete('/withdrawals/:id',publicId(param('id')),run(req=>service.cancel(req.user,req.params.id)));

router.post('/externals',limited('external',20,3600),body('amount').isInt({min:1}).toInt(),run(req=>service.recordExternal(req.user,req.body)));
router.post('/externals/:id/reverse',limited('external',20,3600),publicId(param('id')),run(req=>service.reverseExternal(req.user,req.params.id,req.body)));

module.exports=router;
