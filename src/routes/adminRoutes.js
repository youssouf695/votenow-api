const express = require('express');
const { body, param, query } = require('express-validator');
const adminController = require('../controllers/adminController'); // ← Vérifie que le chemin est correct
const { auth, authorize } = require('../middleware/auth');

const router = express.Router();
const campaignCommission = require('../controllers/campaignCommissionController');
const adminWithdrawalController=require('../controllers/adminWithdrawalController');
const {beneficiaryBody}=require('../middleware/beneficiaryReference');
const {rateLimit}=require('../middleware/rateLimit');

// Toutes les routes admin nécessitent authentification et rôle admin
router.use(auth);
router.use(authorize('admin'));
router.use('/claims', require('./financialClaimRoutes').admin);
router.use('/conversations',require('./conversationRoutes').admin);
router.use('/contracts',require('./organizerContractRoutes').admin);
router.use('/configurations/partners',require('./partnerAdminRoutes'));
const securityMonitoring=require('../services/securityMonitoring');
const securityAction=action=>async(req,res)=>{res.set('Cache-Control','no-store');try{res.json(await action(req));}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Surveillance de sécurité indisponible.'});}};
const userOutreach=require('../services/adminUserOutreach');
const outreachAction=action=>async(req,res)=>{res.set('Cache-Control','no-store');try{res.json(await action(req));}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Accompagnement indisponible.'});}};
router.get('/configurations/user-outreach',outreachAction(()=>userOutreach.adminSettings()));
router.patch('/configurations/user-outreach',[
 body('official_whatsapp').isString().isLength({max:32}),
 body('welcome_message_fr').isString().isLength({min:1,max:5000}),body('welcome_message_en').isString().isLength({min:1,max:5000}),
 body('campaign_message_fr').isString().isLength({min:1,max:5000}),body('campaign_message_en').isString().isLength({min:1,max:5000})
],outreachAction(req=>userOutreach.updateAdminSettings(req.user,req.body||{})));
router.get('/outreach/counters',outreachAction(req=>userOutreach.counters(req.user)));
router.get('/outreach',[
 query('type').optional().isIn(['signup','first_campaign']),query('user_id').optional().isUUID(),query('event_id').optional().isUUID(),
 query('page').optional().isInt({min:1}),query('limit').optional().isInt({min:1,max:50})
],outreachAction(req=>userOutreach.list(req.user,req.query)));
router.post('/outreach/read',outreachAction(req=>userOutreach.markAllRead(req.user)));
router.post('/outreach/:notificationId/read',[param('notificationId').isLength({min:26,max:26})],outreachAction(req=>userOutreach.markRead(req.user,req.params.notificationId)));
router.post('/outreach/:notificationId/contacted',[param('notificationId').isLength({min:26,max:26})],outreachAction(req=>userOutreach.confirmContact(req.user,req.params.notificationId)));
const templateAction=action=>async(req,res)=>{res.set('Cache-Control','no-store');try{res.json(await action(require('../services/templateCatalog'),req));}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Modèles indisponibles.'});}};
router.get('/configurations/campaign-templates',templateAction(s=>s.adminList()));
router.post('/configurations/campaign-templates',templateAction((s,req)=>s.share(req.user,req.body)));
router.patch('/configurations/campaign-templates/:id',templateAction((s,req)=>s.update(req.user,req.params.id,req.body)));
router.get('/configurations/security',securityAction(()=>securityMonitoring.ready().then(async ready=>{if(!ready)throw Object.assign(new Error('Migration de surveillance non installée.'),{status:503});return require('../config/database').query('SELECT enabled,window_minutes,pin_failures,payment_failures,withdrawal_attempts,unauthorized_attempts,version,updated_at FROM security_monitoring_policy WHERE singleton',{type:require('../config/database').QueryTypes.SELECT}).then(rows=>rows[0]);})));
router.get('/configurations/security/history',securityAction(()=>securityMonitoring.policyHistory()));
router.patch('/configurations/security',securityAction(req=>securityMonitoring.configure(req.user,req.body||{})));
router.get('/security',securityAction(req=>securityMonitoring.list({status:req.query.status,severity:req.query.severity,event_type:req.query.event_type,q:req.query.q})));
router.get('/security/:alertId/events', [param('alertId').isLength({min:26,max:26})],securityAction(req=>securityMonitoring.events(req.params.alertId)));
router.post('/security/:alertId/decision',[param('alertId').isLength({min:26,max:26}),body('action').isIn(['dismiss','confirm','suspend','reactivate']),body('reason').isString().isLength({min:10,max:500})],securityAction(req=>securityMonitoring.decide(req.user,req.params.alertId,req.body||{})));
router.post('/users/:userId/wallet-card',require('./walletCardRoutes').admin);
router.use('/cards', require('./cardAdminRoutes'));
router.use('/platform-earnings', require('./platformEarningsRoutes'));
router.use('/finance/book', require('./financialBookRoutes'));
router.use('/finance/payment-providers', require('./paymentProviderAdminRoutes'));
router.use('/transactions', require('./transactionRoutes'));
router.get('/commissions',campaignCommission.getGlobal);
router.patch('/commissions',[
  body('commission_rate').isFloat({min:0,max:50})
],campaignCommission.updateGlobal);
router.get('/users/:userId/commission',[
  param('userId').isUUID()
],campaignCommission.getOrganizerOverride);
router.patch('/users/:userId/commission',[
  param('userId').isUUID(),body('inherit').optional().isBoolean(),body('commission_rate').optional().isFloat({min:0,max:50})
],campaignCommission.updateOrganizer);

// ==================== DASHBOARD ====================

/**
 * @route   GET /api/admin/dashboard
 * @desc    Dashboard principal
 */
router.get('/dashboard', adminController.getDashboard); // ← Vérifie que la fonction existe
const consult=(name,action)=>async(req,res)=>{
  res.set('Cache-Control','no-store');
  try { res.json(await action(req)); }
  catch (error) {
    if(!error.status)console.error(`[admin.${name}]`,error.original?.code||error.message);
    res.status(error.status||503).json({error:error.status?error.message:'Informations momentanément indisponibles.'});
  }
};
router.get('/health',consult('health',()=>require('../services/systemHealth').status()));
router.get('/health/journal',consult('journal',req=>require('../services/systemHealth').journal(req.user,req.query)));
router.get('/inbox',consult('inbox',req=>require('../services/adminInbox').summary(req.user)));
router.post('/inbox/read',consult('inbox',req=>require('../services/adminInbox').markRead(req.user,req.body)));
router.get('/business', async (req,res)=>{
  res.set('Cache-Control','no-store');
  try { res.json(await require('../services/adminBusiness').dashboard(req.query,req.user)); }
  catch (error) {
    if(!error.status)console.error('[admin.business]',error.original?.code||error.message);
    res.status(error.status||503).json({error:error.status?error.message:'Vue d’ensemble indisponible.'});
  }
});
router.get('/overview', async (req,res)=>{
  res.set('Cache-Control','no-store');
  try { res.json(await require('../services/adminOverview').overview(req.query)); }
  catch (error) { res.status(error.status||503).json({error:error.status?error.message:'Synthèse administrative indisponible.'}); }
});

// ==================== GESTION DES UTILISATEURS ====================

/**
 * @route   GET /api/admin/users
 * @desc    Liste tous les utilisateurs
 */
router.get('/users', [
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 }),
  query('role').optional().isIn(['admin', 'organizer']),
  query('verified').optional().isBoolean(),
  query('suspended').optional().isIn(['true','false']),
  query('deleted').optional().isIn(['true'])
], adminController.getUsers);

/**
 * @route   GET /api/admin/users/:userId
 * @desc    Détails d'un utilisateur
 */
router.get('/users/:userId', [
  param('userId').isUUID()
], adminController.getUserDetails);
router.get('/users/:userId/withdrawal-beneficiaries',[param('userId').isUUID()],adminWithdrawalController.organizerBeneficiaries);
router.post('/users/:userId/withdrawals/authorization-code',beneficiaryBody,[
  param('userId').isUUID(),body('amount').isInt({min:1}),body('beneficiary_id').isUUID(),body('event_id').optional().isUUID(),body('reason').isString().isLength({min:10,max:500})
],rateLimit({scope:'admin-withdrawal-otp',limit:3,seconds:3600,identify:req=>req.user.id}),adminWithdrawalController.sendInitiationCode);
router.post('/users/:userId/withdrawals',rateLimit({scope:'admin-withdrawal',limit:20,seconds:3600,identify:req=>req.user.id}),beneficiaryBody,[
  param('userId').isUUID(),body('amount').isInt({min:1}),body('beneficiary_id').isUUID(),body('event_id').optional().isUUID(),
  body('reason').isString().isLength({min:10,max:500}),body('authorization_id').isUUID(),body('otp_code').matches(/^\d{6}$/)
],adminWithdrawalController.createForOrganizer);

/**
 * @route   PUT /api/admin/users/:userId
 * @desc    Modifier un utilisateur
 */
router.put('/users/:userId', [
  param('userId').isUUID(),
  body('role').optional().isIn(['admin', 'organizer']),
  body('is_verified').optional().isBoolean(),
  body('balance_fcfa').optional().isInt({ min: 0 }),
  body('full_name').optional().isString(),
  body('email').optional().isEmail(),
  body('phone').optional().isString(),
  body('password').optional().isString().isLength({ min: 8, max: 72 })
], adminController.updateUser);

/**
 * @route   POST /api/admin/users/:userId/control
 * @desc    Bloquer, débloquer, supprimer (sans effacer) ou restaurer un compte
 */
const controlLimit=rateLimit({scope:'admin-control',limit:60,seconds:3600,identify:req=>req.user.id});
router.post('/users/:userId/control', controlLimit, adminController.accountControl);

// ==================== GESTION DES ÉVÉNEMENTS ====================

/**
 * @route   GET /api/admin/events
 * @desc    Liste tous les événements
 */
router.get('/events', [
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 }),
  query('status').optional().isIn(['draft', 'active', 'paused', 'closed', 'disabled', 'deleted']),
  query('organizer_id').optional().isUUID(),
  query('archived').optional().isIn(['true', 'false']),
  query('search').optional().isString()
], adminController.getAllEvents);

