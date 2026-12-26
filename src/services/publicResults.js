const sequelize=require('../config/database');

// Source unique : l'organisateur masque les résultats (« Résultats sur le site ») ou les compteurs (« Nombre de votes »).
// Le réglage vaut quel que soit le statut de la campagne, comme sur le site public.
const resultsHidden=event=>event.show_results===false||event.site_config?.show_counts===false;

// total_collected divisé par le prix donne le total ; updated_at change à chaque vote reçu.
const eventSecrets=['total_votes','total_collected','updated_at'];
const candidateSecrets=['vote_count','updated_at'];
const without=(value,keys)=>Object.fromEntries(Object.entries(value).filter(([key])=>!keys.includes(key)));
// L'ordre renvoyé par PostgreSQL varie avec les votes : il est remplacé par un ordre neutre.
const neutral=(a,b)=>(a.number??Infinity)-(b.number??Infinity)||String(a.name).localeCompare(String(b.name))||String(a.id).localeCompare(String(b.id));

function publicEvent(row){
 const event=typeof row.toJSON==='function'?row.toJSON():row;
 if(!resultsHidden(event))return event;
 const view=without(event,eventSecrets);
 if(event.candidates)view.candidates=event.candidates.map(candidate=>without(candidate,candidateSecrets)).sort(neutral);
 return view;
}

// Rangs (ex æquo compris) et total calculés en base sur tous les candidats actifs ; limit ne réduit que la liste renvoyée.
async function ranking(eventId,{limit=null,compact=false}={}){
 const rows=await sequelize.query(`SELECT id,${compact?'':'name,number,photo_url,avatar,'}vote_count,
   rank() OVER (ORDER BY vote_count DESC)::integer AS rank,(sum(vote_count) OVER ())::integer AS total
  FROM candidates WHERE event_id=:eventId AND is_active ORDER BY vote_count DESC,id LIMIT :limit`,
  {replacements:{eventId,limit},type:sequelize.QueryTypes.SELECT,logging:false});
 return {ranking:rows.map(({total,...row})=>row),total:rows[0]?.total||0};
}
const hiddenResponse=res=>res.status(403).json({error:'Résultats masqués par l\'organisateur',code:'RESULTS_HIDDEN'});
module.exports={resultsHidden,publicEvent,ranking,hiddenResponse};
