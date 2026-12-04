const crypto=require('node:crypto');
const db=require('../config/database');
const {WalletAccount,WalletEntry,WalletTopup,WalletPurchase}=require('../models/Wallet');
const {User,Payment,Event,Candidate,Vote,Commission,KpayOperation}=require('../models');
const {integer,normalizePhone}=require('./kpayAmounts');
const {failure,hash}=require('./kpayOperations');
const kpay=require('./kpayClient'),{getConfig}=require('../config/kpay');
const {POLICY,topupFee}=require('./walletTopupPricing');
function uuid(value){if(typeof value!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))throw failure('Référence invalide');return value}
async function account(user,transaction){const row=await WalletAccount.findOne({where:{user_id:user.id},transaction,...(transaction?{lock:transaction.LOCK.UPDATE}:{})});if(!row)throw failure('Activez votre VoteNow Card.',409);return row}
async function quote(amount,phone,rail=null){
 amount=integer(amount);
 if(amount<500||amount>1000000||amount%500!==0)throw failure('Saisissez un multiple de 500 FCFA, entre 500 et 1 000 000 FCFA.');
 phone=normalizePhone(phone);
 const managed=process.env.PAYMENT_PROVIDER_MANAGER_ENABLED==='true';
 const environment=managed?require('./paymentProviders/runtime').environment():getConfig().mode;
 const withFee=process.env.WALLET_TOPUP_FEES_ENABLED==='true'&&environment==='production';
 const tariff=withFee?await require('./votenowFees').cardTopupTariff():null;
 const fee=tariff?topupFee(amount,tariff.rate_bps):0;
 const gross=amount+fee;
 if(tariff||managed){
  const pricing=await require('./paymentProviders/manager').select({environment,direction:'deposit',
   amount:tariff?amount:gross,phone,rail,customerFees:tariff?.rate_bps??null});
  const acceptedFee=pricing.customer_fee_fcfa??fee;
  const rate=pricing.customer_fee_bps??tariff?.rate_bps;
  return {...pricing,gross:amount+acceptedFee,net:amount,fee:acceptedFee,phone,provider:pricing.network,
   fee_policy:tariff?POLICY:'same_as_vote',
   ...(tariff?{votenow_fee_version_id:tariff.id,votenow_payment_fee_fcfa:acceptedFee,votenow_payment_fee_bps:rate}:{})};
 }
 const predicted=await kpay.predictProvider(phone);
 if(predicted.country!=='CMR'||!['MTN_MOMO_CMR','ORANGE_CMR'].includes(predicted.provider))throw failure('Opérateur camerounais non pris en charge',422);
 const detectedRail=predicted.provider==='MTN_MOMO_CMR'?'mtn_momo':'orange_money';
 if(rail&&rail!==detectedRail)throw failure('Le numéro ne correspond pas au réseau choisi.',422);
 const health=await require('./paymentProviders/mobileHealth').depositHealth(detectedRail);
 if(!['available','delayed'].includes(health))throw failure('Cet opérateur Mobile Money est actuellement indisponible.',503);
 return {gross:amount,net:amount,fee:0,phone,rail:detectedRail,provider:predicted.provider,environment,fee_policy:'same_as_vote'};
}
async function initiate(user,input){
 if(!user.is_verified)throw failure('Un compte vérifié est nécessaire.',403);
 const request_key=uuid(input.request_id),amount=integer(input.amount),phone=normalizePhone(input.phone),wallet=await account(user);
 let topup=await WalletTopup.findOne({where:{request_key}});
 if(topup){if(topup.wallet_id!==wallet.id||topup.amount_fcfa!==amount||topup.phone!==phone)throw failure('Cette référence correspond à une autre recharge.',409);return topup}
 const pricing=await quote(amount,phone,input.expected_rail||null);
 if(pricing.gross!==input.expected_gross||pricing.fee!==input.expected_fee||
    (pricing.votenow_fee_version_id && String(pricing.votenow_fee_version_id)!==input.expected_tariff_version)||
    (input.expected_rail && pricing.rail!==input.expected_rail)) {
  throw Object.assign(failure('Le devis a changé. Vérifiez le nouveau récapitulatif.',409),{code:'TOPUP_QUOTE_CHANGED'});
 }
 return db.transaction(async transaction=>{
  const locked=await account(user,transaction);topup=await WalletTopup.findOne({where:{request_key},transaction});
  if(topup){if(topup.wallet_id!==wallet.id||topup.amount_fcfa!==amount||topup.phone!==phone)throw failure('Référence déjà utilisée.',409);return topup}
  const card=await require('./walletCard').forWallet(locked.id,transaction);
  if(card&&card.status!=='active')throw failure('Réactivez votre Card avant de la recharger.',409);
  const id=crypto.randomUUID(),externalId=pricing.provider_selection?.provider_code==='campay'?crypto.randomUUID():`vn-w-${id}`;
  topup=await WalletTopup.create({id,wallet_id:wallet.id,request_key,amount_fcfa:amount,gross_fcfa:pricing.gross,phone,provider:pricing.provider,pricing_snapshot:pricing,status:'pending'},{transaction});
  await KpayOperation.create({kind:'WALLET_TOPUP',domain_id:id,request_key,external_id:externalId,fingerprint:hash([wallet.id,amount,phone]),environment:pricing.environment,expected_amount:pricing.gross,target_net:amount,status:'CREATED',pricing_snapshot:pricing,request_payload:{amount:pricing.gross,currency:'XAF',provider:pricing.provider,phoneNumber:phone,externalId,description:'Recharge VoteNow Card',metadata:{walletTopupId:id}}},{transaction});
  return topup;
 });
}
async function quoteVote(user,input) {
 if(!user.is_verified)throw failure('Vérifiez votre compte avant de voter.',403);
 await account(user);
 return publicQuoteVote(input);
}
async function publicQuoteVote(input) {
 const event_id=uuid(input.event_id),candidate_id=uuid(input.candidate_id);
 const {votePrice,quoteBreakdown,commercialPolicy,publicVoteQuote}=require('./votePricing');
 const {unitPrice,price,event}=await votePrice({event_id,candidate_id,votes_count:input.votes_count,nominal_budget_fcfa:input.nominal_budget_fcfa});
 return publicVoteQuote(quoteBreakdown(unitPrice,price,'votenow_card',null,commercialPolicy(event,'votenow_card')));
}
async function spend(user,input,ip,authorization=null){
 if(!user.is_verified)throw failure('Un compte vérifié est nécessaire.',403);
 const {votePrice,voteInteger}=require('./votePricing');
 const request_key=uuid(input.request_id),event_id=uuid(input.event_id),candidate_id=uuid(input.candidate_id);
 const count=voteInteger(input.votes_count,'Nombre de votes'),expected=voteInteger(input.expected_amount,'Montant accepté');
 const fingerprint=hash([user.id,event_id,candidate_id,count,expected]);
 return db.transaction(async transaction=>{
  const wallet=await account(user,transaction);
  const card=await require('./walletCard').forWallet(wallet.id,transaction);
  if(process.env.WALLET_CARD_IDENTITY_ENABLED==='true'&&!authorization)
   throw Object.assign(failure('Autorisation Card requise.',409),{code:'CARD_AUTH_REQUIRED'});
  if(card&&(!authorization||card.id!==authorization.id||card.version!==authorization.version||card.status!=='active'))
   throw Object.assign(failure('Autorisation Card requise.',409),{code:'CARD_AUTH_REQUIRED'});
  if(!card&&authorization)throw failure('Autorisation Card expirée.',409);
  if(authorization){
   const [book]=await db.query(`SELECT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='payments'::regclass
    AND tgname='financial_book_vote' AND tgenabled IN ('O','A')) AS ready`,
    {transaction,type:db.QueryTypes.SELECT,logging:false});
   if(!book.ready)throw failure('Comptabilité Card indisponible.',503);
   const [eligible]=await db.query(`SELECT 1 FROM users u WHERE u.id=$1 AND u.is_verified
    AND NOT EXISTS (SELECT 1 FROM user_restrictions r WHERE r.user_id=u.id AND r.suspended)`,
    {bind:[user.id],transaction,type:db.QueryTypes.SELECT,logging:false});
   if(!eligible)throw Object.assign(failure('Autorisation Card refusée.',403),{code:'CARD_AUTH_FAILED'});
  }
  const replay=await WalletPurchase.findOne({where:{request_key},transaction});
  if(replay){if(replay.user_id!==user.id||replay.fingerprint!==fingerprint)throw failure('Référence liée à un autre vote.',409);return Payment.findByPk(replay.payment_id,{transaction})}
  const {event,price}=await votePrice({event_id,candidate_id,votes_count:count,nominal_budget_fcfa:input.nominal_budget_fcfa},transaction);
  const {quoteBreakdown,commercialPolicy}=require('./votePricing');
  const commercial=commercialPolicy(event,'votenow_card'),breakdown=quoteBreakdown(event.vote_price_fcfa,price,'votenow_card',null,commercial);
  const debit=breakdown.total_debit_fcfa,supplement=breakdown.commercial_supplement_fcfa;
  if(debit!==expected||price.count!==count)throw Object.assign(failure('Le prix a changé. Actualisez le devis et confirmez le nouveau montant.',409),{code:'VOTE_QUOTE_CHANGED'});
  if(wallet.balance_fcfa<debit)throw failure('Solde VoteNow Card insuffisant. Rechargez votre portefeuille.',422);
  const supplementSchema=require('./commercialSupplementSchema');
  const payment=await supplementSchema.createPayment(Payment,{event_id,candidate_id,wallet_user_id:user.id,voter_phone:user.phone||null,voter_name:user.full_name,amount_fcfa:price.gross,votes_count:price.count,commission_amount:price.commission,net_to_organizer:price.net,commission_rate_applied:price.rate,commercial_supplement_amount:supplement,commercial_supplement_rate_applied:commercial.apply_card?commercial.rate_bps/100:0,
   commercial_pricing_snapshot:{rate_bps:commercial.rate_bps,card_enabled:event.commercial_supplement_card_enabled===true,applied:commercial.apply_card,supplement_fcfa:supplement,nominal_fcfa:price.gross,commission_rate:price.rate,commission_fcfa:price.commission,net_to_organizer:price.net,payment_fee_fcfa:0},
   method:'votenow_card',status:'pending',provider_ref:`wallet-${request_key}`,ip_address:ip},{transaction},event.commercial_supplement_schema_ready);
  if(card)await db.query('INSERT INTO wallet_card_vote_permits(payment_id,card_id,card_version) VALUES ($1,$2,$3)',
   {bind:[payment.id,card.id,card.version],transaction,logging:false});
  // The card guard on wallet_entries requires a matching permit and a
  // successful payment. Mark it successful first; both writes remain in this
  // transaction, so a failed debit or ledger write rolls the status back too.
  await payment.update({status:'success'},{transaction});
  await WalletEntry.create({wallet_id:wallet.id,amount_delta:-debit,balance_after:0,source_kind:'vote',source_id:payment.id},{transaction});
  await Vote.bulkCreate(Array.from({length:count},()=>({payment_id:payment.id,event_id,candidate_id,quantity:1,ip_address:ip})),{transaction});
  await Candidate.increment({vote_count:count},{where:{id:candidate_id},transaction});
  await Event.increment({total_votes:count,total_collected:price.gross},{where:{id:event_id},transaction});
  await User.increment({balance_fcfa:price.net},{where:{id:event.organizer_id},transaction});
  await Commission.create({payment_id:payment.id,event_id,organizer_id:event.organizer_id,amount_fcfa:price.commission,rate_applied:price.rate,base_amount:price.gross,status:'pending'},{transaction});
  await WalletPurchase.create({user_id:user.id,request_key,payment_id:payment.id,fingerprint},{transaction});
  return payment;
 });
}
module.exports={quoteVote,publicQuoteVote,account,quote,initiate,spend,uuid};
