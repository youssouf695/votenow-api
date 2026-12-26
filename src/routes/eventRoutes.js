const express = require('express');
const { body, param } = require('express-validator');
const eventController = require('../controllers/eventController');
const { auth, authorize } = require('../middleware/auth');

const router = express.Router();
const {hideDeleted}=require('../services/campaignControl');
router.param('id',hideDeleted);
router.param('eventId',hideDeleted);
const applications=require('../controllers/campaignApplicationController');
const {rateLimit:applicationLimit}=require('../middleware/rateLimit');
const publicLimit=(scope,limit)=>applicationLimit({scope,limit,seconds:3600,identify:req=>req.ip});
router.get('/public/:slug/registration',applications.publicForm);
router.post('/public/:slug/application-upload',publicLimit('application-ticket',60),applications.ticket);
router.post('/public/:slug/application-upload/:uploadId',publicLimit('application-photo',60),express.raw({type:['image/jpeg','image/png','image/webp'],limit:'5mb'}),applications.upload);
router.post('/public/:slug/applications',publicLimit('application-submit',60),applications.submit);


// ==================== ROUTES PUBLIQUES ====================
// Accessibles sans authentification
router.get('/public', eventController.getPublicEvents);
router.get('/public/:slug', eventController.getPublicEventBySlug); // ← Changé ici
router.get('/public/:slug/ranking', eventController.getEventRanking);
router.get('/public/id/:id', eventController.getPublicEventById); // ← Nouvelle route

// ==================== ROUTES PROTÉGÉES ====================
// Toutes les routes après auth nécessitent une authentification
router.use(auth);
router.get('/commission/current', authorize('organizer'), require('../controllers/campaignCommissionController').getCurrent);
router.get('/:eventId/commission', authorize('organizer'), require('../controllers/campaignCommissionController').getOrganizer);
router.get('/:eventId/commission/changes', authorize('organizer'), require('../controllers/campaignCommissionController').getOwnChanges);
router.post('/:eventId/commission/changes', authorize('organizer'), applicationLimit({scope:'commission-answer',limit:30,seconds:3600,identify:req=>req.user.id}), require('../controllers/campaignCommissionController').answerChange);

router.get('/:id/applications',authorize('organizer','admin'),applications.list);
router.get('/:id/applications/:applicationId',authorize('organizer','admin'),applications.detail);
router.post('/:id/applications/:applicationId/review',authorize('organizer','admin'),applicationLimit({scope:'application-review',limit:150,seconds:3600,identify:req=>req.user.id}),applications.review);
router.put('/:id/registration',authorize('organizer','admin'),applications.configure);
const setupController=require('../controllers/campaignSetupController');
router.post('/setup',authorize('organizer','admin'),setupController.create);
router.get('/:id/setup',authorize('organizer','admin'),setupController.get);
router.put('/:id/setup',authorize('organizer','admin'),setupController.save);
router.post('/:id/setup/restart',authorize('organizer','admin'),setupController.restart);
router.post('/:id/setup/publish',authorize('organizer','admin'),setupController.publish);
router.get('/:id/presentation-versions',authorize('organizer','admin'),async(req,res)=>{res.set('Cache-Control','no-store, private');try{res.json(await require('../services/presentationVersions').list(req.user,req.params.id))}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Historique indisponible.'})}});
const campaignController = require('../controllers/campaignController');
const campaignAssets = require('../controllers/campaignAssetController');
const { rateLimit } = require('../middleware/rateLimit');
router.post('/:id/partner-logo', authorize('organizer','admin'), rateLimit({scope:'partner-logo',seconds:3600,limit:30,identify:req=>req.user.id}), express.raw({type:['image/jpeg','image/png','image/webp'],limit:'5mb'}), campaignAssets.uploadPartnerLogo);
router.post('/:id/gallery-image', authorize('organizer','admin'), rateLimit({scope:'gallery-image',seconds:3600,limit:30,identify:req=>req.user.id}), express.raw({type:['image/jpeg','image/png','image/webp'],limit:'5mb'}), campaignAssets.uploadGalleryImage);
router.get('/:id/site', authorize('organizer', 'admin'), campaignController.getSite);
router.put('/:id/site', authorize('organizer', 'admin'), campaignController.saveSite);
const siteDraft=action=>async(req,res)=>{res.set('Cache-Control','no-store, private');try{res.json(await action(require('../services/siteDrafts'),req))}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Brouillon indisponible.'})}};
router.get('/:id/site/draft', authorize('organizer', 'admin'), siteDraft((s,req)=>s.get(req.user,req.params.id)));
router.put('/:id/site/draft', authorize('organizer', 'admin'), siteDraft((s,req)=>s.save(req.user,req.params.id,req.body)));
router.delete('/:id/site/draft', authorize('organizer', 'admin'), siteDraft((s,req)=>s.remove(req.user,req.params.id)));
router.post('/:id/archive', authorize('organizer', 'admin'), campaignController.archive);

router.delete('/:id', authorize('organizer', 'admin'), campaignController.remove);
router.post('/:id/stop-request', authorize('organizer'), applicationLimit({scope:'campaign-stop-request',limit:10,seconds:3600,identify:req=>req.user.id}), campaignController.requestStop);

// --- Gestion des événements ---
router.post('/',
  [
    body('title').notEmpty().withMessage('Titre requis'),
    body('vote_price_fcfa').isInt({ min: 100, max: 10000 }).withMessage('Prix invalide'),
    body('starts_at').optional().isISO8601(),
    body('ends_at').optional().isISO8601()
  ],
  authorize('organizer', 'admin'),
  eventController.createEvent
);

router.get('/my-events',
  authorize('organizer', 'admin'),
  eventController.getMyEvents
);

router.get('/:id',
  authorize('organizer', 'admin'),
  eventController.getEventById // ← Route protégée pour l'organisateur
);

router.put('/:id',
  [
    param('id').isUUID().withMessage('ID invalide'),
    body('title').optional().notEmpty()
  ],
  authorize('organizer', 'admin'),
  eventController.updateEvent
);

router.post('/:id/publish',
  [param('id').isUUID()],
  authorize('organizer', 'admin'),
  eventController.publishEvent
);

// --- Gestion des candidats ---
router.get('/:eventId/candidates',
  authorize('organizer', 'admin'),
  require('../middleware/publishedCampaign').owned,
  eventController.getCandidates
);

router.post('/:eventId/candidates',
  [
    param('eventId').isUUID(),
    body('name').notEmpty().withMessage('Nom requis'),
    body('number').optional().isInt({ min: 1 }),
    body('bio').optional()
  ],
  authorize('organizer', 'admin'),
  eventController.addCandidate
);

router.put('/candidates/:candidateId',
  [
    param('candidateId').isUUID(),
    body('name').optional().notEmpty(),
    body('number').optional().isInt({ min: 1 })
  ],
  authorize('organizer', 'admin'),
  eventController.updateCandidate
);

router.delete('/candidates/:candidateId',
  [param('candidateId').isUUID()],
  authorize('organizer', 'admin'),
  eventController.deleteCandidate
);

module.exports = router;
