const { Withdrawal, User, Event, WithdrawalBeneficiary, KpayOperation } = require('../models');
const sequelize = require('../config/database'); // ✅ import direct
const { validationResult } = require('express-validator');
const { Op } = require('sequelize');
const review=require('../services/withdrawalReview');
const sponsored = require('../services/sponsoredPayout');
const { postWithdrawal } = require('../services/withdrawalJournal');
const authorization=require('../services/withdrawalAuthorization');
const campaignFunds=require('../services/campaignFunds');
const {emailLanguage}=require('../templates/transactionalEmail');


async function withdrawalQuote(amount, beneficiary) {
  return sponsored.quote(amount,beneficiary.method,null,beneficiary.phone);
}

function publicWithdrawal(row) {
  const {pricing_snapshot,request_key,...withdrawal}=row.toJSON();
  return withdrawal;
}

// ==================== 1. DEMANDER UN RETRAIT ====================
exports.requestWithdrawal = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
    const { integer, normalizePhone } = require('../services/kpayAmounts');
    const amount = integer(req.body.amount);
    if (amount < 1) return res.status(400).json({ error: 'Montant de retrait invalide.' });
    if (['destination_phone','destination_account','destination_name','bank_name'].some(key => req.body[key] !== undefined)) return res.status(400).json({ error: 'Choisissez un bénéficiaire enregistré ; les coordonnées libres ne sont plus acceptées.' });
    // A replay returns the same reservation without requiring a new tariff lookup.
    const requestId=req.body.authorization_id||req.body.request_id;
    const existing = await Withdrawal.findOne({where:{request_key:requestId}});
    if(existing){
      if(existing.organizer_id!==req.user.id||existing.amount_fcfa!==amount||existing.beneficiary_id!==req.body.beneficiary_id||(existing.event_id||null)!==(req.body.event_id||null)) throw Object.assign(new Error('Cette référence correspond à une autre demande.'),{status:409});
      const user=await User.findByPk(req.user.id);return res.json({message:'Demande déjà enregistrée',withdrawal:publicWithdrawal(existing),new_balance:user.balance_fcfa});
    }
    require('../services/securityMonitoring').record('withdrawal_attempt',{userId:req.user.id,ip:req.ip,route:'withdrawals/request'}).catch(()=>{});
    const selected=await WithdrawalBeneficiary.findOne({where:{id:req.body.beneficiary_id,user_id:req.user.id,deleted_at:null}});
    if(!selected?.verified_at)throw Object.assign(new Error('Sélectionnez un bénéficiaire validé par email.'),{status:400});
    const quote=await withdrawalQuote(amount,selected);
    if((quote.policy===sponsored.POLICY || req.body.expected_policy!==undefined) && req.body.expected_policy!==quote.policy)throw Object.assign(new Error('La politique de retrait a changé. Vérifiez le nouveau devis.'),{status:409});
    if(!Number.isInteger(req.body.expected_fee)||!Number.isInteger(req.body.expected_net)||req.body.expected_fee!==quote.fee||req.body.expected_net!==quote.net)throw Object.assign(new Error('Le tarif a changé ou le récapitulatif manque. Vérifiez le montant reçu avant de confirmer.'),{status:409});
    const result = await sequelize.transaction(async transaction => {
      const user = await User.findByPk(req.user.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user?.is_verified) throw Object.assign(new Error('Compte non vérifié'), { status: 403 });
      const previous = await Withdrawal.findOne({ where: { request_key: requestId }, transaction });
      if (previous) {
        if (previous.organizer_id !== user.id || previous.amount_fcfa !== amount || previous.beneficiary_id !== req.body.beneficiary_id || (previous.event_id || null) !== (req.body.event_id || null)) throw Object.assign(new Error('Cette référence correspond à une autre demande.'), {status:409});
        return { withdrawal: previous, new_balance: user.balance_fcfa };
      }
      const beneficiary = await WithdrawalBeneficiary.findOne({ where: { id: req.body.beneficiary_id, user_id: user.id, deleted_at: null }, transaction, lock: transaction.LOCK.UPDATE });
      if (!beneficiary?.verified_at) throw Object.assign(new Error('Sélectionnez un bénéficiaire validé par email.'), {status:400});
      if(beneficiary.phone!==selected.phone||beneficiary.method!==selected.method||beneficiary.full_name!==selected.full_name||new Date(beneficiary.verified_at).getTime()!==new Date(selected.verified_at).getTime())throw Object.assign(new Error('Bénéficiaire modifié. Actualisez.'),{status:409});
      const method = beneficiary.method, phone = beneficiary.phone;
      if (!['mtn_momo','orange_money'].includes(method)) throw Object.assign(new Error('Moyen de réception invalide.'), {status:400});
      const pending = await Withdrawal.findOne({ where: { organizer_id: user.id, status: { [Op.in]: ['pending', 'processing'] },[Op.and]:[sequelize.literal("coalesce(to_jsonb(\"Withdrawal\")->>'partner_id','') = ''")] }, transaction });
      if (pending) throw Object.assign(new Error('Vous avez déjà une demande en cours.'), { status: 409 });
      if (req.body.event_id) {
        const event = await Event.findOne({ where: { id: req.body.event_id, organizer_id: user.id }, transaction });
        if (!event) throw Object.assign(new Error('Événement non trouvé'), { status: 404 });
        if(!await campaignFunds.ready(transaction))throw Object.assign(new Error('Disponibilité isolée de cette campagne non activée.'),{status:503,code:'CAMPAIGN_FUNDS_UNAVAILABLE'});
      }
      if(await campaignFunds.available(user.id,req.body.event_id||null,transaction)<amount)
        throw Object.assign(new Error('Fonds disponibles insuffisants pour cette source.'),{status:409,code:'WITHDRAWAL_SOURCE_INSUFFICIENT'});
      const settings=await review.policy(transaction);
      const processing_mode=review.mode(settings,amount);
      const binding={actor_id:user.id,actor_kind:'organizer',actor_email:user.email.trim().toLowerCase(),organizer_id:user.id,amount,beneficiary_id:beneficiary.id,
        event_id:req.body.event_id||null,method,phone,full_name:beneficiary.full_name,beneficiary_verified_at:new Date(beneficiary.verified_at).toISOString(),
        fee:quote.fee,net:quote.net,fee_policy:quote.policy,pricing_snapshot:quote};
      await authorization.consume(req.body.authorization_id,req.body.otp_code,binding,transaction);
      const withdrawal = await Withdrawal.create({ organizer_id: user.id, event_id: req.body.event_id || null,
        processing_mode,fee_policy:quote.policy,fee_fcfa:quote.fee,net_fcfa:quote.net,pricing_snapshot:quote,
        beneficiary_verified_at: beneficiary.verified_at,
        beneficiary_id: beneficiary.id, request_key: req.body.authorization_id, destination_name: beneficiary.full_name,
        amount_fcfa: amount, method, destination_phone: phone, status: 'pending' }, { transaction });
      const newBalance = await postWithdrawal(withdrawal, 'reserve', 'request', transaction);
      if(processing_mode==='manual'&&settings.email_notifications)await review.enqueue(withdrawal.id,transaction);
      return { withdrawal, new_balance: newBalance };
    });
    return res.status(201).json({ message: 'Demande de retrait enregistrée', ...result, withdrawal:publicWithdrawal(result.withdrawal) });
  } catch (error) { return res.status(error.status || 500).json({ error: error.status ? error.message : 'Demande non enregistrée',...(error.code?{code:error.code}:{}) }); }
};

