const express=require('express');
const {auth,authorize}=require('../middleware/auth');
const {rateLimit}=require('../middleware/rateLimit');
const claims=require('../services/financialClaims');
const finance=require('../services/financialClaimFinance');
const limit=(scope,limit)=>rateLimit({scope:'claims-'+scope,limit,seconds:60,identify:req=>req.user.id});
const run=handler=>async(req,res)=>{
 res.set('Cache-Control','no-store, private');
 try{const result=await handler(req,res);if(!res.headersSent)res.json(result);}
 catch(e){res.status(e.status||503).json({error:e.status?e.message:'Réclamation indisponible.'});}
};
function routes(admin){
 const router=express.Router();
 router.get('/',run(req=>claims.list(req.user,req.query,admin)));
 if(!admin){
  router.get('/options',run(req=>claims.options(req.user,req.query)));
  router.post('/',limit('create',5),run(req=>claims.create(req.user,req.body||{})));
 }
 router.get('/:id',run(req=>claims.detail(req.user,req.params.id,admin)));
 router.post('/:id/messages',limit('reply',15),run(req=>claims.reply(req.user,req.params.id,req.body||{},admin)));
 router.post('/:id/files',limit('upload',10),express.raw({limit:'1mb',type:'application/octet-stream'}),
  run(req=>claims.upload(req.user,req.params.id,admin,req.query.name,req.body,req.query.private==='true')));
 router.get('/:id/files/:file',run(async(req,res)=>{
  const file=await claims.file(req.user,req.params.id,admin,req.params.file);
  res.attachment(file.name).type(file.mime).set('X-Content-Type-Options','nosniff').send(file.content);
 }));
 if(admin){
  router.post('/:id/link',limit('link',10),run(req=>claims.link(req.user,req.params.id,req.body||{})));
  router.post('/:id/check',limit('check',8),run(req=>finance.check(req.user,req.params.id,req.body||{})));
  router.post('/:id/regularize',limit('regularize',5),run(req=>finance.check(req.user,req.params.id,req.body||{},true)));
  router.post('/:id/refund',limit('refund',5),run(req=>finance.initiate(req.user,req.params.id,req.body||{})));
  router.post('/:id/refund/check',limit('refund-check',8),run(req=>finance.reconcile(req.user,req.params.id,req.body||{})));
 }
 return router;
}
const organizer=express.Router();
organizer.use(auth,authorize('organizer'),routes(false));
module.exports={organizer,admin:routes(true)};