/**
 * @route   PUT /api/admin/events/:eventId
 * @desc    Modifier un événement
 */
router.get('/events/:eventId/commission', campaignCommission.getAdmin);
router.patch('/events/:eventId/commission', campaignCommission.updateAdmin);
router.get('/events/:eventId/commission/changes', campaignCommission.getChanges);
router.post('/events/:eventId/commission/changes', controlLimit, campaignCommission.change);
router.post('/events/:eventId/commission/changes/cancel', controlLimit, campaignCommission.cancelChange);
router.get('/events/:eventId/commercial-supplement', [param('eventId').isUUID()], campaignCommission.getSupplement);
router.patch('/events/:eventId/commercial-supplement',[
  param('eventId').isUUID(),body('rate').isFloat({min:0,max:999.99}),body('card_enabled').isBoolean(),
  body('reason').isString().isLength({min:10,max:1000})
],campaignCommission.updateSupplement);
router.get('/events/:eventId', [param('eventId').isUUID()], adminController.getEventDetails);

router.get('/events/:eventId/control', adminController.getCampaignControl);
router.post('/events/:eventId/control', controlLimit, adminController.campaignControl);
router.get('/events/:eventId/refund/transfers', [param('eventId').isUUID()], adminController.getRefundTransfers);

router.put('/events/:eventId', [
  param('eventId').isUUID(),
  body('status').optional().isIn(['draft', 'active', 'paused', 'closed']),
  body('commission_rate').optional().isFloat({ min: 0, max: 50 })
], adminController.updateEvent);

