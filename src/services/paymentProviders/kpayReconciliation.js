const db=require('../../config/database');
const {getConfig}=require('../../config/kpay');
const {reconcileDeposit}=require('../kpayOperations');

// KPay annule un paiement abandonné sans envoyer de webhook : seule une consultation révèle son état final.
// Même principe que le balayage CamPay ; les confirmations restent traitées par applyEvent.
let running=false,cursor=new Date(0),cursorId='00000000-0000-0000-0000-000000000000';
async function sweep(){
 if(running)return;
 let mode;try{mode=getConfig().mode}catch{return}
 running=true;
 try{
  const [rows]=await db.query(`SELECT o.id,o.created_at FROM kpay_operations o
    WHERE o.environment=:mode AND ((o.kind IN ('DEPOSIT','WALLET_TOPUP','VOTE_REFUND') AND o.status IN ('INITIATING','PENDING','UNKNOWN'))
      OR (o.kind='VOTE_REFUND' AND (o.status='AWAITING_DETAILS' OR o.error_code='PAYOUT_FAILURE_UNVERIFIED')))
    AND o.provider_id IS NOT NULL AND coalesce(o.pricing_snapshot#>>'{provider_selection,provider_code}','kpay')='kpay'
    AND o.created_at<now()-interval '2 minutes' AND (o.kind='VOTE_REFUND' OR o.created_at>=now()-interval '7 days')
    AND (o.created_at,o.id)>(:cursor,CAST(:cursorId AS uuid))
    ORDER BY o.created_at,o.id LIMIT 12`,{replacements:{mode,cursor,cursorId},logging:false});
  const last=rows.length===12?rows.at(-1):null;
  cursor=last?last.created_at:new Date(0);
  cursorId=last?last.id:'00000000-0000-0000-0000-000000000000';
  for(const row of rows)await reconcileDeposit(row.id);
 }finally{running=false;}
}
module.exports={sweep};
