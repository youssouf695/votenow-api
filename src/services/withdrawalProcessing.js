const {Withdrawal,User,KpayOperation}=require('../models');
const sequelize=require('../config/database');
const {postWithdrawal}=require('./withdrawalJournal');
const review=require('./withdrawalReview');
const {isPlatform}=require('./withdrawalScope');
const {payoutQuote,dispatch,hash,failure}=require('./kpayOperations');
const {normalizePhone}=require('./kpayAmounts');
const {getConfig}=require('../config/kpay');

async function view(row){
 const history=await review.decisions([row.id],true);
 return {...row.toJSON(),review_decision:history.get(row.id)||null};
}
// platformActor : seul le service des gains de VoteNow peut agir sur ses propres retraits.
async function processWithdrawal(withdrawalId,action,actor,rejection_reason,{platformActor=false}={}){
 if(!actor&&action!=='approve')throw failure('Action administrative requise.',403);
    if (!['approve', 'reject'].includes(action)) throw failure('Action invalide');
    const snapshot = await Withdrawal.findByPk(withdrawalId);
    if (!snapshot) throw failure('Demande introuvable', 404);
    const platform=await isPlatform(snapshot.id);
    if (platform ? Boolean(actor)&&!platformActor : platformActor) throw failure('Demande introuvable', 404);
    if (platform&&action==='approve') await require('./platformEarnings').assertCovered();
    if (!actor && snapshot.processing_mode!=='automatic') throw failure('Validation administrative requise.',409);
    if(action==='approve'&&snapshot.initiated_by&&snapshot.initiated_by===actor?.id)
      throw Object.assign(failure('Un autre administrateur doit approuver le retrait initié par vous.',403),{code:'WITHDRAWAL_SECOND_REVIEW_REQUIRED'});
    if(await sequelize.query("SELECT 1 FROM withdrawal_manual_settlements WHERE withdrawal_id=:id AND status='pending' LIMIT 1",
      {replacements:{id:snapshot.id},type:sequelize.QueryTypes.SELECT,logging:false}).then(rows=>rows.length))
      throw Object.assign(failure('Un règlement manuel attend une validation indépendante.',409),{code:'MANUAL_SETTLEMENT_PENDING'});
    if(action==='approve'&&!platform&&(await sequelize.query(`SELECT CASE WHEN :event::uuid IS NOT NULL THEN vn_campaign_frozen(:event::uuid)
       ELSE vn_frozen_unallocated(:owner)>0 AND vn_unfrozen_global(:owner)<0 END
       AND NOT EXISTS(SELECT 1 FROM withdrawals w WHERE w.id=:id AND to_jsonb(w)->>'partner_id' IS NOT NULL) AS frozen`,
      {replacements:{id:snapshot.id,event:snapshot.event_id||null,owner:snapshot.organizer_id},type:sequelize.QueryTypes.SELECT,logging:false}))[0]?.frozen)
      throw Object.assign(failure('Campagne désactivée : l’argent est gelé jusqu’à la décision.',409),{code:'CAMPAIGN_FUNDS_FROZEN'});
    if (action === 'approve' && snapshot.status === 'processing') {
      const operation = await KpayOperation.findOne({ where: { kind: 'PAYOUT', domain_id: snapshot.id } });
      if (!operation) throw failure('Opération prestataire introuvable pour ce retrait.', 409);
      if (operation.status === 'CREATED') await dispatch(operation.id);
      const withdrawal = await Withdrawal.findByPk(snapshot.id);
      return { message: withdrawal.status === 'done' ? 'Retrait confirmé.' : withdrawal.status === 'rejected' ? 'Transfert refusé. Montant restitué.' : 'Transfert déjà en cours de vérification.', withdrawal:await view(withdrawal) };
    }
    const rejectUnsent=action==='reject'&&snapshot.status==='processing'&&Boolean(snapshot.processing_mode);
    if (snapshot.status !== 'pending'&&!rejectUnsent) throw failure('Demande déjà traitée', 409);
    const quote = action === 'approve' ? await payoutQuote(snapshot) : null;
    const environment = action === 'approve' ? (quote.environment || getConfig().mode) : null;
    const operationId = await sequelize.transaction(async transaction => {
      const lock = { transaction, lock: transaction.LOCK.UPDATE };
      let unsentOperation;
      if(rejectUnsent){
        unsentOperation=await KpayOperation.findOne({where:{kind:'PAYOUT',domain_id:snapshot.id},...lock});
        if(unsentOperation?.status!=='CREATED'||unsentOperation.started_at||unsentOperation.provider_id||unsentOperation.last_event)
          throw failure('Un envoi existe déjà. Vérifiez le retrait auprès du prestataire.',409);
      }
      if (action === 'reject') {
        // Match organizer cancellation: lock the balance owner before the pending withdrawal.
        await User.findByPk(snapshot.organizer_id, lock);
      }
      const withdrawal = action === 'reject'
        ? await Withdrawal.findOne({ where: { id: snapshot.id, organizer_id: snapshot.organizer_id, status: rejectUnsent?'processing':'pending' }, ...lock })
        : await Withdrawal.findByPk(snapshot.id, lock);
      if (withdrawal?.status !== (rejectUnsent?'processing':'pending')) throw failure('Demande déjà traitée', 409);
      const manualPending=await sequelize.query("SELECT 1 FROM withdrawal_manual_settlements WHERE withdrawal_id=:id AND status='pending' LIMIT 1",
        {replacements:{id:snapshot.id},transaction,type:sequelize.QueryTypes.SELECT,logging:false});
      if(manualPending.length)throw Object.assign(failure('Un règlement manuel attend une validation indépendante.',409),{code:'MANUAL_SETTLEMENT_PENDING'});
      if (withdrawal.amount_fcfa !== snapshot.amount_fcfa || withdrawal.method !== snapshot.method || withdrawal.destination_phone !== snapshot.destination_phone) throw failure('Demande modifiée. Actualisez.', 409);
      if (action === 'reject') {
        if(unsentOperation)await unsentOperation.update({status:'CANCELLED',completed_at:new Date()},{transaction});
        await postWithdrawal(withdrawal, 'release', 'admin_reject', transaction);
        await withdrawal.update({ status: 'rejected', processed_by: actor?.id ?? null, processed_at: new Date(), rejection_reason: rejection_reason || 'Demande rejetée par l’administrateur' }, { transaction });
        await review.record(withdrawal.id,actor.id,'rejected',withdrawal.rejection_reason,transaction);
        return null;
      }
      const externalId = quote.provider_selection?.provider_code==='campay' ? require('node:crypto').randomUUID() : `vn-w-${withdrawal.id}`;
      const phone = normalizePhone(withdrawal.destination_phone);
      const provider = quote.network || { mtn_momo: 'MTN_MOMO_CMR', orange_money: 'ORANGE_CMR' }[withdrawal.method];
      const operation = await KpayOperation.create({ kind: 'PAYOUT', domain_id: withdrawal.id, request_key: withdrawal.id,
        external_id: externalId, fingerprint: hash([withdrawal.id, withdrawal.amount_fcfa, phone, provider]),
        environment, status: 'CREATED', expected_amount: quote.gross, target_net: quote.policy === 'votenow_pays_v1' ? quote.net : withdrawal.amount_fcfa, pricing_snapshot: quote,
        request_payload: { amount: quote.gross, provider, phoneNumber: phone, sourceCountry: 'CMR', externalId,
          description: 'Reversement VoteNow', metadata: { withdrawalId: withdrawal.id } },
      }, { transaction });
      await withdrawal.update({ status: 'processing', processed_by: actor?.id ?? null, processed_at: new Date(),technical_block_code:null }, { transaction });
      if(actor)await review.record(withdrawal.id,actor.id,'approved',null,transaction);
      return operation.id;
    });
    if (operationId) await dispatch(operationId);
    const withdrawal = await Withdrawal.findByPk(snapshot.id);
    return { message: action === 'reject' ? 'Demande rejetée. Montant restitué.' : withdrawal.status === 'done' ? 'Retrait confirmé.' : withdrawal.status === 'rejected' ? 'Transfert refusé. Montant restitué.' : 'Demande transmise. Confirmation en attente.', withdrawal:await view(withdrawal) };

}