exports.requestWithdrawalOtp=async(req,res)=>{
 try{
  const {integer}=require('../services/kpayAmounts'),amount=integer(req.body.amount),beneficiaryId=req.body.beneficiary_id;
  if(amount<1||typeof beneficiaryId!=='string')throw Object.assign(new Error('Montant ou bénéficiaire invalide.'),{status:400});
  const user=await User.findByPk(req.user.id);
  if(!user?.is_verified||!user.email)throw Object.assign(new Error('Un compte vérifié avec email est nécessaire.'),{status:403});
  const beneficiary=await WithdrawalBeneficiary.findOne({where:{id:beneficiaryId,user_id:user.id,deleted_at:null}});
  if(!beneficiary?.verified_at)throw Object.assign(new Error('Bénéficiaire non validé.'),{status:400});
  if(user.balance_fcfa<amount)throw Object.assign(new Error('Solde insuffisant.'),{status:409});
  const limits=await sponsored.limits(beneficiary.method);if(amount<limits.minimum||amount>limits.maximum)throw Object.assign(new Error('Montant hors des limites effectives du prestataire.'),{status:422});
  if(await Withdrawal.count({where:{organizer_id:user.id,status:{[Op.in]:['pending','processing']}}}))throw Object.assign(new Error('Une demande de retrait est déjà en cours.'),{status:409});
  if(req.body.event_id){const event=await Event.findOne({where:{id:req.body.event_id,organizer_id:user.id},attributes:['id']});if(!event)throw Object.assign(new Error('Campagne non trouvée.'),{status:404});
    if(!await campaignFunds.ready())throw Object.assign(new Error('Disponibilité isolée de cette campagne non activée.'),{status:503,code:'CAMPAIGN_FUNDS_UNAVAILABLE'});}
  if(await campaignFunds.available(user.id,req.body.event_id||null)<amount)throw Object.assign(new Error('Fonds disponibles insuffisants pour cette source.'),{status:409,code:'WITHDRAWAL_SOURCE_INSUFFICIENT'});
  const quote=await withdrawalQuote(amount,beneficiary);
  if(req.body.expected_fee!==quote.fee||req.body.expected_net!==quote.net||req.body.expected_policy!==quote.policy)
    throw Object.assign(new Error('Le récapitulatif a changé. Actualisez avant de confirmer.'),{status:409});
  const binding={actor_id:user.id,actor_kind:'organizer',actor_email:user.email.trim().toLowerCase(),organizer_id:user.id,amount,beneficiary_id:beneficiary.id,event_id:req.body.event_id||null,
   method:beneficiary.method,phone:beneficiary.phone,full_name:beneficiary.full_name,beneficiary_verified_at:new Date(beneficiary.verified_at).toISOString(),
   fee:quote.fee,net:quote.net,fee_policy:quote.policy,pricing_snapshot:quote};
  const challenge=await authorization.issue(binding);
  try{await authorization.sendChallenge(challenge,user,{language:emailLanguage(req)});}catch(error){await authorization.discard(challenge.id);throw error;}
  res.set('Cache-Control','no-store').json({authorization_id:challenge.id,expires_in:600,retry_after:30,amount,fee:quote.fee,net:quote.net,
    processing_mode:review.mode(await review.policy(),amount)});
 }catch(error){res.status(error.status||503).json({error:error.status?error.message:'Envoi du code temporairement indisponible.',code:error.code||'WITHDRAWAL_OTP_UNAVAILABLE'});}
};

