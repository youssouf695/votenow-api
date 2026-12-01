const db=require('../../config/database');
const {KpayOperation}=require('../../models');
const campay=require('./campay');
const {reconcileCamPay}=require('../kpayOperations');
const {environment}=require('./runtime');
const validUuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

async function callback(req,res){
 try{
  const {environment:mode,account}=req.params;
  if(mode!==environment()||!/^[a-z0-9_]+$/.test(account))return res.sendStatus(404);
  const {signature,reference,external_reference}=req.body||{};
  const claims=campay.verifyCallback({environment:mode,account_key:account},signature);
  if((claims.reference&&claims.reference!==reference)||(claims.external_reference&&claims.external_reference!==external_reference))
   return res.sendStatus(403);
  if(!validUuid(reference)||!validUuid(external_reference))return res.sendStatus(400);
  const op=await KpayOperation.findOne({where:{external_id:external_reference,environment:mode}});
  const selected=op?.pricing_snapshot?.provider_selection;
  if(selected?.provider_code!=='campay'||selected.account_key!==account)return res.sendStatus(404);
  if(op.provider_id&&op.provider_id!==reference)return res.sendStatus(409);
  if(['COMPLETED','FAILED','CANCELLED'].includes(op.status))return res.sendStatus(204);
  await db.query('INSERT INTO provider_callback_hints(operation_id,provider_reference) VALUES(:id,:ref) ON CONFLICT DO NOTHING',
   {replacements:{id:op.id,ref:reference},logging:false});
  res.sendStatus(202);
 }catch(error){
  res.sendStatus(['JsonWebTokenError','TokenExpiredError','NotBeforeError'].includes(error.name)?403:503);
 }
}

let running=false,cursor=new Date(0),cursorId='00000000-0000-0000-0000-000000000000';
async function sweep(){
 if(running)return;
 const mode=environment();
 if(!Object.keys(process.env).some(key=>key.startsWith(`CAMPAY_${mode.toUpperCase()}_`)&&key.endsWith('_WEBHOOK_KEY')))return;
 running=true;
 try{
  const [rows]=await db.query(`SELECT o.id,coalesce(o.provider_id,h.provider_reference::text) AS reference,o.created_at
    FROM kpay_operations o LEFT JOIN LATERAL
      (SELECT provider_reference FROM provider_callback_hints WHERE operation_id=o.id ORDER BY received_at LIMIT 1) h ON true
    WHERE o.environment=:mode AND o.status IN ('INITIATING','PENDING','UNKNOWN','AWAITING_DETAILS','RECONCILIATION')
    AND o.pricing_snapshot#>>'{provider_selection,provider_code}'='campay'
    AND coalesce(o.provider_id,h.provider_reference::text) IS NOT NULL AND (o.created_at,o.id)>(:cursor,CAST(:cursorId AS uuid))
    ORDER BY o.created_at,o.id LIMIT 12`,{replacements:{mode,cursor,cursorId},logging:false});
  cursor=rows.length===12?rows.at(-1).created_at:new Date(0);
  cursorId=rows.length===12?rows.at(-1).id:'00000000-0000-0000-0000-000000000000';
  for(const row of rows){
   try{
    const operation=await KpayOperation.findByPk(row.id);
    if(!operation)continue;
    const result=await reconcileCamPay(operation,row.reference);
    if(['COMPLETED','FAILED','CANCELLED'].includes(result.status))
     await db.query('DELETE FROM provider_callback_hints WHERE operation_id=:id',{replacements:{id:row.id},logging:false});
   }catch(error){
    if(error.status===409&&row.reference!==null)await db.query(
     'DELETE FROM provider_callback_hints WHERE operation_id=:id AND provider_reference=:ref',
     {replacements:{id:row.id,ref:row.reference},logging:false});
   }
  }
 }finally{running=false;}
}
module.exports={callback,sweep};
