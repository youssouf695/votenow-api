const express = require('express');
const { body, param, query } = require('express-validator');
const withdrawalController = require('../controllers/withdrawalController');
const { auth, authorize } = require('../middleware/auth');

const router = express.Router();

// Toutes les routes nécessitent une authentification
router.use(auth);
const beneficiary = require('../controllers/beneficiaryController');
const {beneficiaryParam,beneficiaryBody,beneficiaryQuery}=require('../middleware/beneficiaryReference');
const {rateLimit}=require('../middleware/rateLimit');
const sendQuota=rateLimit({scope:'beneficiary-send',limit:5,seconds:3600,identify:req=>req.user.id});
const sendCooldown=rateLimit({scope:'beneficiary-send-cooldown',limit:1,seconds:30,identify:req=>req.user.id});
const verifyQuota=rateLimit({scope:'beneficiary-verify',limit:10,seconds:900,identify:req=>req.user.id});
router.get('/beneficiaries',authorize('organizer'),beneficiary.list);
router.post('/beneficiaries',authorize('organizer'),sendQuota,sendCooldown,beneficiary.create);
router.post('/beneficiaries/:id/resend',authorize('organizer'),sendQuota,sendCooldown,beneficiaryParam,beneficiary.resend);
router.post('/beneficiaries/:id/verify',authorize('organizer'),verifyQuota,beneficiaryParam,beneficiary.verify);
router.delete('/beneficiaries/:id',authorize('organizer'),beneficiaryParam,beneficiary.remove);

router.post('/quote',authorize('organizer'),rateLimit({scope:'withdrawal-quote',limit:30,seconds:60,identify:req=>req.user.id}),beneficiaryBody,withdrawalController.quoteWithdrawal);
router.post('/authorization-code',authorize('organizer'),rateLimit({scope:'withdrawal-otp',limit:3,seconds:3600,identify:req=>req.user.id}),beneficiaryBody,withdrawalController.requestWithdrawalOtp);
router.get('/limits',authorize('organizer'),beneficiaryQuery,withdrawalController.getWithdrawalLimits);
router.get('/available-funds',authorize('organizer'),withdrawalController.getAvailableFunds);

// Routes pour organisateurs uniquement
router.post('/', authorize('organizer'), rateLimit({scope:'withdrawal-request',limit:20,seconds:3600,identify:req=>req.user.id}), beneficiaryBody, [
  body('amount').isInt({ min: 1 }).withMessage('Montant invalide'),
  body('beneficiary_id').isUUID().withMessage('Sélectionnez un bénéficiaire validé'),
  body('request_id').optional().isUUID(),
  body('authorization_id').isUUID().withMessage('Confirmation OTP requise'),
  body('otp_code').optional().matches(/^\d{6}$/).withMessage('Code OTP à six chiffres requis'),

  body('destination_account').optional().isString(),
  body('destination_name').optional().isString(),
  body('bank_name').optional().isString(),
  body('event_id').optional().isUUID().withMessage('ID événement invalide')
], withdrawalController.requestWithdrawal);

router.get('/my-withdrawals', authorize('organizer'), withdrawalController.getMyWithdrawals);

router.get('/stats', authorize('organizer'), withdrawalController.getWithdrawalStats);

router.get('/:id', [
  param('id').isUUID()
], authorize('organizer'), withdrawalController.getWithdrawalDetails);

router.delete('/:id', [
  param('id').isUUID()
], authorize('organizer'), withdrawalController.cancelWithdrawal);

module.exports = router;
