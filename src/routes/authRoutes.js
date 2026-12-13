const express = require('express');
const authController = require('../controllers/authController');
const { auth } = require('../middleware/auth');

const router = express.Router();
router.use(require('../middleware/loginRestriction'));
router.use(require('./passwordRecoveryRoutes'));

router.post('/register', authController.register);
router.post('/login', authController.login);
router.get('/me', auth, authController.me);
router.patch('/me', auth, authController.updateProfile);
const outreach=require('../services/adminUserOutreach');
const preferenceAction=action=>async(req,res)=>{res.set('Cache-Control','no-store');try{res.json(await action(req));}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Préférence de contact indisponible.'});}};
router.get('/me/contact-preferences',auth,preferenceAction(req=>outreach.getPreference(req.user)));
router.patch('/me/contact-preferences',auth,require('../middleware/rateLimit').rateLimit({scope:'whatsapp-contact-preference',limit:10,seconds:3600,identify:req=>req.user.id}),preferenceAction(req=>outreach.updatePreference(req.user,req.body||{})));
router.post('/password', auth, require('../middleware/rateLimit').rateLimit({scope:'password-change',limit:5,seconds:900,identify:req=>req.user.id}),authController.changePassword);
router.post('/request-login-code', authController.requestLoginCode);
router.post('/verify-login-code', authController.verifyLoginCode);

module.exports = router;
