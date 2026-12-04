const crypto=require('node:crypto');
const db=require('../config/database');
const {User,Withdrawal,WithdrawalBeneficiary}=require('../models');
const authCode=require('../services/withdrawalAuthorization');
const sponsored=require('../services/sponsoredPayout');
const {postWithdrawal}=require('../services/withdrawalJournal');
const review=require('../services/withdrawalReview');
const campaignFunds=require('../services/campaignFunds');
const {emailLanguage}=require('../templates/transactionalEmail');
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await read(...args))[0];
const fail=(message,status=400,code='ADMIN_WITHDRAWAL_INVALID')=>Object.assign(new Error(message),{status,code});
const asQuote=async(amount,recipient)=>sponsored.quote(amount,recipient.method,null,recipient.phone);
async function allowed(id,transaction,permission='can_initiate'){const row=await one(`SELECT ${permission} AS allowed FROM admin_withdrawal_permissions WHERE admin_id=$1`,[id],transaction);if(!row?.allowed)throw fail('Permission spécifique de retrait administrateur requise.',403,'ADMIN_WITHDRAWAL_FORBIDDEN');}
function binding(admin,organizer,recipient,amount,eventId,reason,quote){return {actor_id:admin.id,actor_kind:'admin',actor_email:admin.email?.trim().toLowerCase(),organizer_id:organizer.id,amount,beneficiary_id:recipient.id,event_id:eventId||null,
 method:recipient.method,phone:recipient.phone,full_name:recipient.full_name,beneficiary_verified_at:new Date(recipient.verified_at).toISOString(),
 fee:quote.fee,net:quote.net,fee_policy:quote.policy,pricing_snapshot:quote,reason};}