// ==================== GESTION DES RETRAITS ====================

/**
 * @route   GET /api/admin/withdrawals
 * @desc    Liste toutes les demandes de retrait
 */
const withdrawalPolicy=require('../services/withdrawalReview');
const policyAction=action=>async(req,res)=>{
 res.set('Cache-Control','no-store');
 try{res.json(await action(req));}
 catch(error){res.status(error.status||503).json({error:error.status?error.message:'Politique de retrait indisponible.'});}
};
router.get('/withdrawals/policy',policyAction(()=>withdrawalPolicy.policy()));
router.patch('/withdrawals/policy',policyAction(req=>withdrawalPolicy.configure(req.body||{})));
router.get('/withdrawals', [
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 }),
  query('search').optional().isString().isLength({max:150}),
  query('decision_only').optional().isIn(['true']),
  query('provider_code').optional().matches(/^[a-z0-9_-]{1,40}$/),
  query('status').optional().isIn(['pending', 'processing', 'done', 'rejected', 'cancelled'])
], adminController.getWithdrawals);

/**
 * @route   POST /api/admin/withdrawals/:withdrawalId/process
 * @desc    Traiter une demande de retrait
 */
router.post('/withdrawals/:withdrawalId/process', [
  param('withdrawalId').isUUID(),
  body('action').isIn(['approve', 'reject']),
  body('rejection_reason').optional().isString()
], adminController.processWithdrawal);
router.post('/withdrawals/:withdrawalId/manual-settlement',[
 param('withdrawalId').isUUID(),body('amount_fcfa').isInt({min:1}),body('method').isIn(['cash','bank_transfer','external_mobile_money']),
 body('external_reference').isString().isLength({min:4,max:200}),body('evidence_ref').isString().isLength({min:4,max:500}),body('reason').isString().isLength({min:10,max:500})
],adminWithdrawalController.proposeManualSettlement);
router.post('/withdrawals/manual-settlement/:settlementId/confirm',[
 param('settlementId').isUUID(),body('action').isIn(['confirm','reject']),body('reason').optional().isString().isLength({min:10,max:500})
],adminWithdrawalController.confirmManualSettlement);

// ==================== STATISTIQUES ====================

/**
 * @route   GET /api/admin/stats/platform
 * @desc    Statistiques globales de la plateforme
 */
router.get('/stats/platform', [
  query('period').optional().isIn(['week', 'month', 'year'])
], adminController.getPlatformStats);

module.exports = router;
