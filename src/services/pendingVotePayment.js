const sequelize=require('../config/database');

// KPay annule une demande abandonnée après 30 minutes ; CamPay peut la laisser « en attente » sans limite.
// Au-delà de ce délai, une ancienne demande ne bloque donc plus le votant.
const GUARD_MINUTES=35;

// Autre demande susceptible d'être débitée pour le même numéro et le même candidat.
// CREATED : envoi imminent, sauf si un blocage avant envoi est déjà constaté (error_code).
async function findPending({event_id,candidate_id,phone,environment,request_id},transaction){
 const [row]=await sequelize.query(`SELECT o.id FROM payments p JOIN kpay_operations o ON o.domain_id=p.id AND o.kind='DEPOSIT'
  WHERE p.event_id=:event_id AND p.candidate_id=:candidate_id AND p.voter_phone=:phone AND p.status='pending'
   AND o.environment=:environment AND o.request_key<>:request_id
   AND CASE WHEN o.status='CREATED'
    THEN o.updated_at>now()-CASE WHEN o.error_code IS NULL THEN interval '2 minutes' ELSE interval '5 seconds' END
    ELSE coalesce(o.started_at,o.created_at)>now()-make_interval(mins=>${GUARD_MINUTES}) END
  ORDER BY o.created_at DESC LIMIT 1`,
  {replacements:{event_id,candidate_id,phone,environment,request_id},transaction,type:sequelize.QueryTypes.SELECT,logging:false});
 return row||null;
}
const pendingError=()=>Object.assign(new Error('Une demande est déjà en cours pour ce numéro et ce candidat. Validez-la sur votre téléphone ou vérifiez son statut avant de réessayer.'),{status:409,code:'PAYMENT_PENDING'});

// Première vérification : interroge le fournisseur, dont un échec confirmé libère la nouvelle tentative.
async function refreshPending(scope){
 const pending=await findPending(scope);if(!pending)return;
 await require('./kpayOperations').reconcileDeposit(pending.id);
 if(await findPending(scope))throw pendingError();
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
module.exports={GUARD_MINUTES,refreshPending,assertNoPending,claimUnsent};
