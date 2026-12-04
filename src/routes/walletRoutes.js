const router=require('express').Router(),{auth}=require('../middleware/auth'),{rateLimit}=require('../middleware/rateLimit'),controller=require('../controllers/walletController');
const card=require('../services/walletCard'),payments=require('../services/cardPayments');
const wallet=require('../services/wallet'),{run}=require('./walletCardRoutes');
const publicLimit=(scope,limit)=>rateLimit({scope,limit,seconds:60,identify:req=>req.ip});
router.post('/public-card/quote',publicLimit('card-public-quote',60),run(async req=>{
 await card.requireReady();
 return wallet.publicQuoteVote(req.body);
}));
router.post('/public-card/vote',publicLimit('card-public-pin',15),run(async req=>{
 const payment=await payments.vote(req.body,req.ip);
 return {status:payment.status,amount:payment.amount_fcfa,nominal_fcfa:payment.amount_fcfa,
  fees_fcfa:Number(payment.commercial_supplement_amount||0),total_debit_fcfa:payment.amount_fcfa+Number(payment.commercial_supplement_amount||0),votes_count:payment.votes_count};
}));
router.use(auth);
router.use(rateLimit({scope:'wallet',limit:120,seconds:60,identify:req=>req.user.id}));
router.use('/card',require('./walletCardRoutes').router);
router.get('/internal-transfers',run(req=>payments.transferState(req.user)));
router.post('/internal-transfers',run(req=>payments.transfer(req.user,req.body)));
router.get('/',controller.me);router.post('/open',controller.open);router.get('/history',controller.history);
router.post('/quote',rateLimit({scope:'wallet-quote',limit:30,seconds:60,identify:req=>req.user.id}),controller.quote);router.post('/topups',rateLimit({scope:'wallet-topup',limit:5,seconds:60,identify:req=>req.user.id}),controller.topup);router.get('/topups/:id',controller.status);router.post('/votes/quote',controller.quoteVote);router.post('/votes',controller.vote);
module.exports=router;
