const crypto=require('node:crypto');
const bcrypt=require('bcryptjs');
const {monotonicFactory}=require('ulid');
const db=require('../config/database');
const {WithdrawalBeneficiary}=require('../models');
const authorization=require('./withdrawalAuthorization');
const sponsored=require('./sponsoredPayout');
const {SHARE_COLUMNS,LINES,read,number,result,owed}=require('./votenowEarnings');

const ulid=monotonicFactory();
const UNLOCK_MINUTES=10;
const RATE_SCALE=100000000;
const MAX_EXTERNAL=100000000;
const one=async(...args)=>(await read(...args))[0];
const fail=(message,status=400,code='PLATFORM_EARNINGS_INVALID')=>Object.assign(new Error(message),{status,code});
const digest=token=>crypto.createHash('sha256').update(token).digest('hex');
const frozen=transaction=>one("SELECT pg_advisory_xact_lock(hashtextextended('platform-earnings',0))",[],transaction);

// ---------- Accès ----------
// Refusé tant que la migration n'est pas passée ou que l'autorisation n'a pas été donnée par la commande.
async function permitted(adminId,transaction){
 const row=await one(`SELECT coalesce((to_jsonb(p)->>'can_withdraw_platform')::boolean,false) AS allowed
  FROM admin_withdrawal_permissions p WHERE p.admin_id=$1`,[adminId],transaction);
 return Boolean(row?.allowed);
}
const unlockBinding=admin=>({purpose:'platform_unlock',actor_id:admin.id,actor_kind:'admin',organizer_id:admin.id,actor_email:admin.email.trim().toLowerCase()});
async function requestUnlock(admin,password,language){
 if(typeof password!=='string'||!password||!admin.password_hash||!await bcrypt.compare(password,admin.password_hash))
  throw fail('Mot de passe incorrect.',403,'PLATFORM_PASSWORD_INVALID');
 const challenge=await authorization.issue(unlockBinding(admin));
 try{await authorization.sendChallenge(challenge,admin,{kind:'platformUnlock',language});}
 catch(error){await authorization.discard(challenge.id);throw error;}
 return {authorization_id:challenge.id,expires_in:600};
}
async function confirmUnlock(admin,{authorization_id,code}){
 const token=crypto.randomBytes(32).toString('base64url'),counted=await authorization.attempt(authorization_id,admin.id);
 const row=await db.transaction(async transaction=>{
  await authorization.consume(authorization_id,code,unlockBinding(admin),transaction,counted);
  await read('UPDATE platform_withdrawal_unlocks SET revoked_at=now() WHERE admin_id=$1 AND revoked_at IS NULL',[admin.id],transaction);
  return one(`INSERT INTO platform_withdrawal_unlocks(id,admin_id,token_digest,expires_at)
   VALUES($1,$2,$3,now()+make_interval(mins=>$4)) RETURNING expires_at`,[crypto.randomUUID(),admin.id,digest(token),UNLOCK_MINUTES],transaction);
 });
 return {token,expires_at:row.expires_at};
}
async function unlocked(adminId,token){
 if(typeof token!=='string'||!/^[\w-]{43}$/.test(token))return false;
 return Boolean(await one(`SELECT 1 AS ok FROM platform_withdrawal_unlocks
  WHERE admin_id=$1 AND token_digest=$2 AND revoked_at IS NULL AND expires_at>now()`,[adminId,digest(token)]));
}
const lock=adminId=>read('UPDATE platform_withdrawal_unlocks SET revoked_at=now() WHERE admin_id=$1 AND revoked_at IS NULL',[adminId]);