exports.sendInitiationCode=async(req,res)=>{try{
 await allowed(req.user.id);
 if(!req.user.email)throw fail('Un email administrateur est nécessaire pour confirmer cette demande.',403);
 const amount=Number(req.body.amount),reason=String(req.body.reason||'').trim();
 if(!Number.isSafeInteger(amount)||amount<1||reason.length<10||reason.length>500)throw fail('Montant et motif valides requis.');
 const organizer=await User.findByPk(req.params.userId);
 if(!organizer||organizer.role!=='organizer'||!organizer.is_verified)throw fail('Organisateur vérifié introuvable.',404);
 const existing=await Withdrawal.findOne({where:{request_key:id}});
 if(existing){if(existing.organizer_id!==organizer.id||existing.amount_fcfa!==amount||existing.beneficiary_id!==req.body.beneficiary_id||existing.initiated_by!==req.user.id)throw fail('Cette référence correspond à une autre demande.',409);return res.json({message:'Demande déjà enregistrée.',withdrawal:existing});}
 const recipient=await WithdrawalBeneficiary.findOne({where:{id:req.body.beneficiary_id,user_id:organizer.id,deleted_at:null}});
 if(!recipient?.verified_at)throw fail('Choisissez un bénéficiaire vérifié de cet organisateur.');
 if(Number(organizer.balance_fcfa)<amount)throw fail('Solde organisateur insuffisant.',409,'WITHDRAWAL_BALANCE_INSUFFICIENT');
 if(await Withdrawal.count({where:{organizer_id:organizer.id,status:['pending','processing']}}))throw fail('Un retrait est déjà en cours pour cet organisateur.',409);
 const quote=await asQuote(amount,recipient);
 const eventId=req.body.event_id||null;
 if(eventId){const [event]=await read('SELECT id FROM events WHERE id=$1 AND organizer_id=$2',[eventId,organizer.id]);if(!event)throw fail('Campagne introuvable pour cet organisateur.',404);
   if(!await campaignFunds.ready())throw fail('Disponibilité isolée de cette campagne non activée.',503,'CAMPAIGN_FUNDS_UNAVAILABLE');}
 if(await campaignFunds.available(organizer.id,eventId)<amount)throw fail('Fonds disponibles insuffisants pour cette source.',409,'WITHDRAWAL_SOURCE_INSUFFICIENT');
 const limits=await sponsored.limits(recipient.method);if(amount<limits.minimum||amount>limits.maximum)throw fail('Montant hors des limites effectives du prestataire.',422);
 const challenge=await authCode.issue(binding(req.user,organizer,recipient,amount,eventId,reason,quote));
 try{await authCode.sendChallenge(challenge,req.user,{language:emailLanguage(req),kind:'adminWithdrawalAuthorization'});}catch(error){await authCode.discard(challenge.id);throw error;}
 res.set('Cache-Control','no-store').json({authorization_id:challenge.id,expires_in:600,retry_after:30,amount,fee:quote.fee,net:quote.net,organizer:{id:organizer.id,full_name:organizer.full_name}});
}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Envoi du code temporairement indisponible.',code:error.code||'ADMIN_WITHDRAWAL_UNAVAILABLE'});}};

exports.organizerBeneficiaries=async(req,res)=>{try{
 await allowed(req.user.id);
 const organizer=await User.findByPk(req.params.userId,{attributes:['id','role']});if(!organizer||organizer.role!=='organizer')throw fail('Organisateur introuvable.',404);
 const rows=await WithdrawalBeneficiary.findAll({where:{user_id:organizer.id,deleted_at:null,verified_at:{[require('sequelize').Op.ne]:null}},attributes:['id','full_name','phone','method','verified_at'],order:[['verified_at','DESC']]});
 res.set('Cache-Control','no-store').json({beneficiaries:rows});
}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Bénéficiaires indisponibles.',code:error.code||'ADMIN_WITHDRAWAL_UNAVAILABLE'});}};

exports.createForOrganizer=async(req,res)=>{try{
 await allowed(req.user.id);
 const amount=Number(req.body.amount),reason=String(req.body.reason||'').trim(),id=req.body.authorization_id;
 if(!Number.isSafeInteger(amount)||amount<1||reason.length<10||reason.length>500||typeof req.body.otp_code!=='string'||!/^\d{6}$/.test(req.body.otp_code))throw fail('Confirmation invalide.');
 const organizer=await User.findByPk(req.params.userId);
 if(!organizer||organizer.role!=='organizer'||!organizer.is_verified)throw fail('Organisateur vérifié introuvable.',404);
 const recipient=await WithdrawalBeneficiary.findOne({where:{id:req.body.beneficiary_id,user_id:organizer.id,deleted_at:null}});
 if(!recipient?.verified_at)throw fail('Le bénéficiaire n’est plus validé.',409);
  const quote=await asQuote(amount,recipient),eventId=req.body.event_id||null;
  const limits=await sponsored.limits(recipient.method);if(amount<limits.minimum||amount>limits.maximum)throw fail('Montant hors des limites effectives du prestataire.',422);
 const bound=binding(req.user,organizer,recipient,amount,eventId,reason,quote);
 const result=await db.transaction(async transaction=>{
  await allowed(req.user.id,transaction);
  const lockedOrganizer=await User.findByPk(organizer.id,{transaction,lock:transaction.LOCK.UPDATE});
  if(eventId){const [event]=await read('SELECT id FROM events WHERE id=$1 AND organizer_id=$2',[eventId,organizer.id],transaction);if(!event)throw fail('Campagne non trouvée pour cet organisateur.',404);}
  const prior=await Withdrawal.findOne({where:{request_key:id},transaction});
  if(prior){if(prior.organizer_id!==organizer.id||prior.amount_fcfa!==amount||prior.beneficiary_id!==recipient.id||prior.initiated_by!==req.user.id)throw fail('Cette référence correspond à une autre demande.',409);return prior;}
  const currentRecipient=await WithdrawalBeneficiary.findOne({where:{id:recipient.id,user_id:organizer.id,deleted_at:null},transaction,lock:transaction.LOCK.UPDATE});
  if(!currentRecipient?.verified_at||currentRecipient.phone!==recipient.phone||currentRecipient.full_name!==recipient.full_name||new Date(currentRecipient.verified_at).getTime()!==new Date(recipient.verified_at).getTime())throw fail('Bénéficiaire modifié. Actualisez.',409);
  if(Number(lockedOrganizer.balance_fcfa)<amount)throw fail('Solde organisateur insuffisant.',409,'WITHDRAWAL_BALANCE_INSUFFICIENT');
  if(await campaignFunds.available(organizer.id,eventId,transaction)<amount)throw fail('Fonds disponibles insuffisants pour cette source.',409,'WITHDRAWAL_SOURCE_INSUFFICIENT');
  if(await Withdrawal.count({where:{organizer_id:organizer.id,status:['pending','processing']},transaction}))throw fail('Un retrait est déjà en cours.',409);
  await authCode.consume(id,req.body.otp_code,bound,transaction);
  const settings=await review.policy(transaction);
  const withdrawal=await Withdrawal.create({organizer_id:organizer.id,event_id:eventId,processing_mode:'manual',fee_policy:quote.policy,
   fee_fcfa:quote.fee,net_fcfa:quote.net,pricing_snapshot:quote,beneficiary_verified_at:recipient.verified_at,beneficiary_id:recipient.id,
   request_key:id,destination_name:recipient.full_name,amount_fcfa:amount,method:recipient.method,destination_phone:recipient.phone,
   status:'pending',initiated_by:req.user.id,initiated_reason:reason},{transaction});
  await postWithdrawal(withdrawal,'reserve','admin_initiated',transaction);
  await read(`INSERT INTO withdrawal_admin_audit(withdrawal_id,actor_id,action,reason,metadata) VALUES($1,$2,'admin_initiated',$3,$4::jsonb)`,
   [withdrawal.id,req.user.id,reason,JSON.stringify({amount_fcfa:amount,beneficiary_id:recipient.id})],transaction);
  if(settings.email_notifications)await review.enqueue(withdrawal.id,transaction);
  return withdrawal;
 });
 await require('../services/email').sendTransactionalEmail(organizer.email,{subject:'VoteNow — demande de retrait initiée par l’administration',
  textContent:`Une demande de retrait de ${amount.toLocaleString('fr-FR')} FCFA a été initiée pour votre compte. Motif : ${reason}. Consultez votre espace Retraits pour son statut.`},organizer.full_name)
  .catch(()=>console.warn('[withdrawal.admin-notice]',{withdrawalId:result.id,code:'EMAIL_UNAVAILABLE'}));
 res.status(201).json({message:'Demande créée et fonds réservés. Une autre personne habilitée doit l’approuver.',withdrawal:result});
}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Demande administrative indisponible.',code:error.code||'ADMIN_WITHDRAWAL_UNAVAILABLE'});}};

exports.proposeManualSettlement=async(req,res)=>{try{
 await allowed(req.user.id,null,'can_manual_settle');
 const amount=Number(req.body.amount_fcfa),method=req.body.method,reference=String(req.body.external_reference||'').trim(),evidence=String(req.body.evidence_ref||'').trim(),reason=String(req.body.reason||'').trim();
 if(!Number.isSafeInteger(amount)||!['cash','bank_transfer','external_mobile_money'].includes(method)||reference.length<4||evidence.length<4||reason.length<10||reason.length>500)throw fail('Montant réglé, mode, référence, justificatif et motif sont requis.');
 const withdrawal=await Withdrawal.findByPk(req.params.withdrawalId);if(!withdrawal||!['pending','processing'].includes(withdrawal.status))throw fail('Retrait non réglable dans son état actuel.',409);
 if(amount!==withdrawal.net_fcfa)throw fail('Le montant réglé doit correspondre exactement au net dû. Les écarts doivent être rapprochés avant clôture.',409,'MANUAL_SETTLEMENT_AMOUNT_MISMATCH');
 const result=await db.transaction(async transaction=>{
  const op=await require('../models').KpayOperation.findOne({where:{kind:'PAYOUT',domain_id:withdrawal.id},transaction,lock:transaction.LOCK.UPDATE});
  if(op&&(op.status!=='CREATED'||op.started_at||op.provider_id||op.provider_reference||op.last_event))throw fail('Un transfert électronique a été engagé ou son résultat est incertain. Rapprochez-le avant tout règlement manuel.',409,'PAYOUT_EXTERNAL_STATE_UNCERTAIN');
  const current=await Withdrawal.findByPk(withdrawal.id,{transaction,lock:transaction.LOCK.UPDATE});
  if(!current||!['pending','processing'].includes(current.status))throw fail('Retrait déjà traité.',409);
  const latestOp=await require('../models').KpayOperation.findOne({where:{kind:'PAYOUT',domain_id:current.id},transaction,lock:transaction.LOCK.UPDATE});
  if(latestOp&&(latestOp.status!=='CREATED'||latestOp.started_at||latestOp.provider_id||latestOp.provider_reference||latestOp.last_event))throw fail('Un transfert électronique a été engagé ou son résultat est incertain. Rapprochez-le avant tout règlement manuel.',409,'PAYOUT_EXTERNAL_STATE_UNCERTAIN');
  const exists=await one("SELECT id FROM withdrawal_manual_settlements WHERE withdrawal_id=$1 AND status='pending' FOR UPDATE",[current.id],transaction);
  if(exists)throw fail('Un règlement manuel attend déjà une validation.',409);
  const id=crypto.randomUUID();
  const [settlement]=await read(`INSERT INTO withdrawal_manual_settlements(id,withdrawal_id,amount_fcfa,method,external_reference,evidence_ref,reason,proposed_by)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[id,current.id,amount,method,reference,evidence,reason,req.user.id],transaction);
  await read(`INSERT INTO withdrawal_admin_audit(withdrawal_id,actor_id,action,reason,metadata) VALUES($1,$2,'manual_settlement_proposed',$3,$4::jsonb)`,
   [current.id,req.user.id,reason,JSON.stringify({settlement_id:id,method,amount_fcfa:amount,external_reference:reference,evidence_ref:evidence})],transaction);
  return settlement;
 });
 res.status(201).json({message:'Règlement soumis à la validation d’un autre administrateur.',settlement:result});
}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Règlement manuel indisponible.',code:error.code||'MANUAL_SETTLEMENT_UNAVAILABLE'});}};

exports.confirmManualSettlement=async(req,res)=>{try{
 await allowed(req.user.id,null,'can_manual_settle');
 const action=req.body.action,reason=String(req.body.reason||'').trim();
 if(!['confirm','reject'].includes(action)||(action==='reject'&&(reason.length<10||reason.length>500)))throw fail('Action et motif de décision valides requis.');
 const [snapshot]=await read('SELECT * FROM withdrawal_manual_settlements WHERE id=$1',[req.params.settlementId]);if(!snapshot)throw fail('Règlement manuel introuvable.',404);
 const result=await db.transaction(async transaction=>{
  const op=await require('../models').KpayOperation.findOne({where:{kind:'PAYOUT',domain_id:snapshot.withdrawal_id},transaction,lock:transaction.LOCK.UPDATE});
  const withdrawal=await Withdrawal.findByPk(snapshot.withdrawal_id,{transaction,lock:transaction.LOCK.UPDATE});
  const settlement=await one('SELECT * FROM withdrawal_manual_settlements WHERE id=$1 FOR UPDATE',[snapshot.id],transaction);
  if(!settlement||settlement.status!=='pending'||settlement.proposed_by===req.user.id)throw fail('Une validation par un autre administrateur est requise.',409);
  if(!withdrawal||withdrawal.status!=='processing'&&withdrawal.status!=='pending')throw fail('Retrait non disponible.',409);
  if(op&&(op.status!=='CREATED'||op.started_at||op.provider_id||op.provider_reference||op.last_event))throw fail('État prestataire incertain. Aucun règlement manuel effectué.',409,'PAYOUT_EXTERNAL_STATE_UNCERTAIN');
  if(action==='reject'){
   await read("UPDATE withdrawal_manual_settlements SET status='rejected',confirmed_by=$2,confirmed_at=clock_timestamp() WHERE id=$1",[settlement.id,req.user.id],transaction);
   await read(`INSERT INTO withdrawal_admin_audit(withdrawal_id,actor_id,action,reason,metadata) VALUES($1,$2,'manual_settlement_rejected',$3,jsonb_build_object('settlement_id',$4))`,[withdrawal.id,req.user.id,reason,settlement.id],transaction);
   return {settled:false};
  }
  if(Number(settlement.amount_fcfa)!==Number(withdrawal.net_fcfa))throw fail('Le montant ne correspond plus au montant net attendu.',409);
  if(op)await op.update({status:'CANCELLED',completed_at:new Date(),error_code:'MANUAL_SETTLEMENT_CONFIRMED'},{transaction});
  await postWithdrawal(withdrawal,'settle','admin_manual_settlement',transaction,null,'release');
  await withdrawal.update({status:'done',completed_at:new Date(),processed_by:req.user.id,processed_at:new Date(),transaction_ref:settlement.external_reference},{transaction});
  await read("UPDATE withdrawal_manual_settlements SET status='settled',confirmed_by=$2,confirmed_at=clock_timestamp() WHERE id=$1",[settlement.id,req.user.id],transaction);
  await read(`INSERT INTO withdrawal_admin_audit(withdrawal_id,actor_id,action,reason,metadata) VALUES($1,$2,'manual_settlement_confirmed',$3,jsonb_build_object('settlement_id',$4))`,[withdrawal.id,req.user.id,reason||settlement.reason,settlement.id],transaction);
  return {settled:true,withdrawal};
 });
 if(result.settled){
  const row=await Withdrawal.findByPk(snapshot.withdrawal_id),organizer=await User.findByPk(row.organizer_id);
  if(organizer?.email)await require('../services/email').sendTransactionalEmail(organizer.email,{subject:'VoteNow — retrait réglé',
   textContent:`Votre retrait de ${Number(result.withdrawal.amount_fcfa).toLocaleString('fr-FR')} FCFA a été réglé manuellement hors intégration de paiement. Référence : ${snapshot.external_reference}.`},organizer.full_name)
    .catch(()=>console.warn('[withdrawal.manual-notice]',{withdrawalId:snapshot.withdrawal_id,code:'EMAIL_UNAVAILABLE'}));
 }
 res.json({message:result.settled?'Règlement manuel rapproché et retrait clôturé.':'Proposition rejetée ; le retrait reste réservé.',...result});
}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Confirmation manuelle indisponible.',code:error.code||'MANUAL_SETTLEMENT_UNAVAILABLE'});}};
