const {monotonicFactory}=require('ulid');
const db=require('../config/database');
const {QueryTypes}=require('sequelize');
const ulid=monotonicFactory();
const sql=(query,replacements={},transaction)=>db.query(query,{replacements,transaction,type:QueryTypes.SELECT,logging:false});
const fail=(message,status=400)=>Object.assign(new Error(message),{status});

async function ready(transaction){
 const rows=await sql(`SELECT to_regclass('public.admin_outreach_notifications') IS NOT NULL
  AND to_regclass('public.admin_outreach_settings') IS NOT NULL
  AND to_regclass('public.user_contact_preferences') IS NOT NULL
  AND to_regclass('public.admin_outreach_reads') IS NOT NULL AS ready`,{},transaction);
 return rows[0]?.ready===true;
}

function normalizeNumber(value){
 let digits=String(value||'').trim().replace(/[^\d+]/g,'');
 if(digits.startsWith('00'))digits=digits.slice(2);
 digits=digits.replace(/\D/g,'');
 return digits.length>=8&&digits.length<=15&&!digits.startsWith('0')?digits:null;
}

async function saveRegistrationPreference(userId,allowed,language,transaction){
 if(!await ready(transaction))return;
 await sql(`INSERT INTO user_contact_preferences(user_id,whatsapp_allowed,preferred_language)
  VALUES(:userId,:allowed,:language) ON CONFLICT(user_id) DO UPDATE SET
  whatsapp_allowed=EXCLUDED.whatsapp_allowed,preferred_language=EXCLUDED.preferred_language,updated_at=clock_timestamp()`,
 {userId,allowed:allowed===true,language:language==='en'?'en':'fr'},transaction);
}

async function recordSignup(userId,transaction){
 if(!await ready(transaction))return false;
 await sql(`INSERT INTO admin_outreach_notifications(id,event_type,user_id) VALUES(:id,'signup',:userId)
  ON CONFLICT(event_type,user_id) DO NOTHING`,{id:ulid(),userId},transaction);
 return true;
}

async function recordFirstCampaign(userId,eventId,transaction){
 if(!await ready(transaction))return false;
 await sql(`INSERT INTO admin_outreach_notifications(id,event_type,user_id,event_id)
  VALUES(:id,'first_campaign',:userId,:eventId) ON CONFLICT(event_type,user_id) DO NOTHING`,
 {id:ulid(),userId,eventId},transaction);
 return true;
}

async function getPreference(user){
 if(!await ready())throw fail('Les préférences WhatsApp seront disponibles après la migration.',503);
 const rows=await sql(`SELECT whatsapp_allowed,preferred_language,updated_at
  FROM user_contact_preferences WHERE user_id=:userId`,{userId:user.id});
 return rows[0]||{whatsapp_allowed:false,preferred_language:'fr',updated_at:null};
}

async function updatePreference(user,input){
 if(!await ready())throw fail('Les préférences WhatsApp seront disponibles après la migration.',503);
 if(typeof input.whatsapp_allowed!=='boolean')throw fail('Préférence de contact invalide.');
 const language=input.preferred_language===undefined?null:(input.preferred_language==='en'?'en':input.preferred_language==='fr'?'fr':null);
 if(input.preferred_language!==undefined&&!language)throw fail('Langue préférée invalide.');
 const rows=await sql(`INSERT INTO user_contact_preferences(user_id,whatsapp_allowed,preferred_language)
  VALUES(:userId,:allowed,coalesce(:language,'fr')) ON CONFLICT(user_id) DO UPDATE SET
  whatsapp_allowed=EXCLUDED.whatsapp_allowed,preferred_language=coalesce(:language,user_contact_preferences.preferred_language),updated_at=clock_timestamp()
  RETURNING whatsapp_allowed,preferred_language,updated_at`,{userId:user.id,allowed:input.whatsapp_allowed,language});
 return rows[0];
}

async function adminSettings(){
 if(!await ready())throw fail('La configuration de l’accompagnement sera disponible après la migration.',503);
 const rows=await sql(`SELECT official_whatsapp,welcome_message_fr,welcome_message_en,campaign_message_fr,campaign_message_en,updated_at
  FROM admin_outreach_settings WHERE singleton`);
 return rows[0];
}

