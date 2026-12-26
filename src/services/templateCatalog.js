const {isDeepStrictEqual}=require('node:util');
const db=require('../config/database'),{QueryTypes}=require('sequelize'),{ulid}=require('ulid');
const base=require('../config/templates.json'),validate=require('./campaignSettings'),{appearance,templateId,templateName}=require('./presentationTemplates');
const query=(sql,replacements={},transaction)=>db.query(sql,{replacements,type:QueryTypes.SELECT,transaction,logging:false});
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const known=id=>base.some(t=>t.id===id);
// Style complet d'un modèle intégré : settings() seul ne reprend ni le dégradé ni les styles de composants du catalogue.
const baseLook=id=>validate.settings({...base.find(t=>t.id===id),template_id:id});
// Sans choix de l'administrateur : variable d'environnement facultative, puis modèle intégré.
const builtInDefault=()=>known(process.env.DEFAULT_CAMPAIGN_TEMPLATE)?process.env.DEFAULT_CAMPAIGN_TEMPLATE:'prestige';
const rows=transaction=>query('SELECT id,base_template_id,source_template_id,name,site_config,is_default,retired_at,updated_at FROM global_presentation_templates ORDER BY created_at DESC LIMIT 300',{},transaction);

// Catalogue présenté aux organisateurs. Table absente : le catalogue intégré continue de fonctionner.
async function catalog(transaction){
 const list=await rows(transaction).catch(error=>{if(error.original?.code==='42P01'&&!transaction)return [];throw error});
 const chosen=list.find(r=>r.is_default),fallback=builtInDefault();
 return {
  global:list.filter(r=>r.site_config&&!r.retired_at).map(r=>({id:r.id,name:r.name,site_config:r.site_config})),
  retired:list.filter(r=>r.base_template_id&&r.retired_at).map(r=>r.base_template_id),
  default_id:chosen?(chosen.base_template_id||chosen.id):fallback
 };
}
// Présentation de départ d'une nouvelle campagne. Une panne du catalogue ne bloque jamais la création.
async function defaultPresentation(){
 try{
  const {global,default_id}=await catalog(),copy=global.find(t=>t.id===default_id);
  return validate.settings({...(copy?copy.site_config:baseLook(default_id)),show_categories:true});
 }catch(error){console.error('Modèle par défaut indisponible:',error.message);return validate.settings({...baseLook(builtInDefault()),show_categories:true})}
}

// Style comparable : les réglages propres à une campagne (sons, compteurs) et les valeurs inactives ne comptent pas.
function look(config){
 const style=appearance(config);
 for(const key of Object.keys(style))if(/^sound|^show_(counts|ranking|gallery|categories)$/.test(key))delete style[key];
 if(!style.hero_gradient_enabled)for(const key of ['hero_gradient_from','hero_gradient_to','hero_gradient_angle'])delete style[key];
 if(!style.banner)delete style.banner;
 return JSON.parse(JSON.stringify(style));
}
const sameLook=(a,b)=>isDeepStrictEqual(look(a),look(b));
// Campagne personnalisée : son style devient un modèle privé de l'organisateur, un seul par campagne.
// Le nom choisi et la suppression par l'organisateur sont respectés.
async function remember(user,event){
 try{
  if(!event?.site_config?.template_id||sameLook(event.site_config,baseLook(event.site_config.template_id)))return;
  const [{global},own]=await Promise.all([catalog(),query('SELECT event_id,site_config FROM user_presentation_templates WHERE user_id=:user AND deleted_at IS NULL',{user:user.id})]);
  if(own.length>=100&&!own.some(t=>t.event_id===event.id))return;
  if([...global,...own.filter(t=>t.event_id!==event.id)].some(t=>sameLook(t.site_config,event.site_config)))return;
  await query(`INSERT INTO user_presentation_templates(id,user_id,event_id,name,site_config) VALUES(:id,:user,:event,:name,CAST(:config AS jsonb))
   ON CONFLICT(event_id) WHERE event_id IS NOT NULL DO UPDATE SET site_config=EXCLUDED.site_config,updated_at=clock_timestamp()
   WHERE user_presentation_templates.deleted_at IS NULL AND user_presentation_templates.user_id=EXCLUDED.user_id`,
   {id:ulid(),user:user.id,event:event.id,name:String(event.title).trim().slice(0,80),config:JSON.stringify(appearance(event.site_config))});
 }catch(error){console.error('Modèle personnel non enregistré:',error.message)}
}

