const sequelize=require('../config/database');

// Autre demande susceptible d'être débitée pour le même numéro et le même candidat.
// Une demande envoyée bloque tant que son résultat est inconnu : son ancienneté ne prouve jamais son échec.
// CREATED (jamais envoyée) : envoi imminent, sauf si un blocage avant envoi est déjà constaté (error_code).
async function findPending({event_id,candidate_id,phone,environment,request_id},transaction){
 const [row]=await sequelize.query(`SELECT o.id FROM payments p JOIN kpay_operations o ON o.domain_id=p.id AND o.kind='DEPOSIT'
  WHERE p.event_id=:event_id AND p.candidate_id=:candidate_id AND p.voter_phone=:phone AND p.status='pending'
   AND o.environment=:environment AND o.request_key<>:request_id
   AND (o.status<>'CREATED'
    OR o.updated_at>now()-CASE WHEN o.error_code IS NULL THEN interval '2 minutes' ELSE interval '5 seconds' END)
  ORDER BY o.created_at DESC,o.id LIMIT 1`,
  {replacements:{event_id,candidate_id,phone,environment,request_id},transaction,type:sequelize.QueryTypes.SELECT,logging:false});
 return row||null;
}
const pendingError=()=>Object.assign(new Error('Une demande précédente n’est pas encore confirmée pour ce numéro et ce candidat. Validez-la sur votre téléphone, ou payez avec un autre numéro.'),{status:409,code:'PAYMENT_PENDING'});

// Première vérification : interroge le fournisseur pour chaque demande en cours ;
// seul un résultat final confirmé libère la nouvelle tentative.
async function refreshPending(scope){
 let pending=await findPending(scope);
 while(pending){
  const checkedId=pending.id;
  await require('./kpayOperations').reconcileDeposit(checkedId);
  pending=await findPending(scope);
  if(pending?.id===checkedId)throw pendingError();
 }
}
// Contrôle final sous verrou : sérialise onglets, appareils et instances de l'API.
async function assertNoPending(scope,transaction){
 await sequelize.query('SELECT pg_advisory_xact_lock(hashtextextended(:key,0))',
  {replacements:{key:`vote-deposit:${scope.environment}:${scope.candidate_id}:${scope.phone}`},transaction,logging:false});
 if(await findPending(scope,transaction))throw pendingError();
}
// Reprise d'une tentative jamais envoyée : elle redevient « envoi imminent » pour les autres demandes.
async function claimUnsent(operationId,scope){
 await sequelize.transaction(async transaction=>{
  await assertNoPending(scope,transaction);
  await sequelize.query("UPDATE kpay_operations SET error_code=NULL,updated_at=clock_timestamp() WHERE id=:id AND status='CREATED'",
   {replacements:{id:operationId},transaction,logging:false});
 });
}
module.exports={refreshPending,assertNoPending,claimUnsent};