async function updateAdminSettings(user,input){
 if(!await ready())throw fail('La configuration de l’accompagnement sera disponible après la migration.',503);
 const official=String(input.official_whatsapp??'').trim();
 const officialDigits=official?normalizeNumber(official):'';
 if(official&&!officialDigits)throw fail('Le numéro WhatsApp officiel doit être au format international.');
 const fields=['welcome_message_fr','welcome_message_en','campaign_message_fr','campaign_message_en'];
 for(const field of fields)if(typeof input[field]!=='string'||input[field].trim().length<1||input[field].length>5000)throw fail('Un modèle de message est invalide.');
 const rows=await sql(`UPDATE admin_outreach_settings SET official_whatsapp=:official,welcome_message_fr=:welcomeFr,
  welcome_message_en=:welcomeEn,campaign_message_fr=:campaignFr,campaign_message_en=:campaignEn,
  updated_by=:adminId,updated_at=clock_timestamp() WHERE singleton
  RETURNING official_whatsapp,welcome_message_fr,welcome_message_en,campaign_message_fr,campaign_message_en,updated_at`,
 {official:officialDigits,welcomeFr:input.welcome_message_fr.trim(),welcomeEn:input.welcome_message_en.trim(),
  campaignFr:input.campaign_message_fr.trim(),campaignEn:input.campaign_message_en.trim(),adminId:user.id});
 return rows[0];
}

function renderMessage(row,settings){
 if(row.contact_language==='en')return row.event_type==='signup'?settings.welcome_message_en:settings.campaign_message_en;
 return row.event_type==='signup'?settings.welcome_message_fr:settings.campaign_message_fr;
}

function buildWhatsAppLink(phone,message){
 const number=normalizeNumber(phone);if(!number)return null;
 const url=new URL(`https://wa.me/${number}`);url.searchParams.set('text',message);return url.toString();
}

async function list(user,filters={}){
 if(!await ready())throw fail('Les notifications d’accompagnement seront disponibles après la migration.',503);
 const type=filters.type||null;
 if(type&&!['signup','first_campaign'].includes(type))throw fail('Catégorie invalide.');
 const page=Math.max(1,Math.min(100,Number(filters.page)||1)),limit=Math.max(1,Math.min(50,Number(filters.limit)||20));
 const rows=await sql(`SELECT n.id,n.event_type,n.user_id,n.event_id,n.created_at,n.contact_confirmed_at,n.contacted_by,
  (r.read_at IS NOT NULL) AS read,u.full_name,u.phone,coalesce(p.whatsapp_allowed,false) AS whatsapp_allowed,
  coalesce(p.preferred_language,'fr') AS contact_language,e.title AS campaign_title,e.status AS campaign_status,
  ca.full_name AS contacted_by_name,s.official_whatsapp,s.welcome_message_fr,s.welcome_message_en,s.campaign_message_fr,s.campaign_message_en
  FROM admin_outreach_notifications n JOIN users u ON u.id=n.user_id
  LEFT JOIN user_contact_preferences p ON p.user_id=n.user_id
  LEFT JOIN events e ON e.id=n.event_id
  LEFT JOIN users ca ON ca.id=n.contacted_by
  CROSS JOIN admin_outreach_settings s
  LEFT JOIN admin_outreach_reads r ON r.notification_id=n.id AND r.admin_user_id=:adminId
  WHERE s.singleton AND (:type IS NULL OR n.event_type=:type)
   AND (:userId IS NULL OR n.user_id=:userId) AND (:eventId IS NULL OR n.event_id=:eventId)
  ORDER BY (r.read_at IS NOT NULL),n.created_at DESC,n.id DESC LIMIT :limit OFFSET :offset`,
 {adminId:user.id,type,userId:filters.user_id||null,eventId:filters.event_id||null,limit,offset:(page-1)*limit});
 const items=rows.map(row=>{
  const phone=normalizeNumber(row.phone),eligible=row.whatsapp_allowed&&phone;
  let whatsapp_url=null;
  if(eligible){const firstName=String(row.full_name||'').trim().split(/\s+/)[0]||'';
   // Fonctions de remplacement : un « $ » dans un nom ou un titre reste du texte.
   const message=renderMessage(row,row).replace(/\{\{\s*first_name\s*\}\}/g,()=>firstName)
    .replace(/\{\{\s*campaign_name\s*\}\}/g,()=>row.campaign_title||'');
   whatsapp_url=buildWhatsAppLink(phone,message);
  }
  return {id:row.id,type:row.event_type,user_id:row.user_id,event_id:row.event_id,created_at:row.created_at,
   read:row.read,contact_confirmed_at:row.contact_confirmed_at,contacted_by:row.contacted_by,contacted_by_name:row.contacted_by_name,
   user:{full_name:row.full_name,phone:row.phone},campaign:row.event_id?{title:row.campaign_title,status:row.campaign_status}:null,
   contact:{allowed:row.whatsapp_allowed,eligible:Boolean(eligible),reason:!row.whatsapp_allowed?'opt_out':!phone?'invalid_phone':null,
    // Simple rappel du numéro d'envoi : facultatif, il ne conditionne pas l'action.
    official_whatsapp:row.official_whatsapp||null,
    language:row.contact_language,whatsapp_url}};
 });
 return {items,page,limit};
}