async function sweep(){
 const rows=await sequelize.query(`WITH next AS (
   SELECT w.id FROM withdrawals w WHERE w.processing_mode='automatic' AND
     (w.status='pending' OR (w.status='processing' AND EXISTS (
       SELECT 1 FROM kpay_operations o WHERE o.domain_id=w.id AND o.kind='PAYOUT' AND o.status='CREATED')))
   AND NOT EXISTS(SELECT 1 FROM withdrawal_manual_settlements m WHERE m.withdrawal_id=w.id AND m.status='pending')
   AND (w.processing_attempted_at IS NULL OR w.processing_attempted_at<clock_timestamp()-interval '25 seconds')
   ORDER BY w.processing_attempted_at NULLS FIRST,w.requested_at,w.id LIMIT 5 FOR UPDATE SKIP LOCKED
  ) UPDATE withdrawals w SET processing_attempted_at=clock_timestamp() FROM next WHERE w.id=next.id RETURNING w.id`,
  {type:sequelize.QueryTypes.SELECT,logging:false});
 for(const row of rows){
  try{await processWithdrawal(row.id,'approve',null);}
  catch(error){
   const code=error.preSendCode||error.code||error.original?.code||'PROCESSING_FAILED';
   await Withdrawal.update({technical_block_code:/^[A-Z0-9_]{1,64}$/.test(code)?code:'PROCESSING_FAILED'},
    {where:{id:row.id,status:{[require('sequelize').Op.in]:['pending','processing']}}}).catch(()=>{});
   if(['PAYOUT_TREASURY_INSUFFICIENT','PAYOUT_FEE_COVERAGE_INSUFFICIENT'].includes(code)){
    try{if((await review.policy()).email_notifications)await review.enqueue(row.id);}catch{}
   }
   console.warn('[withdrawal.automatic]',{withdrawalId:row.id,status:error.status||500,code});
  }
 }
}
module.exports={processWithdrawal,sweep};
