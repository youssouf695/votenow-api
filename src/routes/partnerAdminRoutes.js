const express=require('express');
const {body,param,query}=require('express-validator');
const {validationResult}=require('express-validator');
const service=require('../services/partnerProgram');
const router=express.Router();
const run=action=>async(req,res)=>{res.set('Cache-Control','no-store, private');try{const invalid=validationResult(req);if(!invalid.isEmpty())return res.status(400).json({error:'Vérifiez les informations saisies.'});res.json(await action(req));}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Configuration Partenaires temporairement indisponible.'});}};
router.get('/',run(()=>service.settingsAdmin()));
router.patch('/settings',[
 body('enabled').isBoolean(),body('reward_share_bps').isInt({min:0,max:10000}),body('scope_type').isIn(['first_campaign','first_n_campaigns','duration']),
 body('campaign_limit').optional().isInt({min:1,max:10000}),body('duration_days').optional({nullable:true}).isInt({min:1,max:36500}),
 body('duration_unlimited').optional().isBoolean(),body('agreement_template_id').optional({nullable:true}).isString().isLength({max:26}),
 body('reason').isString().isLength({min:10,max:500})
],run(req=>service.updateSettings(req.body||{},req.user)));
router.post('/templates',[body('title').isString().isLength({min:3,max:180}),body('body').isString().isLength({min:20,max:50000})],run(req=>service.saveTemplate(req.body||{},req.user)));
router.post('/templates/:id/archive',[param('id').matches(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/)],run(req=>service.archiveTemplate(req.params.id)));
router.get('/list',[query('page').optional().isInt({min:1}),query('status').optional().isIn(['pending_agreement','active','suspended'])],run(req=>service.adminPartners(req.query)));
router.patch('/:id/status',[param('id').matches(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/),body('status').isIn(['active','suspended']),body('reason').isString().isLength({min:10,max:500})],run(req=>service.adminSetStatus(req.params.id,req.body||{},req.user)));
router.get('/:id/history',[param('id').matches(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/)],run(req=>service.adminHistory(req.params.id)));
router.get('/:id/finance',[param('id').matches(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/)],run(req=>require('../services/partnerFinance').adminFinance(req.params.id)));
router.get('/:id/agreements/:agreementId/pdf',[param(['id','agreementId']).matches(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/)],async(req,res)=>{res.set('Cache-Control','no-store, private');try{if(!validationResult(req).isEmpty())return res.status(400).json({error:'Vérifiez les informations saisies.'});const file=await service.adminAgreementPdf(req.params.id,req.params.agreementId);res.type('application/pdf').attachment(file.filename).send(file.buffer);}catch(error){res.status(error.status||503).json({error:error.status?error.message:'PDF temporairement indisponible.'});}});
router.get('/:id',[param('id').matches(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/)],run(req=>service.adminPartner(req.params.id)));
module.exports=router;
