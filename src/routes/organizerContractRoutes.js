const express = require('express');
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
  const file=await contracts.download(req.user,req.params.id,admin);
  res.set('Cache-Control','no-store, private').type('application/pdf').attachment(file.filename).send(file.buffer);
}

const organizer=express.Router();
organizer.use(auth,authorize('organizer'));
organizer.get('/',run(req=>contracts.list(req.user,req.query,false)));
organizer.get('/standard',run(req=>contracts.standard(req.user)));
organizer.post('/campaigns/:eventId/prepare',run(req=>contracts.prepare(req.user,req.params.eventId)));
organizer.get('/:id',run(req=>contracts.detail(req.user,req.params.id,false)));
organizer.get('/:id/pdf',run((req,res)=>pdf(req,res,false)));
organizer.post('/:id/decision',run(req=>contracts.transition(req.user,req.params.id,req.body?.action,req.body||{},false)));

const admin=express.Router();
admin.get('/',run(req=>contracts.list(req.user,req.query,true)));
admin.get('/settings',run(async()=>({settings:await contracts.settings(),fields:contracts.fields,platformFields:contracts.platformFields,customFields:contracts.customFields,reference:contracts.reference})));
admin.patch('/settings',run(req=>contracts.settingsUpdate(req.body||{},req.user)));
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
