const db=require('../config/database'),{QueryTypes}=require('sequelize'),{Event}=require('../models');
const query=(sql,replacements={},transaction)=>db.query(sql,{replacements,type:QueryTypes.SELECT,transaction});
const fail=(message,status)=>Object.assign(new Error(message),{status});
const ready=async transaction=>Boolean((await query("SELECT to_regclass('campaign_presentation_versions') IS NOT NULL AS ok",{},transaction))[0]?.ok);
// Historique des configurations visuelles publiées : ajout seul, jamais de modification ni de suppression.
async function record(eventId,config,userId,transaction){
 if(!await ready(transaction))return;
 await query(`INSERT INTO campaign_presentation_versions(id,event_id,version,site_config,published_by)
  SELECT :id,:eventId,coalesce(max(version),0)+1,CAST(:config AS jsonb),:userId FROM campaign_presentation_versions WHERE event_id=:eventId`,
  {id:require('ulid').ulid(),eventId,config:JSON.stringify(config),userId},transaction);
}
// Campagne publiée avant l'historique : sa configuration en ligne devient la version initiale (sans auteur).
async function baseline(event,transaction){
 if(!event.site_config||!await ready(transaction))return;
 const [row]=await query('SELECT 1 AS found FROM campaign_presentation_versions WHERE event_id=:id LIMIT 1',{id:event.id},transaction);
 if(!row)await record(event.id,event.site_config,null,transaction);
}
// Réservé au propriétaire de la campagne (ou à un administrateur).
async function list(user,id){
 const event=await Event.findOne({where:user.role==='admin'?{id}:{id,organizer_id:user.id},attributes:['id']});
 if(!event)throw fail('Campagne introuvable',404);
 if(!await ready())return {items:[]};
 return {items:await query(`SELECT v.id,v.version,v.site_config,v.created_at,u.full_name AS published_by
  FROM campaign_presentation_versions v LEFT JOIN users u ON u.id=v.published_by WHERE v.event_id=:id ORDER BY v.version DESC LIMIT 50`,{id})};
}
module.exports={record,baseline,list};
