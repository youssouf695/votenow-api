const db=require('../config/database'),{QueryTypes}=require('sequelize'),validate=require('./campaignSettings');
const query=(sql,replacements={})=>db.query(sql,{replacements,type:QueryTypes.SELECT,logging:false});
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const id=value=>{if(!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(String(value)))throw fail('Modèle introuvable',404);return value};
const name=value=>{const text=typeof value==='string'?value.trim():'';if(!text||text.length>80)throw fail('Nom du modèle : 1 à 80 caractères');return text};
// Apparence seule : textes, galerie et image mobile de bannière restent propres à chaque campagne.
function appearance(input){
 const config=validate.settings(input||{});
 delete config.header_text;delete config.footer_text;delete config.gallery;
 if(config.banner)config.banner={...config.banner,mobile_image_url:null};
 if(config.sections?.items)for(const row of Object.values(config.sections.items))delete row.title;
 return config;
}
const fields='id,name,site_config,created_at,updated_at';
const list=user=>query(`SELECT ${fields} FROM user_presentation_templates WHERE user_id=:user AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100`,{user:user.id}).then(items=>({items}));
async function create(user,input){
 const [{count}]=await query('SELECT count(*)::int AS count FROM user_presentation_templates WHERE user_id=:user AND deleted_at IS NULL',{user:user.id});
 if(count>=100)throw fail('Limite de 100 modèles privés atteinte.',409);
 const [row]=await query(`INSERT INTO user_presentation_templates(id,user_id,name,site_config) VALUES(:id,:user,:name,CAST(:config AS jsonb)) RETURNING ${fields}`,
  {id:require('ulid').ulid(),user:user.id,name:name(input?.name),config:JSON.stringify(appearance(input?.site_config))});
 return row;
}
async function rename(user,key,input){
 const [row]=await query(`UPDATE user_presentation_templates SET name=:name,updated_at=clock_timestamp() WHERE id=:id AND user_id=:user AND deleted_at IS NULL RETURNING ${fields}`,{id:id(key),user:user.id,name:name(input?.name)});
 if(!row)throw fail('Modèle introuvable',404);return row;
}
async function duplicate(user,key){
 const [row]=await query('SELECT name,site_config FROM user_presentation_templates WHERE id=:id AND user_id=:user AND deleted_at IS NULL',{id:id(key),user:user.id});
 if(!row)throw fail('Modèle introuvable',404);
 return create(user,{name:`${row.name.slice(0,72)} (copie)`,site_config:row.site_config});
}
async function remove(user,key){
 const [row]=await query('UPDATE user_presentation_templates SET deleted_at=clock_timestamp() WHERE id=:id AND user_id=:user AND deleted_at IS NULL RETURNING id',{id:id(key),user:user.id});
 if(!row)throw fail('Modèle introuvable',404);return {deleted:true};
}
module.exports={list,create,rename,duplicate,remove,appearance,templateId:id,templateName:name};