async function adminList(){
 const [list,personal]=await Promise.all([rows(),query(`SELECT t.id,t.name,t.site_config,t.updated_at,u.full_name AS author FROM user_presentation_templates t
  JOIN users u ON u.id=t.user_id WHERE t.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 200`)]);
 const chosen=list.find(r=>r.is_default),fallback=builtInDefault(),state=id=>list.find(r=>r.base_template_id===id);
 const view=(id,name,config,row,extra)=>({id,name,site_config:config,is_default:chosen?chosen===row:id===fallback,retired:Boolean(row?.retired_at),...extra});
 return {
  personal:personal.map(t=>({...t,shared:list.some(r=>r.source_template_id===t.id&&!r.retired_at)})),
  global:[...list.filter(r=>r.site_config).map(r=>view(r.id,r.name,r.site_config,r,{built_in:false})),
   ...base.map(t=>view(t.id,t.name,baseLook(t.id),state(t.id),{built_in:true,name_en:t.name_en||t.name}))]
 };
}
const locked=action=>db.transaction(async transaction=>{await query('SELECT pg_advisory_xact_lock(82114764)',{},transaction);return action(transaction)});
async function share(admin,input){
 const source=templateId(input?.source_id);
 await locked(async transaction=>{
  const [row]=await query('SELECT name,site_config FROM user_presentation_templates WHERE id=:source AND deleted_at IS NULL',{source},transaction);
  if(!row)throw fail('Modèle introuvable',404);
  await query(`INSERT INTO global_presentation_templates(id,source_template_id,name,site_config,updated_by) VALUES(:id,:source,:name,CAST(:config AS jsonb),:admin)
   ON CONFLICT(source_template_id) WHERE source_template_id IS NOT NULL DO UPDATE SET site_config=EXCLUDED.site_config,retired_at=NULL,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()
   WHERE global_presentation_templates.retired_at IS NOT NULL`,
   {id:ulid(),source,name:row.name,config:JSON.stringify(appearance(row.site_config)),admin:admin.id},transaction);
 });
 return adminList();
}
async function update(admin,key,input){
 const builtIn=known(key),id=builtIn?null:templateId(key),{action}=input||{};
 if(!['rename','default','retire','restore'].includes(action)||(builtIn&&action==='rename'))throw fail('Action invalide');
 const name=action==='rename'?templateName(input.name):null;
 await locked(async transaction=>{
  if(builtIn)await query('INSERT INTO global_presentation_templates(id,base_template_id) VALUES(:id,:key) ON CONFLICT(base_template_id) DO NOTHING',{id:ulid(),key},transaction);
  const list=await rows(transaction),row=list.find(r=>builtIn?r.base_template_id===key:r.id===id);
  if(!row)throw fail('Modèle introuvable',404);
  const isDefault=row.is_default||(!list.some(r=>r.is_default)&&key===builtInDefault());
  if(action==='retire'&&isDefault)throw fail('Choisissez d’abord un autre modèle par défaut.',409);
  if(action==='default'){
   if(row.retired_at)throw fail('Ce modèle est retiré. Proposez-le à nouveau d’abord.',409);
   await query('UPDATE global_presentation_templates SET is_default=false WHERE is_default',{},transaction);
  }
  const set={rename:'name=:name',default:'is_default=true',retire:'retired_at=clock_timestamp()',restore:'retired_at=NULL'}[action];
  await query(`UPDATE global_presentation_templates SET ${set},updated_by=:admin,updated_at=clock_timestamp() WHERE id=:id`,{id:row.id,name,admin:admin.id},transaction);
 });
 return adminList();
}
module.exports={catalog,baseLook,defaultPresentation,remember,sameLook,adminList,share,update};
