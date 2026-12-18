const db=require('../config/database'),{QueryTypes}=require('sequelize');
// Bibliothèque des médias : images déjà présentes dans les campagnes de l'organisateur (fiches, brouillons,
// versions publiées). Lecture seule : aucun fichier n'est modifié ni supprimé. Isolée par organisateur.
const strings=source=>`SELECT v #>> '{}' AS url FROM jsonb_path_query(coalesce(${source},'null'::jsonb),'strict $.**') v WHERE jsonb_typeof(v)='string'`;
async function list(user){
 const optional=async name=>Boolean((await db.query(`SELECT to_regclass('${name}') IS NOT NULL AS ok`,{type:QueryTypes.SELECT,logging:false}))[0]?.ok);
 const [versions,drafts]=await Promise.all([optional('campaign_presentation_versions'),optional('campaign_site_drafts')]);
 const rows=await db.query(`WITH e AS (SELECT id,title,created_at,cover_image_url,avatar_url,site_config,partners FROM events WHERE organizer_id=:user)
  SELECT url,min(label) AS campaign,max(at) AS used_at FROM (
   SELECT cover_image_url AS url,title AS label,created_at AS at FROM e
   UNION ALL SELECT avatar_url,title,created_at FROM e
   UNION ALL SELECT x.url,e.title,e.created_at FROM e CROSS JOIN LATERAL (${strings('e.site_config')} UNION ALL ${strings('e.partners')}) x
   UNION ALL SELECT c.photo_url,e.title,e.created_at FROM candidates c JOIN e ON e.id=c.event_id
   UNION ALL SELECT k.cover_image_url,e.title,e.created_at FROM campaign_categories k JOIN e ON e.id=k.event_id
   UNION ALL SELECT k.avatar_url,e.title,e.created_at FROM campaign_categories k JOIN e ON e.id=k.event_id
   UNION ALL SELECT x.url,e.title,s.updated_at FROM campaign_setups s JOIN e ON e.id=s.event_id CROSS JOIN LATERAL (${strings('s.data')}) x
   ${versions?`UNION ALL SELECT x.url,e.title,v.created_at FROM campaign_presentation_versions v JOIN e ON e.id=v.event_id CROSS JOIN LATERAL (${strings('v.site_config')}) x`:''}
   ${drafts?`UNION ALL SELECT x.url,e.title,d.updated_at FROM campaign_site_drafts d JOIN e ON e.id=d.event_id AND d.user_id=:user CROSS JOIN LATERAL (${strings('d.data')}) x`:''}
  ) m WHERE url LIKE 'https://res.cloudinary.com/%' AND length(url)<=2048 AND url ~* '/image/upload/'
  GROUP BY url ORDER BY max(at) DESC NULLS LAST LIMIT 300`,{replacements:{user:user.id},type:QueryTypes.SELECT,logging:false});
 return {items:rows};
}
module.exports={list};
