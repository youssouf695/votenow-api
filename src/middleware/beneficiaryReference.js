const {WithdrawalBeneficiary}=require('../models');
const {ulid}=require('../services/financialClaims');

// Les clients ne connaissent que la référence publique. Elle devient ici la clé interne attendue
// par les services ; chaque service vérifie ensuite que le bénéficiaire appartient à l'utilisateur.
const beneficiaryReference=(source,field)=>async(req,res,next)=>{
 const reference=req[source]?.[field];
 if(!ulid(reference))return res.status(400).json({error:'Bénéficiaire invalide'});
 try{
  const row=await WithdrawalBeneficiary.findOne({where:{public_id:reference},attributes:['id']});
  if(!row)return res.status(404).json({error:'Bénéficiaire introuvable'});
  if(source==='query')req.beneficiaryId=row.id;else req[source][field]=row.id;
  return next();
 }catch(error){
  console.error('[beneficiary.reference]',error.message);
  return res.status(503).json({error:'Bénéficiaire temporairement indisponible.'});
 }
};
module.exports={beneficiaryParam:beneficiaryReference('params','id'),beneficiaryBody:beneficiaryReference('body','beneficiary_id'),beneficiaryQuery:beneficiaryReference('query','beneficiary_id')};
