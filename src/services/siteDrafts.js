const db=require('../config/database'),{QueryTypes}=require('sequelize'),{Event}=require('../models');
const query=(sql,replacements={},transaction)=>db.query(sql,{replacements,type:QueryTypes.SELECT,transaction});
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const ready=async transaction=>Boolean((await query("SELECT to_regclass('campaign_site_drafts') IS NOT NULL AS ok",{},transaction))[0]?.ok);
// Brouillon privé de l'éditeur de site : n'écrit jamais dans la campagne publiée.
async function owned(user,id){
 const event=await Event.findOne({where:{id,organizer_id:user.id},attributes:['id','site_version','archived_at']});
 if(!event)throw fail('Campagne introuvable',404);return event;
}
async function get(user,id){
 const event=await owned(user,id);if(!await ready())return {draft:null};
 const [row]=await query('SELECT data,base_version,revision,updated_at FROM campaign_site_drafts WHERE event_id=:id AND user_id=:user',{id,user:user.id});
 return {draft:row?{...row,outdated:row.base_version!==event.site_version}:null};
}
async function save(user,id,input){
 const event=await owned(user,id);
 if(event.archived_at)throw fail('Une campagne archivée ne peut plus être modifiée',409);
 if(!await ready())throw fail('Brouillon automatique indisponible.',503);
 const data=input?.data;
 if(!data||typeof data!=='object'||Array.isArray(data)||!data.site_config||typeof data.site_config!=='object')throw fail('Brouillon invalide');
 if(Buffer.byteLength(JSON.stringify(data))>200000)throw fail('Brouillon trop volumineux.',413);
 const expected=input.expected_revision??null;
 if(expected!==null&&!Number.isInteger(expected))throw fail('Révision invalide');
 // Révision attendue : un autre onglet ou appareil ne peut pas être écrasé silencieusement.
 const rows=expected===null
  ?await query(`INSERT INTO campaign_site_drafts(event_id,user_id,data,base_version) VALUES(:id,:user,CAST(:data AS jsonb),:base)
     ON CONFLICT(event_id,user_id) DO NOTHING RETURNING revision,updated_at`,{id,user:user.id,data:JSON.stringify(data),base:event.site_version})
  :await query(`UPDATE campaign_site_drafts SET data=CAST(:data AS jsonb),revision=revision+1,updated_at=clock_timestamp()
     WHERE event_id=:id AND user_id=:user AND revision=:expected RETURNING revision,updated_at`,{id,user:user.id,data:JSON.stringify(data),expected});
 if(!rows[0])throw fail('Ce brouillon a été modifié dans un autre onglet. Rechargez avant de continuer.',409);
 return rows[0];
}
async function discard(user,id,transaction){
 if(!await ready(transaction))return {discarded:false};
 await query('DELETE FROM campaign_site_drafts WHERE event_id=:id AND user_id=:user RETURNING 1',{id,user:user.id},transaction);
 return {discarded:true};
}
async function remove(user,id){await owned(user,id);return discard(user,id)}
module.exports={get,save,remove,discard};