exports.getAvailableFunds=async(req,res)=>{try{
 const funds=await campaignFunds.positions(req.user.id);
 res.set('Cache-Control','no-store').json(funds);
}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Disponibilités indisponibles.',code:error.code||'WITHDRAWAL_FUNDS_UNAVAILABLE'});}};

// ==================== 2. HISTORIQUE DES RETRAITS ====================
exports.getMyWithdrawals = async (req, res) => {
  try {
    const { page = 1, limit = 20, status } = req.query;
    const offset = (page - 1) * parseInt(limit);

    const where = { organizer_id: req.user.id, [Op.and]:[sequelize.literal("coalesce(to_jsonb(\"Withdrawal\")->>'partner_id','') = ''")] };
    if (status) where.status = status;

    const withdrawals = await Withdrawal.findAndCountAll({
      where,
      include: [{
        model: Event,
        as: 'event',            // ✅ alias obligatoire
        attributes: ['id', 'title', 'slug'],
        required: false         // ✅ LEFT JOIN — retrait global sans event_id
      }],
      order: [['requested_at', 'DESC']],
      limit: parseInt(limit),
      offset
    });

    // ✅ COUNT corrigé
    const stats = await Withdrawal.findAll({
      where: { organizer_id: req.user.id, [Op.and]:[sequelize.literal("coalesce(to_jsonb(\"Withdrawal\")->>'partner_id','') = ''") ]},
      attributes: [
        'status',
        [sequelize.fn('COUNT', sequelize.col('Withdrawal.id')), 'count'],
        [sequelize.fn('SUM', sequelize.col('amount_fcfa')), 'total']
      ],
      group: ['status'],
      raw: true
    });

    const decisions=await review.decisions(withdrawals.rows.map(row=>row.id));
    const operations=withdrawals.rows.length?await KpayOperation.findAll({where:{kind:'PAYOUT',domain_id:{[Op.in]:withdrawals.rows.map(row=>row.id)}},attributes:['domain_id','status','error_code'],raw:true}):[];
    const operationByWithdrawal=new Map(operations.map(row=>[row.domain_id,row]));
    res.json({
      withdrawals: withdrawals.rows.map(row=>{const operation=operationByWithdrawal.get(row.id);return {...publicWithdrawal(row),review_decision:decisions.get(row.id)||null,
        technical_block_code:row.technical_block_code||operation?.error_code||null,provider_status:operation?.status||null};}),
      pagination: {
        total: withdrawals.count,
        page: parseInt(page),
        totalPages: Math.ceil(withdrawals.count / parseInt(limit)),
        limit: parseInt(limit)
      },
      stats: stats.reduce((acc, s) => {
        acc[s.status] = {
          count: parseInt(s.count),
          total: parseInt(s.total || 0)
        };
        return acc;
      }, {})
    });

  } catch (error) {
    console.error('Erreur getMyWithdrawals:', error.message);
    res.status(500).json({ error: error.message });
  }
};


// ==================== 3. DÉTAIL D'UN RETRAIT ====================
exports.getWithdrawalDetails = async (req, res) => {
  try {
    const { id } = req.params;

    const withdrawal = await Withdrawal.findOne({
      where: { id, organizer_id: req.user.id, [Op.and]:[sequelize.literal("coalesce(to_jsonb(\"Withdrawal\")->>'partner_id','') = ''")] },
      include: [{
        model: Event,
        as: 'event',            // ✅ alias obligatoire
        attributes: ['id', 'title', 'slug'],
        required: false
      }]
    });

    if (!withdrawal) {
      return res.status(404).json({ error: 'Demande non trouvée' });
    }

    const decisions=await review.decisions([withdrawal.id]);
    res.json({ withdrawal:{...publicWithdrawal(withdrawal),review_decision:decisions.get(withdrawal.id)||null} });

  } catch (error) {
    console.error('Erreur getWithdrawalDetails:', error.message);
    res.status(500).json({ error: error.message });
  }
};


// ==================== 4. ANNULER UNE DEMANDE ====================
exports.cancelWithdrawal = async (req, res) => {
  try {
    const result = await sequelize.transaction(async transaction => {
      const where = { id: req.params.id, organizer_id: req.user.id, [Op.and]:[sequelize.literal("coalesce(to_jsonb(\"Withdrawal\")->>'partner_id','') = ''")] };
      const snapshot = await Withdrawal.findOne({ where, transaction });
      let operation;
      if (snapshot?.status === 'processing' && !['recipient_pays_v2', sponsored.POLICY].includes(snapshot.fee_policy)) {
        // Dispatch locks the operation before the withdrawal.
        operation = await KpayOperation.findOne({
          where: { kind: 'PAYOUT', domain_id: snapshot.id }, transaction, lock: transaction.LOCK.UPDATE
        });
      }
      await User.findByPk(req.user.id, { transaction, lock: transaction.LOCK.UPDATE });
      // Without the operation lock, do not wait on a withdrawal already claimed for dispatch.
      const withdrawal = await Withdrawal.findOne({
        where: { ...where, status: operation ? 'processing' : 'pending' },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      const unsentHistorical = withdrawal?.status === 'processing' && !['recipient_pays_v2', sponsored.POLICY].includes(withdrawal.fee_policy) &&
        operation?.status === 'CREATED' && !operation.started_at && !operation.provider_id && !operation.last_event;
      if (withdrawal?.status !== 'pending' && !unsentHistorical) throw Object.assign(new Error('Demande déjà traitée ou introuvable'), { status: 409 });
      if (unsentHistorical) await operation.update({ status: 'CANCELLED', completed_at: new Date() }, { transaction });
      const newBalance = await postWithdrawal(withdrawal, 'release', 'organizer_cancel', transaction, unsentHistorical ? operation.id : null);
      await withdrawal.update({ status: 'cancelled', completed_at: new Date() }, { transaction });
      return { new_balance: newBalance };
    });
    return res.json({ message: 'Demande annulée', ...result });
  } catch (error) { return res.status(error.status || 500).json({ error: error.status ? error.message : 'Annulation indisponible' }); }
};

// ==================== 5. STATISTIQUES MENSUELLES ====================
exports.getWithdrawalStats = async (req, res) => {
  try {
    const stats = await Withdrawal.findAll({
      where: { organizer_id: req.user.id, [Op.and]:[sequelize.literal("coalesce(to_jsonb(\"Withdrawal\")->>'partner_id','') = ''")] },
      attributes: [
        [sequelize.fn('DATE_TRUNC', 'month', sequelize.col('requested_at')), 'month'],
        [sequelize.fn('COUNT', sequelize.col('Withdrawal.id')), 'count'], // ✅ COUNT corrigé
        [sequelize.fn('SUM', sequelize.col('amount_fcfa')), 'total']
      ],
      group: [sequelize.fn('DATE_TRUNC', 'month', sequelize.col('requested_at'))],
      order: [[sequelize.fn('DATE_TRUNC', 'month', sequelize.col('requested_at')), 'DESC']],
      limit: 12,
      raw: true
    });

    res.json({
      monthly_stats: stats.map(s => ({
        month: s.month,
        count: parseInt(s.count),
        total: parseInt(s.total || 0)
      }))
    });

  } catch (error) {
    console.error('Erreur getWithdrawalStats:', error.message);
    res.status(500).json({ error: error.message });
  }
};


// Read-only tariff preview; never reserves funds or initiates a transfer.
exports.quoteWithdrawal = async (req,res) => {
 try {
  const {integer}=require('../services/kpayAmounts');const amount=integer(req.body.amount);
  if(typeof req.body.beneficiary_id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(req.body.beneficiary_id))throw Object.assign(new Error('Bénéficiaire invalide'),{status:400});
  const beneficiary=await WithdrawalBeneficiary.findOne({where:{id:req.body.beneficiary_id,user_id:req.user.id,deleted_at:null}});
  if(!beneficiary?.verified_at)throw Object.assign(new Error('Bénéficiaire non validé'),{status:400});
  const quote=await withdrawalQuote(amount,beneficiary);
  res.set('Cache-Control','no-store').json({amount,fee:quote.fee,net:quote.net,rate:quote.rate,beneficiary_id:beneficiary.id,processing_mode:review.mode(await review.policy(),amount),fee_policy:quote.policy});
 }catch(error){
  const code=['PAYOUT_FEE_COVERAGE_INSUFFICIENT','PAYOUT_TREASURY_INSUFFICIENT'].includes(error.code)?error.code:error.status?'PAYOUT_QUOTE_REJECTED':'PAYOUT_QUOTE_UNAVAILABLE';
  if((error.status||503)>=500)console.warn('[withdrawals.quote]',{code,status:error.status||503});
  res.status(error.status||503).json({error:error.status?error.message:'Tarif de retrait temporairement indisponible',code});
 }
};

exports.getWithdrawalLimits=async(req,res)=>{
 try{
  const id=req.query.beneficiary_id;
  if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))throw Object.assign(new Error('Bénéficiaire invalide'),{status:400});
  const beneficiary=await WithdrawalBeneficiary.findOne({where:{id,user_id:req.user.id,deleted_at:null,verified_at:{[Op.ne]:null}}});
  if(!beneficiary)throw Object.assign(new Error('Bénéficiaire non validé'),{status:400});
  const limits=await sponsored.limits(beneficiary.method);
  res.set('Cache-Control','no-store').json({beneficiary_id:id,...limits});
 }catch(error){res.status(error.status||503).json({error:error.status?error.message:'Limites de retrait temporairement indisponibles'});}
};