// ---------- Montant retirable ----------
// Taux le plus élevé qu'un prestataire peut prélever sur un reversement, rapporté au montant reçu.
// Certains prestataires annoncent leur taux en direct : s'il manque, aucun retrait de gains n'est possible.
async function payoutRate(){
 const manager=require('./paymentProviders/manager');
 const routes=await read(`SELECT c.*,a.provider_code,a.account_key,a.environment,t.source,t.rate_units FROM provider_capabilities c JOIN provider_accounts a ON a.id=c.account_id
  JOIN LATERAL (SELECT v.source,v.rate_units FROM provider_tariff_versions v WHERE v.capability_id=c.id AND v.effective_at<=now() ORDER BY v.effective_at DESC LIMIT 1) t ON true
  WHERE a.environment='production' AND a.enabled AND c.enabled AND c.direction='payout'`);
 const rates=await Promise.all(routes.map(async route=>{
  try{
   const units=Number(route.source==='adapter'?(await manager.adapter(route.provider_code).tariff(route)).rate_units??NaN:route.rate_units);
   return units>=0&&units<RATE_SCALE?units/(RATE_SCALE-units):null;
  }catch{return null;}
 }));
 return rates.includes(null)?null:Math.max(0,...rates);
}
// Trésorerie relevée maintenant chez les prestataires. Un solde inconnu compte pour zéro.
async function treasury(){
 const rate=await payoutRate();
 const accounts=await read("SELECT id,provider_code FROM provider_accounts WHERE environment='production' AND enabled");
 const balances=await Promise.all(accounts.map(async account=>{
  try{
   const observed=await require('./paymentProviders/manager').accountBalance(account.id);
   return observed?.total==null?null:Number(observed.total);
  }catch{return null;}
 }));
 return {total:balances.reduce((sum,value)=>sum+(value||0),0),unknown:balances.filter(value=>value===null).length,payout_rate:rate};
}
async function position(cash,transaction){
 // Ordre voulu : un paiement confirmé ou un retrait versé pendant la lecture est compté deux fois plutôt qu'oublié.
 const {unverified}=number(await one(`SELECT
  (SELECT coalesce(sum(o.expected_amount),0) FROM kpay_operations o WHERE o.environment='production' AND o.kind IN ('DEPOSIT','WALLET_TOPUP')
    AND (o.status IN ('RECONCILIATION','AWAITING_DETAILS','UNKNOWN')
     OR (o.status IN ('CREATED','INITIATING','PENDING') AND o.created_at>now()-interval '48 hours')))
  +(SELECT coalesce(sum(r.amount),0) FROM financial_claim_refunds r JOIN kpay_operations o ON o.id=r.operation_id
    WHERE r.status NOT IN ('completed','failed') AND o.status NOT IN ('RECONCILIATION','AWAITING_DETAILS','UNKNOWN')) AS unverified`,[],transaction));
 const debts=await owed(transaction);
 const share=number(await one(`SELECT ${SHARE_COLUMNS} FROM ${LINES}`,[],transaction));
 const row=number(await one(`SELECT
  (SELECT coalesce(sum(amount_fcfa),0) FROM partner_commission_entries WHERE kind='accrual') AS partners,
  (SELECT coalesce(sum(CASE kind WHEN 'reserve' THEN amount_fcfa WHEN 'release' THEN -amount_fcfa WHEN 'settle' THEN -amount_fcfa ELSE 0 END),0) FROM platform_earnings_entries) AS reserved,
  (SELECT coalesce(sum(CASE kind WHEN 'settle' THEN amount_fcfa WHEN 'external' THEN amount_fcfa WHEN 'external_reversal' THEN -amount_fcfa ELSE 0 END),0) FROM platform_earnings_entries) AS withdrawn,
  (SELECT coalesce(sum(amount_fcfa+coalesce((pricing_snapshot->>'provider_fee')::numeric,0)),0) FROM withdrawals
    WHERE status='done' AND completed_at>now()-interval '2 minutes')
   +(SELECT coalesce(sum(amount_fcfa),0) FROM campaign_refund_transfers WHERE status='done' AND completed_at>now()-interval '2 minutes') AS just_paid`,[],transaction));
 const fees=(await sponsored.fundingPositions(transaction)).reduce((sum,item)=>sum+Number(item.reserved)+Number(item.unresolved_settled),0);
 const earned=result(share,row.partners);
 // Les retraits déjà demandés ont leur frais réservé ; le reste de l'argent des autres devra encore être versé.
 const payoutReserve=Math.ceil((debts.total-debts.withdrawals)*(cash.payout_rate||0));
 const shareLeft=earned.net-row.withdrawn-row.reserved-fees-payoutReserve;
 // Un versement tout juste confirmé peut manquer au solde relevé quelques secondes plus tôt.
 const cashLeft=cash.total-debts.total-row.reserved-unverified-row.just_paid-fees-payoutReserve;
 const margin=cash.payout_rate===null?-1:Math.floor(Math.min(shareLeft,cashLeft));
 return {margin,withdrawable:Math.max(0,margin),limited_by:margin>0?null:shareLeft<=0?'share':cash.unknown||cash.payout_rate===null?'unknown_balance':'treasury',
  net:earned.net,withdrawn:row.withdrawn,reserved:row.reserved,fees:fees+payoutReserve,
  owed:debts.total,unverified,treasury:cash.total,unknown_accounts:cash.unknown};
}
// Contrôle rejoué juste avant l'envoi : la réservation est déjà déduite, la marge ne doit pas être négative.
async function assertCovered(){
 const current=await position(await treasury());
 if(current.margin<0)throw fail('La trésorerie ne couvre plus ce retrait en plus de l’argent dû.',409,'PLATFORM_FUNDS_INSUFFICIENT');
}

