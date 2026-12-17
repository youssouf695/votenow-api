const {Event}=require('../models');
const {Op}=require('sequelize');
const {resultsHidden,hiddenResponse}=require('../services/publicResults');
const publishedCampaign=async(req,res,next)=>{
 try{
  const id=req.params.eventId;
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id||''))return res.status(404).json({error:'Campagne introuvable'});
  const campaign=await Event.findOne({where:{id,status:{[Op.in]:['active','closed']},archived_at:null},attributes:['id','show_results','site_config']});
  if(!campaign)return res.status(404).json({error:'Campagne introuvable'});
  req.resultsHidden=resultsHidden(campaign);
  return next();
 }catch{return res.status(503).json({error:'Campagne temporairement indisponible'})}
};

// À placer après publishedCampaign sur les routes qui renvoient des votes.
publishedCampaign.visibleResults=(req,res,next)=>req.resultsHidden?hiddenResponse(res):next();
// Résultats complets : propriétaire de la campagne ou administrateur uniquement. À placer après auth.
publishedCampaign.owned=async(req,res,next)=>{
 if(req.user.role==='admin')return next();
 try{
  const campaign=await Event.findOne({where:{id:req.params.eventId,organizer_id:req.user.id},attributes:['id']});
  return campaign?next():res.status(403).json({error:'Accès non autorisé'});
 }catch{return res.status(503).json({error:'Campagne temporairement indisponible'})}
};
module.exports=publishedCampaign;
