const express=require('express');
const {auth,authorize}=require('../middleware/auth');
const {rateLimit}=require('../middleware/rateLimit');
const conversations=require('../services/conversations');
const claims=require('../services/financialClaims');
const limited=(scope,max)=>rateLimit({scope:`conversation-${scope}`,limit:max,seconds:60,identify:req=>req.user.id});
const run=handler=>async(req,res)=>{res.set('Cache-Control','no-store, private');try{const result=await handler(req);if(!res.headersSent)res.json(result);}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Messagerie temporairement indisponible.'});}};
function build(admin){
 const router=express.Router();
 router.get('/counters',run(req=>conversations.counters(req.user,admin)));
 if(!admin)router.get('/options',run(req=>conversations.options(req.user,req.query)));
 router.get('/',run(req=>conversations.list(req.user,req.query,admin)));
 if(!admin)router.post('/',limited('create',5),run(req=>conversations.create(req.user,req.body||{})));
 router.get('/:id/messages',run(req=>conversations.messages(req.user,req.params.id,req.query,admin)));
 router.post('/:id/read',limited('read',60),run(req=>conversations.markRead(req.user,req.params.id,admin)));
 router.post('/:id/messages',limited('message',15),run(req=>conversations.reply(req.user,req.params.id,req.body||{},admin)));
 router.post('/:id/files',limited('file',10),express.raw({limit:'5mb',type:'application/octet-stream'}),run(req=>claims.upload(req.user,req.params.id,admin,req.query.name,req.body,admin&&req.query.private==='true',{defer:req.query.defer==='true',message_reference:req.query.message_reference})));
 router.get('/:id/files/:file',run(async req=>{const file=await claims.file(req.user,req.params.id,admin,req.params.file);return {name:file.name,mime:file.mime,content:file.content.toString('base64')};}));
 router.get('/:id',run(req=>conversations.detail(req.user,req.params.id,admin)));
 if(admin)router.post('/:id/actions',limited('admin-action',30),run(req=>conversations.adminUpdate(req.user,req.params.id,req.body||{})));
 return router;
}
const organizer=express.Router();organizer.use(auth,build(false));
module.exports={organizer,admin:build(true)};