// Rejoué au moment de l'envoi : une autorisation ou un numéro retiré entre-temps arrête le versement.
async function assertRecipient(withdrawal,transaction){
 if(!await one(`SELECT 1 AS ok FROM platform_beneficiaries b JOIN admin_withdrawal_permissions p ON p.admin_id=b.admin_id AND p.can_withdraw_platform
   JOIN users u ON u.id=b.admin_id AND u.role='admin'
   WHERE b.beneficiary_id=$1 AND b.admin_id=$2 AND b.deleted_at IS NULL AND b.available_at<=now()
    AND b.phone=$3 AND b.method=$4 AND b.full_name=$5`,[withdrawal.beneficiary_id,withdrawal.organizer_id,withdrawal.destination_phone,withdrawal.method,withdrawal.destination_name],transaction))
  throw fail('Ce numéro ou cette autorisation a été retiré. Annulez le retrait.',409,'PLATFORM_RECIPIENT_REVOKED');
}

// ---------- Bénéficiaires ----------
const beneficiaryRows=(adminId,transaction)=>read(`SELECT p.id,p.full_name,p.phone,p.method,p.created_at,p.available_at,p.available_at<=now() AS available,
  (b.deleted_at IS NULL AND b.verified_at=p.verified_at AND b.phone=p.phone AND b.full_name=p.full_name AND b.method::text=p.method) AS valid
  FROM platform_beneficiaries p JOIN withdrawal_beneficiaries b ON b.id=p.beneficiary_id
  WHERE p.admin_id=$1 AND p.deleted_at IS NULL ORDER BY p.created_at`,[adminId],transaction);
const candidates=adminId=>read(`SELECT b.public_id AS id,b.full_name,b.phone,b.method::text AS method,b.verified_at IS NOT NULL AS verified FROM withdrawal_beneficiaries b
  WHERE b.user_id=$1 AND b.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM platform_beneficiaries p WHERE p.beneficiary_id=b.id AND p.deleted_at IS NULL)
  ORDER BY b.created_at`,[adminId]);
async function addBeneficiary(admin,beneficiaryId){
 const added=await db.transaction(async transaction=>{
  await frozen(transaction);
  const row=await WithdrawalBeneficiary.findOne({where:{id:beneficiaryId,user_id:admin.id,deleted_at:null},transaction,lock:transaction.LOCK.UPDATE});
  if(!row?.verified_at)throw fail('Confirmez d’abord ce numéro avec le code reçu par e-mail.',409);
  if(await one('SELECT 1 AS ok FROM platform_beneficiaries WHERE beneficiary_id=$1 AND deleted_at IS NULL',[row.id],transaction))
   throw fail('Ce numéro est déjà enregistré.',409);
  return one(`INSERT INTO platform_beneficiaries(id,beneficiary_id,admin_id,full_name,phone,method,verified_at)
   VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,full_name,phone,method,available_at`,
   [ulid(),row.id,admin.id,row.full_name,row.phone,row.method,row.verified_at],transaction);
 });
 await alert(admin,`Un numéro vient d’être ajouté pour recevoir les gains de VoteNow : ${added.full_name}, ${added.phone}. Il sera utilisable dans 24 heures.`);
 return {beneficiary:added};
}
async function removeBeneficiary(admin,id){
 const row=await one('UPDATE platform_beneficiaries SET deleted_at=now() WHERE id=$1 AND admin_id=$2 AND deleted_at IS NULL RETURNING full_name,phone',[id,admin.id]);
 if(!row)throw fail('Numéro introuvable.',404);
 await alert(admin,`Le numéro ${row.phone} (${row.full_name}) ne peut plus recevoir les gains de VoteNow.`);
 return {removed:true};
}
async function recipient(adminId,id,transaction){
 const row=await one('SELECT * FROM platform_beneficiaries WHERE id=$1 AND admin_id=$2 AND deleted_at IS NULL',[id,adminId],transaction);
 if(!row)throw fail('Numéro introuvable.',404);
 if(new Date(row.available_at).getTime()>Date.now())throw fail('Ce numéro n’est utilisable que 24 heures après son ajout.',409,'PLATFORM_BENEFICIARY_WAITING');
 const source=await WithdrawalBeneficiary.findOne({where:{id:row.beneficiary_id,user_id:adminId,deleted_at:null},transaction});
 if(!source?.verified_at||new Date(source.verified_at).getTime()!==new Date(row.verified_at).getTime()||source.phone!==row.phone||
   source.method!==row.method||source.full_name!==row.full_name)
  throw fail('Ce numéro a changé depuis son ajout. Retirez-le puis ajoutez-le à nouveau.',409,'PLATFORM_BENEFICIARY_CHANGED');
 return source;
}

