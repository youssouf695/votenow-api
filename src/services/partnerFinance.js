const db=require('../config/database');
const {WithdrawalBeneficiary,PartnerCommissionEntry}=require('../models');
const {monotonicFactory}=require('ulid');
const {randomUUID}=require('node:crypto');
const authorization=require('./withdrawalAuthorization');
const sponsored=require('./sponsoredPayout');
const review=require('./withdrawalReview');
const {postWithdrawal}=require('./withdrawalJournal');
const id=monotonicFactory();
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await read(...args))[0];
const fail=(message,status=400,code='PARTNER_WITHDRAWAL_INVALID')=>Object.assign(new Error(message),{status,code});
async function ensureReady(){const row=await one("SELECT to_regclass('partner_commission_entries') IS NOT NULL AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='withdrawals' AND column_name='partner_id') AS ready");if(!row?.ready)throw fail('La migration des commissions partenaires doit être appliquée après livraison du backend compatible.',503,'PARTNER_FINANCE_MIGRATION_REQUIRED');}
function withdrawalView(row){const value=row?.toJSON?row.toJSON():row;if(!value)return value;const {organizer_id,partner_id,request_key,...safe}=value;return {...safe,id:value.public_id};}
async function partnerWithdrawal(id,transaction){return one(`SELECT to_jsonb(w) AS value FROM withdrawals w WHERE w.id=$1`,[id],transaction).then(row=>row?.value||null);}
async function active(userId,transaction){
 const p=await one(`SELECT p.* FROM partners p JOIN partner_agreements a ON a.id=p.agreement_id AND a.status='signed'
  WHERE p.user_id=$1 AND p.status='active'`,[userId],transaction);
 if(!p)throw fail('Un compte partenaire actif avec convention signée est requis.',403,'PARTNER_NOT_ACTIVE');return p;
}
async function balance(partnerId,transaction){
 const row=await one(`SELECT coalesce(sum(amount_fcfa) FILTER(WHERE kind='accrual'),0)::bigint
  -coalesce(sum(amount_fcfa) FILTER(WHERE kind='reserve'),0)::bigint
  +coalesce(sum(amount_fcfa) FILTER(WHERE kind='release'),0)::bigint AS available,
  coalesce(sum(amount_fcfa) FILTER(WHERE kind='accrual'),0)::bigint AS earned,
  greatest(0,coalesce(sum(amount_fcfa) FILTER(WHERE kind='reserve'),0)
   -coalesce(sum(amount_fcfa) FILTER(WHERE kind IN('release','settle')),0))::bigint AS reserved,
  coalesce(sum(amount_fcfa) FILTER(WHERE kind='settle'),0)::bigint AS paid
  FROM partner_commission_entries WHERE partner_id=$1`,[partnerId],transaction);
 return Object.fromEntries(Object.entries(row||{}).map(([k,v])=>[k,Number(v||0)]));
}
async function overview(user){
 await ensureReady();
 const p=await one('SELECT id,status FROM partners WHERE user_id=$1',[user.id]);if(!p)throw fail('Compte partenaire introuvable.',404);
 const amounts=await balance(p.id);
 const entries=await read(`SELECT kind,amount_fcfa,created_at FROM partner_commission_entries WHERE partner_id=$1 ORDER BY created_at DESC LIMIT 30`,[p.id]);
 const withdrawals=await read(`SELECT public_id,status,amount_fcfa,fee_fcfa,net_fcfa,method,destination_phone,requested_at,completed_at,technical_block_code,rejection_reason
  FROM withdrawals WHERE partner_id=$1 ORDER BY requested_at DESC LIMIT 30`,[p.id]);
 const beneficiaries=await read(`SELECT id,full_name,phone,method,verified_at FROM withdrawal_beneficiaries WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at`,[user.id]);
 return {partner:{id:p.id,status:p.status},balance:amounts,entries,withdrawals,beneficiaries};
}
async function makeQuote(user,input){
 await ensureReady();
 const p=await active(user.id);const amount=Number(input.amount);
 if(!Number.isSafeInteger(amount)||amount<1)throw fail('Montant de retrait invalide.');
 const b=await WithdrawalBeneficiary.findOne({where:{id:input.beneficiary_id,user_id:user.id,deleted_at:null}});
 if(!b?.verified_at)throw fail('Choisissez un bénéficiaire vérifié.',422);
 const limits=await sponsored.limits(b.method);if(amount<limits.minimum||amount>limits.maximum)throw fail('Montant hors des limites effectives.',422,'PAYOUT_LIMIT');
 const funds=await balance(p.id);if(funds.available<amount)throw fail('Solde partenaire disponible insuffisant.',409,'PARTNER_BALANCE_INSUFFICIENT');
 if(Number((await one(`SELECT count(*)::integer AS n FROM withdrawals w WHERE to_jsonb(w)->>'partner_id'=$1 AND w.status IN('pending','processing')`,[p.id]))?.n))throw fail('Une demande partenaire est déjà en cours.',409,'PARTNER_WITHDRAWAL_PENDING');
 const pricing=await sponsored.quote(amount,b.method,null,b.phone);
 return {amount,fee:0,net:amount,fee_policy:pricing.policy,processing_mode:review.mode(await review.policy(),amount),beneficiary_id:b.id,pricing_snapshot:pricing,limits};
}
async function quote(user,input){const q=await makeQuote(user,input);return {amount:q.amount,fee:0,net:q.net,processing_mode:q.processing_mode,beneficiary_id:q.beneficiary_id,limits:q.limits,expected_policy:q.fee_policy};}
function binding(user,p,b,q){return {actor_id:user.id,actor_kind:'partner',actor_email:user.email.trim().toLowerCase(),organizer_id:user.id,partner_id:p.id,
 amount:q.amount,beneficiary_id:b.id,event_id:null,method:b.method,phone:b.phone,full_name:b.full_name,
 beneficiary_verified_at:new Date(b.verified_at).toISOString(),fee:q.fee,net:q.net,fee_policy:q.fee_policy,pricing_snapshot:q.pricing_snapshot};}