async function counters(user){
 if(!await ready())throw fail('Les notifications d’accompagnement seront disponibles après la migration.',503);
 const rows=await sql(`SELECT n.event_type,count(*) FILTER(WHERE r.notification_id IS NULL)::int AS unread,
  count(*)::int AS total,count(*) FILTER(WHERE n.contact_confirmed_at IS NOT NULL)::int AS contacted
  FROM admin_outreach_notifications n LEFT JOIN admin_outreach_reads r
   ON r.notification_id=n.id AND r.admin_user_id=:adminId
  GROUP BY n.event_type`,{adminId:user.id});
 const byType={signup:{unread:0,total:0,contacted:0},first_campaign:{unread:0,total:0,contacted:0}};
 for(const row of rows)byType[row.event_type]={unread:row.unread,total:row.total,contacted:row.contacted};
 return {unread:Object.values(byType).reduce((sum,row)=>sum+row.unread,0),by_type:byType};
}

async function markRead(user,id){
 if(!await ready())throw fail('Les notifications d’accompagnement seront disponibles après la migration.',503);
 if(!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(String(id)))throw fail('Notification introuvable.',404);
 const rows=await sql(`INSERT INTO admin_outreach_reads(notification_id,admin_user_id)
  SELECT id,:adminId FROM admin_outreach_notifications WHERE id=:id
  ON CONFLICT(notification_id,admin_user_id) DO UPDATE SET read_at=admin_outreach_reads.read_at
  RETURNING notification_id,read_at`,{id,adminId:user.id});
 if(!rows[0])throw fail('Notification introuvable.',404);
 return {id,read_at:rows[0].read_at};
}

async function markAllRead(user){
 if(!await ready())throw fail('Les notifications d’accompagnement seront disponibles après la migration.',503);
 await sql(`INSERT INTO admin_outreach_reads(notification_id,admin_user_id)
  SELECT id,:adminId FROM admin_outreach_notifications ON CONFLICT(notification_id,admin_user_id) DO NOTHING`,{adminId:user.id});
 return counters(user);
}

async function confirmContact(user,id){
 if(!await ready())throw fail('Le suivi des contacts sera disponible après la migration.',503);
 if(!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(String(id)))throw fail('Notification introuvable.',404);
 const rows=await sql(`UPDATE admin_outreach_notifications n SET contact_confirmed_at=coalesce(n.contact_confirmed_at,clock_timestamp()),
  contacted_by=coalesce(n.contacted_by,:adminId)
  WHERE n.id=:id AND n.contact_confirmed_at IS NULL
  AND EXISTS(SELECT 1 FROM users u JOIN user_contact_preferences p ON p.user_id=u.id
   WHERE u.id=n.user_id AND p.whatsapp_allowed AND length(regexp_replace(coalesce(u.phone,''),'[^0-9]','','g')) BETWEEN 8 AND 15
    AND regexp_replace(coalesce(u.phone,''),'[^0-9]','','g') !~ '^0')
  RETURNING n.contact_confirmed_at,n.contacted_by`,{id,adminId:user.id});
 if(rows[0])return {contact_confirmed_at:rows[0].contact_confirmed_at,contacted_by:rows[0].contacted_by};
 const existing=await sql(`SELECT n.contact_confirmed_at,n.contacted_by,
  coalesce(p.whatsapp_allowed,false) allowed,u.phone
  FROM admin_outreach_notifications n JOIN users u ON u.id=n.user_id
  LEFT JOIN user_contact_preferences p ON p.user_id=u.id
  WHERE n.id=:id`,{id});
 if(!existing[0])throw fail('Notification introuvable.',404);
 if(existing[0].contact_confirmed_at)return {contact_confirmed_at:existing[0].contact_confirmed_at,contacted_by:existing[0].contacted_by};
 if(!existing[0].allowed)throw fail('Cet utilisateur n’a pas autorisé le contact WhatsApp.',409);
 if(!normalizeNumber(existing[0].phone))throw fail('Le numéro du destinataire est absent ou invalide.',409);
 throw fail('Le contact n’a pas pu être confirmé.',409);
}

module.exports={ready,normalizeNumber,buildWhatsAppLink,renderMessage,saveRegistrationPreference,recordSignup,recordFirstCampaign,getPreference,updatePreference,
 adminSettings,updateAdminSettings,list,counters,markRead,markAllRead,confirmContact};