// ---------- Retraits ----------
async function prepare(admin,{amount,beneficiary_id}){
 if(!Number.isSafeInteger(amount)||amount<1)throw fail('Montant invalide.');
 const target=await recipient(admin.id,beneficiary_id);
 const limits=await sponsored.limits(target.method);
 if(amount<limits.minimum||amount>limits.maximum)throw fail(`Le montant doit être compris entre ${limits.minimum} et ${limits.maximum} FCFA.`,422,'PAYOUT_LIMIT');
 const cash=await treasury(),current=await position(cash);
 const pricing=await sponsored.quote(amount,target.method,null,target.phone);
 if(amount+pricing.provider_fee>current.withdrawable)throw fail('Ce montant dépasse ce que VoteNow peut retirer, frais compris.',409,'PLATFORM_FUNDS_INSUFFICIENT');
 return {target,cash,pricing};
}
async function quote(admin,input){
 const {pricing}=await prepare(admin,input);
 return {amount:input.amount,net:pricing.net,provider_fee:pricing.provider_fee};
}
const view=row=>row&&{id:row.public_id,status:row.status,amount_fcfa:row.amount_fcfa,method:row.method,phone:row.destination_phone,name:row.destination_name,
 requested_at:row.requested_at,completed_at:row.completed_at,blocked:row.technical_block_code||null};
const platformRow=(where,bind,transaction)=>one(`SELECT w.* FROM withdrawals w WHERE w.platform AND ${where}`,bind,transaction);

