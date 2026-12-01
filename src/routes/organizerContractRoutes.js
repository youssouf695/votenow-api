const express = require('express');
const {pipeline} = require('node:stream/promises');
const {auth,authorize} = require('../middleware/auth');
const contracts = require('../services/organizerContracts');

const run = action => async (req,res,next) => {
  res.set('Cache-Control','no-store, private');
  try {
    const result=await action(req,res,next);
    if(!res.headersSent&&!res.writableEnded) res.json(result);
  } catch(error) {
    if(res.headersSent) return next(error);
    res.status(error.status||503).json({error:error.status?error.message:'Service des contrats indisponible.'});
  }
};
async function pdf(req,res,admin) {
  const contract=await contracts.detail(req.user,req.params.id,admin);
  if(!contract.rendered) throw Object.assign(new Error('Envoyez le contrat avant de télécharger le PDF définitif.'),{status:409});
  const PDFDocument=require('pdfkit');
  const doc=new PDFDocument({size:'A4',margin:54,info:{Title:contract.title,Author:'VoteNow',CreationDate:new Date(contract.sent_at)}});
  res.type('application/pdf').attachment('VoteNow-'+contract.id+'.pdf');
  doc.font('Helvetica-Bold').fontSize(20).fillColor('#173a30').text(contract.title);
  doc.moveDown(0.5).font('Helvetica').fontSize(10).text(contract.id+' / v'+contract.version);
  doc.moveDown().fontSize(11).fillColor('#172522').text(contract.rendered,{lineGap:4});
  doc.moveDown().fontSize(8).text('SHA-256  '+contract.digest);
  doc.end();
  await pipeline(doc,res);
}

const organizer=express.Router();
organizer.use(auth,authorize('organizer'));
organizer.get('/',run(req=>contracts.list(req.user,req.query,false)));
organizer.get('/:id',run(req=>contracts.detail(req.user,req.params.id,false)));
organizer.get('/:id/pdf',run((req,res)=>pdf(req,res,false)));
organizer.post('/:id/decision',run(req=>contracts.transition(req.user,req.params.id,req.body?.action,req.body||{},false)));

const admin=express.Router();
admin.get('/',run(req=>contracts.list(req.user,req.query,true)));
admin.get('/settings',run(async()=>({settings:await contracts.settings(),fields:contracts.fields,platformFields:contracts.platformFields,customFields:contracts.customFields})));
admin.patch('/settings',run(req=>contracts.settingsUpdate(req.body||{})));
admin.get('/templates',run(()=>contracts.templates()));
admin.post('/templates',run(req=>contracts.templateSave(req.body||{})));
admin.patch('/templates/:id',run(req=>contracts.templateSave(req.body||{},req.params.id)));
admin.post('/templates/:id/archive',run(req=>contracts.templateArchive(req.params.id)));
admin.get('/campaigns',run(req=>contracts.campaigns(req.query)));
admin.post('/',run(req=>contracts.draft(req.user,req.body||{})));
admin.patch('/:id',run(req=>contracts.draft(req.user,req.body||{},req.params.id)));
admin.get('/:id',run(req=>contracts.detail(req.user,req.params.id,true)));
admin.get('/:id/pdf',run((req,res)=>pdf(req,res,true)));
admin.post('/:id/action',run(req=>contracts.transition(req.user,req.params.id,req.body?.action,req.body||{},true)));
module.exports={organizer,admin};
