const db=require('../config/database');
const {KpayOperation}=require('../models');
const processor=require('./kpayOperations');
const manager=require('./paymentProviders/manager');
const {normalizePhone}=require('./kpayAmounts');
const {q,one,fail,id,ulid,value,scoped,message}=require('./financialClaims');
const provider=op=>op.pricing_snapshot?.provider_selection?.provider_code||'kpay';
const unwrap=response=>response?.data?.payment??response?.payment??response?.data??response;

async function operation(claim){
 const op=await KpayOperation.findByPk(claim.operation_id);
 if(!op)throw fail('Associez une opération avant de consulter le prestataire.',409);
 return op;
}
async function lookup(op,hint){
 const code=provider(op),selected=op.pricing_snapshot?.provider_selection;
 if(code==='kpay'&&op.environment!==require('../config/kpay').getConfig().mode)throw fail('Compte KPay hors environnement.',409);
 if(code==='campay'&&!selected?.account_id)throw fail('Compte CamPay d’origine indisponible.',409);
 const client=processor.operationClient(op);
 let reference=op.provider_id||hint||op.provider_reference;
 if(!reference&&code==='campay'){
  const date=new Date(op.created_at);
  const from=new Date(+date-86400000).toISOString().slice(0,10);
  const to=new Date(Math.min(Date.now(),+date+7*86400000)).toISOString().slice(0,10);
  const driver=manager.operationAdapter(op);
  for(let page=1;page<=3;page++){
   const data=await driver.history({...selected,environment:op.environment},{start_date:from,end_date:to,page,items_per_page:100});
   const rows=[data,data?.results,data?.transactions,data?.data].find(Array.isArray)||[];
   const hits=rows.filter(row=>row.external_reference===op.external_id&&row.reference);
   if(hits.length===1){reference=hits[0].reference;break;}
   if(hits.length>1||rows.length<100)break;
  }
 }
 if(!reference)throw fail('Référence prestataire requise. Recherchez la référence externe auprès du compte d’origine.',409);
 const data=unwrap(await client.getPayment(reference));
 const expected=op.request_payload||{};
 if(!data?.id||(op.provider_id&&data.id!==op.provider_id)||data.externalId!==op.external_id||
    Number(data.amount)!==op.expected_amount||data.currency!=='XAF'||
    (typeof data.isTest==='boolean'&&data.isTest!==(op.environment==='sandbox'))||
    (data.provider&&expected.provider&&data.provider!==expected.provider)||
    (data.phoneNumber&&expected.phoneNumber&&normalizePhone(data.phoneNumber)!==normalizePhone(expected.phoneNumber))||
    (code==='campay'&&(!data.phoneNumber||data.provider!==expected.provider)))
  throw fail('Références, montant ou devise incohérents.',409);
 return data;
}
const evidence=(op,data)=>({
 externalId:op.external_id,providerId:data.id,providerReference:data.reference??null,status:data.status,
 currency:data.currency,amount:Number(data.amount),fee:data.feeAmount??null,net:data.netAmount??null,
 account:op.pricing_snapshot?.provider_selection?.account_key??null
});
async function check(user,key,input,repair=false){
 const claim=await scoped(user,key,true);
 if(claim.status==='closed')throw fail('Réclamation clôturée.',409);
 const op=await operation(claim);
 let data;
 try{data=await lookup(op,input.provider_reference?value(input.provider_reference,100):undefined);}
 catch(error){
  await q(`INSERT INTO financial_claim_checks(id,claim_id,operation_id,actor_id,provider,evidence)
    VALUES($1,$2,$3,$4,$5,$6::jsonb)`,[id(),key,op.id,user.id,provider(op),JSON.stringify({status:'UNVERIFIED',externalId:op.external_id})]);
  throw error;
 }
 const record=await one(`INSERT INTO financial_claim_checks(id,claim_id,operation_id,actor_id,provider,evidence)
 VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING id`,[id(),key,op.id,user.id,provider(op),JSON.stringify(evidence(op,data))]);
 if(!repair)return {check_id:record.id,status:data.status};
 if(!['COMPLETED','FAILED','CANCELLED'].includes(data.status))throw fail('Le prestataire ne confirme pas encore un état final.',409);
 const applied=await processor.applyEvent({...data,paymentId:data.id,event:`${op.kind==='PAYOUT'?'payout':'payment'}.${data.status.toLowerCase()}`},
  false,true,provider(op),true);
 if(applied.error_code==='REFUND_RESERVED'||applied.status!==data.status)
  throw fail('Régularisation indisponible. Consultez la preuve et l’état local.',409);
 await db.transaction(async transaction=>{
  const current=await scoped(user,key,true,transaction,true);
  if(current.status!=='closed')await message(current,user,true,'Vérification du prestataire enregistrée / Provider verification recorded.',
   data.status==='COMPLETED'?'resolved':'working',transaction);
 });
 return {check_id:record.id,status:applied.status};
}
async function book(kind,op,refund,accounts,transaction){
 if(op.environment==='sandbox')return;
 await q('SELECT vn_book_post($1,$2,$2,$3,$4,0,$5::jsonb)',
  [kind,op.id,provider(op),op.pricing_snapshot?.provider_selection?.account_id||null,JSON.stringify(accounts)],transaction);
}
async function refundable(op,transaction){
 if(!['DEPOSIT','WALLET_TOPUP'].includes(op.kind))return false;
 const row=await one(op.kind==='DEPOSIT'?`SELECT status::text,EXISTS(SELECT 1 FROM votes WHERE payment_id=p.id) AS credited
  FROM payments p WHERE id=$1 FOR UPDATE`:`SELECT status,EXISTS(SELECT 1 FROM wallet_entries WHERE source_kind='topup' AND source_id=t.id) AS credited
  FROM wallet_topups t WHERE id=$1 FOR UPDATE`,[op.domain_id],transaction);
 return row&&!row.credited&&['pending','failed'].includes(row.status)&&op.status!=='COMPLETED';
}
async function adminFile(key,fileId,transaction){
 return ulid(fileId)&&await one('SELECT id FROM financial_claim_files WHERE id=$1 AND claim_id=$2 AND internal',[fileId,key],transaction);
}
async function initiate(user,key,input){
 const reason=value(input.reason,255,10);
 const claim=await scoped(user,key,true);
 if(claim.status==='closed')throw fail('Réclamation clôturée.',409);
 const op=await operation(claim);
 const existing=await one('SELECT id,status FROM financial_claim_refunds WHERE operation_id=$1',[op.id]);
 if(existing)return existing;
 const data=await lookup(op,input.provider_reference?value(input.provider_reference,100):undefined);
 if(data.status!=='COMPLETED')throw fail('Encaissement non confirmé.',409);
 const providerDriver=manager.operationAdapter(op);
 const mode=typeof providerDriver.refund==='function'?'native':'manual';
 if(!['duplicate','cannot_regularize','other'].includes(input.category))throw fail('Motif de remboursement invalide.');
 if(!Number.isSafeInteger(input.amount)||input.amount!==op.expected_amount)throw fail('Confirmez le montant intégral encaissé.');
 let beneficiary,fundsVerified;
 if(mode==='manual'){
  beneficiary=normalizePhone(data.phoneNumber);
  if(!Number.isSafeInteger(input.funds_verified)||input.funds_verified<input.amount)throw fail('Couverture justifiée insuffisante.',409);
 }else{
  const raw=await require('./kpayClient').balance(), balances=raw?.data??raw;
  const balance=(Array.isArray(balances)?balances.find(row=>row.currency==='XAF'):balances?.currency==='XAF'?balances:null);
  fundsVerified=Number(balance?.availableBalance);
  if(balance?.availableBalance==null||Number(balance.availableBalance)<input.amount||!Number.isFinite(Number(balance.availableBalance)))
   throw fail('Trésorerie disponible insuffisante ou inconnue.',409);
 }
 const refund=await db.transaction(async transaction=>{
  const current=await scoped(user,key,true,transaction,true);
  if(current.status==='closed')throw fail('Réclamation clôturée.',409);
  const lock=await KpayOperation.findByPk(op.id,{transaction,lock:transaction.LOCK.UPDATE});
  if(!lock||lock.expected_amount!==data.amount*1||(lock.provider_id&&lock.provider_id!==data.id))
   throw fail('Opération modifiée. Recommencez la vérification.',409);
  if(await one('SELECT id FROM financial_claim_refunds WHERE operation_id=$1',[op.id],transaction))
   throw fail('Un remboursement est déjà enregistré.',409);
  if(!await refundable(lock,transaction))throw fail('Le paiement est déjà crédité ou ne peut être remboursé dans ce parcours.',409);
  if(mode==='manual'&&(!beneficiary||!await adminFile(key,input.funding_file,transaction)))
   throw fail('Ajoutez un justificatif administratif de trésorerie.',409);
  if(mode==='manual'&&await one('SELECT id FROM financial_claim_refunds WHERE funding_file=$1',[input.funding_file],transaction))
   throw fail('Justificatif de couverture déjà utilisé.',409);
  const check=id();
  await q(`INSERT INTO financial_claim_checks(id,claim_id,operation_id,actor_id,provider,evidence)
    VALUES($1,$2,$3,$4,$5,$6::jsonb)`,[check,key,op.id,user.id,provider(op),JSON.stringify({...evidence(op,data),
     ...(mode==='manual'?{beneficiary,funds_verified:input.funds_verified}:{funds_verified:fundsVerified})})],transaction);
  const refund=await one(`INSERT INTO financial_claim_refunds(operation_id,id,claim_id,actor_id,check_id,amount,method,status,reason,category,funding_file)
    VALUES($1,$2,$3,$4,$5,$6,$7,'reserved',$8,$9,$10) RETURNING *`,
   [op.id,id(),key,user.id,check,input.amount,mode,reason,input.category,mode==='manual'?input.funding_file:null],transaction);
  await book('claim_refund_reserve',op,refund,{unapplied_collection:input.amount,refund_liability:-input.amount},transaction);
  await message(current,user,true,'Remboursement en attente de confirmation / Refund awaiting confirmation.','provider',transaction);
  return refund;
 });
 if(mode==='native'){
  try{
   const acknowledgement=unwrap(await providerDriver.refund(data.id,{reason,externalId:refund.id},op));
   if(typeof acknowledgement?.id!=='string'||acknowledgement.originalPaymentId!==data.id||
      Number(acknowledgement.amount)!==refund.amount||acknowledgement.currency!=='XAF')throw fail('Résultat incertain.',409);
   await q("UPDATE financial_claim_refunds SET status='pending',provider_ref=$2,updated_at=clock_timestamp() WHERE id=$1 AND status='reserved'",[refund.id,acknowledgement.id]);
  }catch{
   await q("UPDATE financial_claim_refunds SET status='uncertain',updated_at=clock_timestamp() WHERE id=$1 AND status='reserved'",[refund.id]);
  }
 }
 return one('SELECT id,status FROM financial_claim_refunds WHERE id=$1',[refund.id]);
}
async function reconcile(user,key,input){
 const claim=await scoped(user,key,true);
 const op=await operation(claim);
 const refund=await one(`SELECT r.*,c.evidence FROM financial_claim_refunds r JOIN financial_claim_checks c ON c.id=r.check_id
 WHERE r.operation_id=$1 AND r.claim_id=$2`,[op.id,key]);
 if(!refund)throw fail('Remboursement introuvable.',404);
 if(['completed','failed'].includes(refund.status))return {status:refund.status};
 let final,reference,proofFile=null;
 if(refund.method==='native'){
  if(op.environment!==require('../config/kpay').getConfig().mode)throw fail('Compte KPay hors environnement.',409);
  const identifier=refund.provider_ref||(input.provider_reference?value(input.provider_reference,100):null);
  if(!identifier)throw fail('Renseignez la référence du remboursement déjà initié auprès de KPay.',409);
  const driver=manager.operationAdapter(op);
  if(typeof driver.refund!=='function'||typeof driver.lookup!=='function')throw fail('Aucun rapprochement de remboursement natif n’est disponible.',409);
  const data=unwrap(await driver.lookup(identifier,op));
  if(!data?.id||(refund.provider_ref&&data.id!==refund.provider_ref)||
     (data.originalPaymentId&&data.originalPaymentId!==refund.evidence.providerId)||
     data.externalId!==refund.id||Number(data.amount)!==refund.amount||data.currency!=='XAF')
   throw fail('La preuve KPay ne correspond pas au remboursement.',409);
  if(!data.originalPaymentId){
   const original=await lookup(op,refund.evidence.providerId);
   if(data.status!=='COMPLETED'||original.status!=='REFUNDED'||original.id!==refund.evidence.providerId)
    throw fail('Le lien avec le paiement original reste à confirmer.',409);
  }
  final={COMPLETED:'completed',FAILED:'failed',CANCELLED:'failed'}[data.status];
  reference=data.id;
 }else{
  if(refund.actor_id===user.id)throw fail('Un autre administrateur doit vérifier le justificatif.',403);
  if(input.confirmed!==true||input.amount!==refund.amount||input.currency!=='XAF'||
     normalizePhone(input.beneficiary)!==refund.evidence.beneficiary)throw fail('Vérifiez le montant, la devise et le payeur d’origine.',409);
  proofFile=input.proof_file;
  if(proofFile===refund.funding_file||!await adminFile(key,proofFile))throw fail('Justificatif administratif de remboursement requis.');
  reference=value(input.external_proof,120);
  final=input.outcome==='failed'?'failed':input.outcome==='completed'?'completed':null;
 }
 if(!final)throw fail('Résultat encore incertain.',409);
 return db.transaction(async transaction=>{
  const current=await scoped(user,key,true,transaction,true);
  await KpayOperation.findByPk(op.id,{transaction,lock:transaction.LOCK.UPDATE});
  const changed=await one(`UPDATE financial_claim_refunds SET status=$2,provider_ref=CASE WHEN method='native' THEN $3 ELSE provider_ref END,
   external_proof=CASE WHEN method='manual' THEN $3 ELSE external_proof END,proof_file=$4,decided_by=$5,updated_at=clock_timestamp()
   WHERE id=$1 AND status NOT IN ('completed','failed') RETURNING id`,[refund.id,final,reference,proofFile,user.id],transaction);
  if(!changed)return one('SELECT status FROM financial_claim_refunds WHERE id=$1',[refund.id],transaction);
  if(final==='completed'){
   if(op.kind==='DEPOSIT')await q("UPDATE payments SET status='refunded',updated_at=clock_timestamp() WHERE id=$1 AND status IN ('pending','failed')",[op.domain_id],transaction);
   if(op.kind==='WALLET_TOPUP')await q("UPDATE wallet_topups SET status='refunded',updated_at=clock_timestamp() WHERE id=$1 AND status IN ('pending','failed')",[op.domain_id],transaction);
   await q("UPDATE kpay_operations SET error_code='REFUND_CONFIRMED' WHERE id=$1",[op.id],transaction);
  }
  await q(`INSERT INTO financial_claim_checks(id,claim_id,operation_id,actor_id,provider,evidence)
   VALUES($1,$2,$3,$4,$5,$6::jsonb)`,[id(),key,op.id,user.id,provider(op),
    JSON.stringify({status:'REFUND_'+final.toUpperCase(),amount:refund.amount,currency:'XAF',reference,proofFile})],transaction);
  await book('claim_refund_'+final,op,refund,{refund_liability:refund.amount,
   [final==='completed'&&refund.method==='manual'?'manual_refund_cash':'unapplied_collection']:-refund.amount},transaction);
  if(current.status!=='closed')await message(current,user,true,final==='completed'?'Remboursement confirmé / Refund confirmed.':'Remboursement échoué / Refund failed.',
   final==='completed'?'resolved':'working',transaction);
  return {status:final};
 });
}
async function hint(event){
 const reference=event.refundId||(event.originalPaymentId&&event.paymentId!==event.originalPaymentId?event.paymentId:null);
 if(!ulid(event.externalId)||typeof reference!=='string'||reference.length>100)return;
 await q(`UPDATE financial_claim_refunds r SET provider_ref=$2,updated_at=clock_timestamp()
  FROM kpay_operations o WHERE r.id=$1 AND o.id=r.operation_id AND r.method='native'
   AND o.environment=$3 AND r.status IN ('reserved','pending','uncertain')
   AND (r.provider_ref IS NULL OR r.provider_ref=$2)`,
 [event.externalId,reference,require('../config/kpay').getConfig().mode]);
}
module.exports={check,initiate,reconcile,hint};