async function withdraw(admin,input){
 const replay=await platformRow('w.request_key=$1 AND w.organizer_id=$2',[input.request_key,admin.id]);
 if(replay){
  if(replay.amount_fcfa!==input.amount)throw fail('Cette référence correspond à une autre demande.',409);
  return {withdrawal:view(replay)};
 }
 const {cash,pricing}=await prepare(admin,input);
 const created=await db.transaction(async transaction=>{
  await frozen(transaction);
  if(!await permitted(admin.id,transaction))throw fail('Introuvable.',404);
  if(await platformRow("w.status IN ('pending','processing')",[],transaction))throw fail('Un retrait des gains est déjà en cours.',409,'PLATFORM_WITHDRAWAL_PENDING');
  const target=await recipient(admin.id,input.beneficiary_id,transaction),current=await position(cash,transaction);
  if(input.amount+pricing.provider_fee>current.withdrawable)throw fail('Ce montant dépasse ce que VoteNow peut retirer, frais compris.',409,'PLATFORM_FUNDS_INSUFFICIENT');
  const row=await one(`INSERT INTO withdrawals(id,organizer_id,platform,public_id,processing_mode,fee_policy,fee_fcfa,net_fcfa,pricing_snapshot,
   beneficiary_verified_at,beneficiary_id,request_key,destination_name,amount_fcfa,method,destination_phone,status,initiated_by,requested_at,created_at,updated_at)
   VALUES($1,$2,true,$3,'automatic',$4,0,$5,$6::jsonb,$7,$8,$9,$10,$5,$11,$12,'pending',$2,clock_timestamp(),clock_timestamp(),clock_timestamp()) RETURNING *`,
   [crypto.randomUUID(),admin.id,ulid(),pricing.policy,input.amount,JSON.stringify(pricing),target.verified_at,target.id,input.request_key,target.full_name,target.method,target.phone],transaction);
  await require('./withdrawalJournal').postWithdrawal(row,'reserve','platform_request',transaction);
  return row;
 });
 await alert(admin,`Un retrait de ${money(created.amount_fcfa)} FCFA sur les gains de VoteNow vient d’être demandé vers ${created.destination_phone} (${created.destination_name}).`);
 try{await require('./withdrawalProcessing').processWithdrawal(created.id,'approve',null);}
 catch(error){
  const code=error.preSendCode||error.code||error.original?.code||'PROCESSING_FAILED';
  await read(`UPDATE withdrawals SET technical_block_code=$1,updated_at=clock_timestamp() WHERE id=$2 AND status IN ('pending','processing')`,
   [/^[A-Z0-9_]{1,64}$/.test(code)?code:'PROCESSING_FAILED',created.id]);
 }
 return {withdrawal:view(await platformRow('w.id=$1',[created.id]))};
}
// Tout administrateur autorisé peut annuler avant l'envoi, même si le demandeur a perdu son accès.
async function cancel(admin,publicId){
 const row=await platformRow('w.public_id=$1',[publicId]);
 if(!row)throw fail('Retrait introuvable.',404);
 await require('./withdrawalProcessing').processWithdrawal(row.id,'reject',admin,'Annulé avant envoi',{platformActor:true});
 await alert(admin,`Le retrait de ${money(row.amount_fcfa)} FCFA sur les gains de VoteNow a été annulé avant envoi.`);
 return {withdrawal:view(await platformRow('w.id=$1',[row.id]))};
}
// Appelé une fois le résultat du prestataire enregistré. Sans effet pour un retrait d'organisateur ou de partenaire.
async function notifyOutcome(withdrawalId){
 const row=await one(`SELECT w.*,u.email,u.full_name FROM withdrawals w JOIN users u ON u.id=w.organizer_id
  WHERE w.id=$1 AND w.platform AND w.status IN ('done','rejected')`,[withdrawalId]);
 if(row)await alert(row,row.status==='done'
  ?`Le retrait de ${money(row.amount_fcfa)} FCFA sur les gains de VoteNow a été versé sur ${row.destination_phone} (${row.destination_name}).`
  :`Le retrait de ${money(row.amount_fcfa)} FCFA sur les gains de VoteNow n’a pas abouti. Le montant est de nouveau disponible.`);
}
// Appelé par withdrawalJournal pour chaque étape d'un retrait de gains.
function postEntry(withdrawal,kind,transaction,operationId){
 const selection=withdrawal.pricing_snapshot?.provider_selection;
 return read(`INSERT INTO platform_earnings_entries(id,public_id,kind,withdrawal_id,amount_fcfa,operation_id,provider_code,provider_account_id)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[crypto.randomUUID(),ulid(),kind,withdrawal.id,withdrawal.amount_fcfa,operationId,selection?.provider_code||null,selection?.account_id||null],transaction);
}

// ---------- Retraits déjà faits chez le prestataire ----------
const text=(value,min,max,message)=>{const clean=typeof value==='string'?value.trim():'';if(clean.length<min||clean.length>max)throw fail(message);return clean;};
async function recordExternal(admin,input){
 const {amount,occurred_on,provider_code}=input;
 if(!Number.isSafeInteger(amount)||amount<1||amount>MAX_EXTERNAL)throw fail('Montant invalide.');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(occurred_on||'')||!Number.isFinite(Date.parse(occurred_on))||new Date(occurred_on).toISOString().slice(0,10)!==occurred_on||occurred_on>today())throw fail('Date invalide.');
 const reference=text(input.external_reference,4,200,'La référence du prestataire est nécessaire.'),reason=text(input.reason,10,500,'Expliquez ce retrait en dix caractères au moins.');
 if(!await one('SELECT 1 AS ok FROM payment_providers WHERE code=$1',[provider_code]))throw fail('Prestataire inconnu.');
 let row;
 try{
  row=await db.transaction(async transaction=>{
   await frozen(transaction);
   return one(`INSERT INTO platform_earnings_entries(id,public_id,kind,amount_fcfa,provider_code,external_reference,occurred_on,reason,actor_id)
    VALUES($1,$2,'external',$3,$4,$5,$6,$7,$8) RETURNING public_id`,[crypto.randomUUID(),ulid(),amount,provider_code,reference,occurred_on,reason,admin.id],transaction);
  });
 }catch(error){if(error.original?.code==='23505')throw fail('Ce retrait est déjà enregistré.',409);throw error;}
 await alert(admin,`Un retrait de ${money(amount)} FCFA fait directement chez ${provider_code} a été enregistré sur les gains de VoteNow (référence ${reference}).`);
 return {id:row.public_id};
}
async function reverseExternal(admin,publicId,input){
 const reason=text(input.reason,10,500,'Expliquez cette correction en dix caractères au moins.');
 const original=await db.transaction(async transaction=>{
  await frozen(transaction);
  const row=await one(`SELECT e.*,EXISTS(SELECT 1 FROM platform_earnings_entries r WHERE r.reverses_id=e.id) AS reversed
   FROM platform_earnings_entries e WHERE e.public_id=$1 AND e.kind='external'`,[publicId],transaction);
  if(!row)throw fail('Enregistrement introuvable.',404);
  if(row.reversed)throw fail('Cet enregistrement est déjà corrigé.',409);
  await read(`INSERT INTO platform_earnings_entries(id,public_id,kind,amount_fcfa,provider_code,reason,reverses_id,actor_id)
   VALUES($1,$2,'external_reversal',$3,$4,$5,$6,$7)`,[crypto.randomUUID(),ulid(),row.amount_fcfa,row.provider_code,reason,row.id,admin.id],transaction);
  return row;
 });
 await alert(admin,`L’enregistrement du retrait de ${money(original.amount_fcfa)} FCFA (référence ${original.external_reference}) a été annulé.`);
 return {reversed:true};
}

// ---------- Lecture et alertes ----------
const money=value=>Number(value).toLocaleString('fr-FR');
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Douala'}).format(new Date());
async function overview(admin){
 const [current,beneficiaries,numbers,withdrawals,externals,providers]=await Promise.all([treasury().then(cash=>position(cash)),beneficiaryRows(admin.id),candidates(admin.id),
  read('SELECT w.* FROM withdrawals w WHERE w.platform ORDER BY w.requested_at DESC LIMIT 50'),
  read(`SELECT e.public_id AS id,e.amount_fcfa,e.provider_code,e.external_reference,to_char(e.occurred_on,'YYYY-MM-DD') AS occurred_on,e.reason,e.created_at,r.reason AS reversal_reason
   FROM platform_earnings_entries e LEFT JOIN platform_earnings_entries r ON r.reverses_id=e.id WHERE e.kind='external' ORDER BY e.created_at DESC LIMIT 50`),
  read('SELECT code FROM payment_providers ORDER BY code')]);
 const {margin,...shown}=current;
 return {position:shown,beneficiaries,numbers,withdrawals:withdrawals.map(view),externals:externals.map(row=>({...row,amount_fcfa:Number(row.amount_fcfa)})),providers:providers.map(row=>row.code)};
}
// Un e-mail en panne ne doit ni bloquer ni annuler une opération déjà enregistrée.
// Une copie part à l'adresse d'administration du serveur, qu'un compte détourné ne peut pas modifier.
async function alert(admin,message){
 const fixed=require('../config/env').adminEmail?.trim(),own=admin.email.trim();
 const targets=fixed&&fixed.toLowerCase()!==own.toLowerCase()?[own,fixed]:[own];
 await Promise.all(targets.map(to=>require('./email').sendTransactionalEmail(to,{subject:'VoteNow : mouvement sur les gains',
  textContent:`${message}\n\nSi vous n’êtes pas à l’origine de cette action, changez immédiatement votre mot de passe.\n\nVoteNow`},admin.full_name)
  .catch(()=>console.warn('[platform.alert]',{code:'EMAIL_UNAVAILABLE'}))));
}

module.exports={permitted,requestUnlock,confirmUnlock,unlocked,lock,treasury,position,assertCovered,assertRecipient,notifyOutcome,addBeneficiary,removeBeneficiary,quote,withdraw,cancel,postEntry,recordExternal,reverseExternal,overview};
