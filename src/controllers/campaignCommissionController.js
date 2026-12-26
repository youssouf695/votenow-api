const service = require('../services/campaignCommission');
const changes = require('../services/commissionChange');

const run = handler => async (req,res) => {
  res.set('Cache-Control','no-store');
  try { res.json(await handler(req)); }
  catch (error) {
    res.status(error.status || 503).json({error:error.status ? error.message : 'Commission de campagne indisponible',...(error.status&&error.code?{code:error.code}:{})});
  }
};

exports.getAdmin=run(req=>service.read(req.params.eventId,null,req.query.page));
exports.updateAdmin=run(req=>service.change(req.params.eventId,req.user,req.body));
exports.getOrganizer=run(req=>service.read(req.params.eventId,req.user.id));
exports.getGlobal=run(()=>service.global());
exports.getCurrent=run(req=>service.resolve(req.user.id));
exports.updateGlobal=run(req=>service.setGlobal(req.user,req.body||{}));
exports.updateOrganizer=run(req=>service.setOrganizer(req.user,req.params.userId,req.body||{}));
exports.getOrganizerOverride=run(req=>service.organizer(req.params.userId));
exports.getSupplement=run(req=>service.readSupplement(req.params.eventId));
exports.updateSupplement=run(req=>service.setSupplement(req.params.eventId,req.user,req.body||{}));

// Commission modifiée depuis la campagne : application, proposition à l'organisateur et réponse.
exports.getChanges=run(req=>changes.detail(req.params.eventId));
exports.change=run(async req=>{await changes.change(req.user,req.params.eventId,req.body||{});return changes.detail(req.params.eventId);});
exports.cancelChange=run(async req=>{await changes.cancel(req.user,req.params.eventId);return changes.detail(req.params.eventId);});
exports.getOwnChanges=run(req=>changes.detail(req.params.eventId,req.user.id));
exports.answerChange=run(async req=>{await changes.answer(req.user,req.params.eventId,req.body||{});return changes.detail(req.params.eventId,req.user.id);});