async function sendOtp(user,input,language='fr'){
 const q=await makeQuote(user,input),p=await active(user.id),b=await WithdrawalBeneficiary.findByPk(q.beneficiary_id);
 const challenge=await authorization.issue(binding(user,p,b,q));
 try{await authorization.sendChallenge(challenge,user,{kind:'withdrawalAuthorization',language});}catch(error){await authorization.discard(challenge.id);throw error;}
 return {authorization_id:challenge.id,expires_in:600,retry_after:30,amount:q.amount,fee:0,net:q.net,processing_mode:q.processing_mode};
}
async function request(user,input){
 const p=await active(user.id),amount=Number(input.amount);let withdrawal;
 const idempotency=input.authorization_id;
 if(!/^[a-f0-9-]{36}$/i.test(idempotency||''))throw fail('Confirmation OTP requise.');
 const existing=await one('SELECT to_jsonb(w) AS value FROM withdrawals w WHERE w.request_key=$1',[idempotency]);
 if(existing){const value=existing.value;if(value.partner_id!==p.id||Number(value.amount_fcfa)!==amount||value.beneficiary_id!==input.beneficiary_id)throw fail('Cette référence correspond à une autre demande.',409);return {withdrawal:withdrawalView(value)};}
 const b=await WithdrawalBeneficiary.findOne({where:{id:input.beneficiary_id,user_id:user.id,deleted_at:null}});
 if(!b?.verified_at)throw fail('Choisissez un bénéficiaire vérifié.',422);
 const q=await makeQuote(user,input);
 if(input.expected_fee!==0||input.expected_net!==amount||input.expected_policy!==q.fee_policy)throw fail('Le devis a changé. Confirmez à nouveau.',409);
 const settings=await review.policy(),mode=review.mode(settings,amount);
 withdrawal=await db.transaction(async transaction=>{
  await one('SELECT id FROM partners WHERE id=$1 FOR UPDATE',[p.id],transaction);
  const dup=await one('SELECT to_jsonb(w) AS value FROM withdrawals w WHERE w.request_key=$1 FOR UPDATE',[idempotency],transaction);if(dup)return dup.value;
  if(Number((await one(`SELECT count(*)::integer AS n FROM withdrawals w WHERE to_jsonb(w)->>'partner_id'=$1 AND w.status IN('pending','processing')`,[p.id],transaction))?.n))throw fail('Une demande partenaire est déjà en cours.',409);
  const current=await balance(p.id,transaction);if(current.available<amount)throw fail('Solde partenaire disponible insuffisant.',409,'PARTNER_BALANCE_INSUFFICIENT');
  const row=await one(`INSERT INTO withdrawals(id,organizer_id,partner_id,public_id,processing_mode,fee_policy,fee_fcfa,net_fcfa,pricing_snapshot,
   beneficiary_verified_at,beneficiary_id,request_key,destination_name,amount_fcfa,method,destination_phone,status)
   VALUES($1,$2,$3,$4,$5,$6,0,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,'pending') RETURNING *`,
   [randomUUID(),user.id,p.id,id(),mode,q.fee_policy,amount,JSON.stringify(q.pricing_snapshot),b.verified_at,b.id,idempotency,b.full_name,amount,b.method,b.phone],transaction);
  await authorization.consume(idempotency,input.otp_code,binding(user,p,b,q),transaction);
  await postWithdrawal(row,'reserve','partner_request',transaction);
  if(mode==='manual'&&settings.email_notifications)await review.enqueue(row.id,transaction);
  return row;
 });
 if(withdrawal.processing_mode==='automatic'){
  try{const result=await require('./withdrawalProcessing').processWithdrawal(withdrawal.id,'approve',null);withdrawal=result.withdrawal;}
  catch(error){
   const code=error.preSendCode||error.code||error.original?.code||'PROCESSING_FAILED';
   await db.query(`UPDATE withdrawals SET technical_block_code=$1,updated_at=clock_timestamp() WHERE id=$2 AND status IN('pending','processing')`,{bind:[/^[A-Z0-9_]{1,64}$/.test(code)?code:'PROCESSING_FAILED',withdrawal.id],type:db.QueryTypes.UPDATE,logging:false});
   if(['PAYOUT_TREASURY_INSUFFICIENT','PAYOUT_FEE_COVERAGE_INSUFFICIENT'].includes(code)){
    try{if((await review.policy()).email_notifications)await review.enqueue(withdrawal.id);}catch{}
   }
   withdrawal=await partnerWithdrawal(withdrawal.id);
  }
 }
 return {withdrawal:withdrawalView(await partnerWithdrawal(withdrawal.id))};
}
async function cancel(user,withdrawalId){
 const p=await active(user.id);
 return db.transaction(async transaction=>{
  const row=await one(`SELECT w.* FROM withdrawals w WHERE w.public_id=$1 AND to_jsonb(w)->>'partner_id'=$2 AND w.organizer_id=$3 AND w.status='pending' FOR UPDATE`,[withdrawalId,p.id,user.id],transaction);
  if(!row)throw fail('Demande déjà transmise ou introuvable.',409);
  await postWithdrawal(row,'release','organizer_cancel',transaction);
  const updated=await one(`UPDATE withdrawals SET status='cancelled',completed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,[row.id],transaction);
  return {withdrawal:withdrawalView(updated)};
 });
}
async function adminFinance(partnerId){
 await ensureReady();
 const p=await one(`SELECT p.id,p.status,u.full_name,u.email FROM partners p JOIN users u ON u.id=p.user_id WHERE p.id=$1`,[partnerId]);
 if(!p)throw fail('Partenaire introuvable.',404);
 return {partner:p,balance:await balance(partnerId),entries:await read(`SELECT kind,payment_id,withdrawal_id,commission_base_fcfa,share_bps,amount_fcfa,created_at FROM partner_commission_entries WHERE partner_id=$1 ORDER BY created_at DESC LIMIT 100`,[partnerId]),
  withdrawals:await read(`SELECT id,public_id,status,amount_fcfa,fee_fcfa,net_fcfa,method,destination_phone,requested_at,completed_at,technical_block_code,rejection_reason FROM withdrawals WHERE partner_id=$1 ORDER BY requested_at DESC LIMIT 100`,[partnerId])};
}
module.exports={overview,quote,sendOtp,request,cancel,balance,adminFinance};
