const db = require('../config/database');
const {Event} = require('../models');

const failure = (message,status = 400) => Object.assign(new Error(message),{status});
const query = async (sql,replacements,transaction) => (await db.query(sql,{replacements,transaction}))[0];
const scope = {type:'campaign_commission',changed:'CAMPAIGN_COMMISSION_CHANGED',noop:'CAMPAIGN_COMMISSION_NOOP'};
const settingsTable='commercial_commission_settings';
const globalEntityId='00000000-0000-4000-8000-000000000015';

function uuid(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) throw failure('Référence invalide');
  return value.toLowerCase();
}
function rate(value) {
  if (!['number','string'].includes(typeof value) || !/^\d{1,2}(\.\d{1,2})?$/.test(String(value)) || Number(value)>50) {
    throw failure('Taux de 0 à 50 % requis, avec deux décimales au maximum');
  }
  return Number(value);
}
function reason(value) {
  if (typeof value !== 'string' || value.trim().length<10 || value.length>1000) throw failure('Motif interne de 10 à 1 000 caractères requis');
  return value.trim();
}
function supplementRate(value) {
  if (!['number','string'].includes(typeof value) || !/^\d{1,3}(\.\d{1,2})?$/.test(String(value)) || Number(value)>999.99) {
    throw failure('Taux de supplément invalide');
  }
  return Number(value);
}
async function resolve(organizerId, campaignOverride=null, transaction) {
  const rows=await query(`SELECT s.default_rate,u.commission_rate_override FROM commercial_commission_settings s
    JOIN users u ON u.id=:organizer WHERE s.singleton`,{organizer:organizerId},transaction);
  if(!rows[0]) throw failure('Configuration des commissions indisponible',503);
  if(campaignOverride!==null && campaignOverride!==undefined) return {commission_rate:Number(campaignOverride),origin:'campaign'};
  if(rows[0].commission_rate_override!==null) return {commission_rate:Number(rows[0].commission_rate_override),origin:'organizer'};
  return {commission_rate:Number(rows[0].default_rate),origin:'global'};
}
async function global() {
  const [row]=await query('SELECT default_rate,updated_at FROM commercial_commission_settings WHERE singleton');
  if(!row) throw failure('Configuration des commissions indisponible',503);
  return {commission_rate:Number(row.default_rate),origin:'global',updated_at:row.updated_at};
}
async function applyInheritedEvents(transaction,organizerId=null) {
  return query(`UPDATE events e SET commission_rate=coalesce(u.commission_rate_override,s.default_rate),updated_at=clock_timestamp()
    FROM users u CROSS JOIN commercial_commission_settings s
    WHERE s.singleton AND u.id=e.organizer_id AND e.commission_rate_override IS NULL
      AND (:organizer IS NULL OR e.organizer_id=:organizer)
      AND NOT EXISTS (SELECT 1 FROM organizer_contracts c WHERE c.event_id=e.id AND c.status='accepted')
      AND (coalesce(u.commission_rate_override,s.default_rate)<=e.commission_rate
        OR NOT EXISTS (SELECT 1 FROM payments p WHERE p.event_id=e.id AND p.status='success'))
    RETURNING e.id`,{organizer:organizerId},transaction);
}
async function setGlobal(actor,input) {
  const next=rate(input.commission_rate);
  const why=reason(input.reason);
  return db.transaction(async transaction=>{
    const [before]=await query('SELECT default_rate FROM commercial_commission_settings WHERE singleton FOR UPDATE',{},transaction);
    if(!before) throw failure('Configuration des commissions indisponible',503);
    const [row]=await query(`UPDATE commercial_commission_settings SET default_rate=:rate,updated_at=now() WHERE singleton RETURNING default_rate,updated_at`,{rate:next},transaction);
    if(!row) throw failure('Configuration des commissions indisponible',503);
    if(Number(before.default_rate)!==Number(row.default_rate)){
      const affected=await applyInheritedEvents(transaction);
      await query(`INSERT INTO transaction_admin_actions(actor_id,actor_name,action,entity_type,entity_id,reason,details)
        VALUES(:actor,:name,'GLOBAL_COMMISSION_CHANGED','commercial_commission',:entity,:reason,CAST(:details AS jsonb))`,
      {actor:actor.id,name:actor.full_name,entity:globalEntityId,reason:why,
        details:JSON.stringify({old_rate:Number(before.default_rate),new_rate:Number(row.default_rate),updated_campaigns:affected.length})},transaction);
    }
    return {commission_rate:Number(row.default_rate),origin:'global',updated_at:row.updated_at};
  });
}
async function setOrganizer(actor,userId,input) {
  const next=input.inherit===true?null:rate(input.commission_rate);
  const why=reason(input.reason);
  return db.transaction(async transaction=>{
    const [before]=await query('SELECT commission_rate_override FROM users WHERE id=:id AND role=\'organizer\' FOR UPDATE',{id:userId},transaction);
    if(!before) throw failure('Organisateur introuvable',404);
    const [user]=await query(`UPDATE users SET commission_rate_override=:rate WHERE id=:id AND role='organizer' RETURNING id,commission_rate_override`,{id:userId,rate:next},transaction);
    if(!user) throw failure('Organisateur introuvable',404);
    const affected=await applyInheritedEvents(transaction,userId);
    await query(`INSERT INTO transaction_admin_actions(actor_id,actor_name,action,entity_type,entity_id,reason,details)
      VALUES(:actor,:name,'ORGANIZER_COMMISSION_CHANGED','organizer_commission',:id,:reason,CAST(:details AS jsonb))`,
    {actor:actor.id,name:actor.full_name,id:userId,reason:why,details:JSON.stringify({old_rate:before.commission_rate_override===null?null:Number(before.commission_rate_override),
      new_rate:user.commission_rate_override===null?null:Number(user.commission_rate_override),updated_campaigns:affected.length})},transaction);
    return resolve(userId,null,transaction);
  });
}
async function organizer(userId) {
  const [row]=await query(`SELECT commission_rate_override FROM users WHERE id=:id AND role='organizer'`,{id:userId});
  if(!row) throw failure('Organisateur introuvable',404);
  return {...await resolve(userId),commission_rate_override:row.commission_rate_override===null?null:Number(row.commission_rate_override)};
}

async function changeLocked(event, actor, input, transaction) {
  const inherited=input.inherit===true;
  const next=inherited?(await resolve(event.organizer_id,null,transaction)).commission_rate:rate(input.commission_rate);
  const previous=Number(event.commission_rate);
  const requestId=input.request_id == null ? null : uuid(input.request_id);
  if (!requestId && next===previous) return {replayed:false};
  const why=reason(input.reason);
  if (requestId) {
    const [prior]=await query(`
      SELECT actor_id,reason,details FROM transaction_admin_actions
      WHERE entity_type=:type AND entity_id=:id AND action IN (:changed,:noop) AND details->>'request_id'=:requestId
      ORDER BY id DESC LIMIT 1
    `,{...scope,id:event.id,requestId},transaction);
    if (prior) {
      if (prior.actor_id!==actor.id || prior.details.new_rate!==next || prior.reason!==why) {
        throw failure('Cette référence correspond à une autre modification',409);
      }
      return {replayed:true};
    }
  }
  if (next!==previous || inherited) {
    const accepted=await query(`SELECT commission_rate FROM organizer_contracts WHERE event_id=:id AND status='accepted' ORDER BY version DESC LIMIT 1`,{id:event.id},transaction);
    if(accepted[0]&&Number(accepted[0].commission_rate)!==next) throw failure('Un contrat accepté fixe actuellement un autre taux. Archivez ce contrat, modifiez la commission, puis faites signer une nouvelle version.',409);
    // Dès le premier vote payé, une hausse passe par l'accord de l'organisateur (commissionChange).
    if(next>previous&&(await query("SELECT 1 FROM payments WHERE event_id=:id AND status='success' LIMIT 1",{id:event.id},transaction)).length)
      throw failure('Des votes sont déjà payés : proposez la hausse depuis la fiche de la campagne, l’organisateur doit l’accepter.',409);
    await event.update({commission_rate:next,commission_rate_override:inherited?null:next},{transaction});
  }
  await query(`
    INSERT INTO transaction_admin_actions(actor_id,actor_name,action,entity_type,entity_id,reason,details)
    VALUES (:actor,:name,:action,:type,:id,:why,CAST(:details AS jsonb))
  `,{actor:actor.id,name:actor.full_name,action:next===previous?scope.noop:scope.changed,
    type:scope.type,id:event.id,why,details:JSON.stringify({old_rate:previous,new_rate:next,request_id:requestId})},transaction);
  return {replayed:false};
}
async function change(eventId,actor,input={}) {
  const id=uuid(eventId);
  uuid(input.request_id);
  return db.transaction(async transaction=>{
    const event=await Event.findByPk(id,{transaction,lock:transaction.LOCK.UPDATE});
    if (!event) throw failure('Campagne introuvable',404);
    if (event.archived_at) throw failure('Campagne archivée : modification interdite',409);
    const result=await changeLocked(event,actor,input,transaction);
    return {event_id:id,commission_rate:Number(event.commission_rate),...await resolve(event.organizer_id,event.commission_rate_override,transaction),...result};
  });
}

async function read(eventId,owner=null,page=1) {
  const id=uuid(eventId);
  const number=Number(page);
  if (!Number.isInteger(number)||number<1||number>10000) throw failure('Page invalide');
  return db.transaction(async transaction=>{
    const event=await Event.findOne({attributes:['id','organizer_id','commission_rate','commission_rate_override'],
      where:owner?{id,organizer_id:owner}:{id},transaction,lock:transaction.LOCK.SHARE});
    if (!event) throw failure('Campagne introuvable',404);
    const fields=owner?'':'actor_id,actor_name,reason,';
    const rows=await query(`
      SELECT ${fields} created_at,details->'old_rate' AS old_rate,details->'new_rate' AS new_rate
      FROM transaction_admin_actions WHERE entity_type=:type AND entity_id=:id AND action=:changed
      ORDER BY id DESC LIMIT :limit OFFSET :offset
    `,{...scope,id,limit:owner?1:51,offset:owner?0:(number-1)*50},transaction);
    const resolved=await resolve(event.organizer_id,event.commission_rate_override,transaction);
    const [accepted]=event.commission_rate_override===null?await query(`SELECT commission_rate FROM organizer_contracts WHERE event_id=:id AND status='accepted'
      ORDER BY version DESC LIMIT 1`,{id},transaction):[];
    const origin=event.commission_rate_override!==null?'campaign':accepted?'contract':resolved.origin;
    const base={event_id:id,commission_rate:Number(event.commission_rate),effective_rate:Number(event.commission_rate),origin,configured_origin:resolved.origin,
      inherited_rate:resolved.commission_rate};
    return owner ? {...base,last_change:rows[0]||null} : {...base,organizer_id:event.organizer_id,
      history:rows.slice(0,50),page:number,has_more:rows.length>50};
  });
}
async function readSupplement(eventId) {
  if (!await require('../services/commercialSupplementSchema').available()) {
    throw require('../services/commercialSupplementSchema').unavailable();
  }
  const id=uuid(eventId);
  const [event]=await query(`SELECT id,commercial_supplement_rate,commercial_supplement_card_enabled,commission_rate FROM events WHERE id=:id`,{id});
  if(!event)throw failure('Campagne introuvable',404);
  const history=await query(`SELECT actor_id,actor_name,reason,created_at,details->'old_rate' AS old_rate,
      details->'new_rate' AS new_rate,details->'old_card_enabled' AS old_card_enabled,
      details->'new_card_enabled' AS new_card_enabled
    FROM transaction_admin_actions WHERE entity_type='campaign_supplement' AND entity_id=:id
      AND action='CAMPAIGN_SUPPLEMENT_CHANGED' ORDER BY id DESC LIMIT 50`,{id});
  const tariff=await require('./votenowFees').mobileVoteTariff();
  return {event_id:id,rate:Number(event.commercial_supplement_rate),card_enabled:event.commercial_supplement_card_enabled===true,
    commission_rate:Number(event.commission_rate),mobile_fee_bps:Number(tariff.rate_bps),history};
}
async function setSupplement(eventId,actor,input={}) {
  if (!await require('../services/commercialSupplementSchema').available()) {
    throw require('../services/commercialSupplementSchema').unavailable();
  }
  const id=uuid(eventId),next=supplementRate(input.rate),card=input.card_enabled;
  if(typeof card!=='boolean')throw failure('Choisissez si le supplément s’applique aux votes Card.');
  const why=reason(input.reason);
  return db.transaction(async transaction=>{
    const [before]=await query(`SELECT commercial_supplement_rate,commercial_supplement_card_enabled FROM events WHERE id=:id FOR UPDATE`,{id},transaction);
    if(!before)throw failure('Campagne introuvable',404);
    const oldRate=Number(before.commercial_supplement_rate),oldCard=before.commercial_supplement_card_enabled===true;
    if(oldRate===next&&oldCard===card)return {event_id:id,rate:oldRate,card_enabled:oldCard,unchanged:true};
    await query(`INSERT INTO transaction_admin_actions(actor_id,actor_name,action,entity_type,entity_id,reason,details)
      VALUES(:actor,:name,'CAMPAIGN_SUPPLEMENT_CHANGED','campaign_supplement',:id,:reason,CAST(:details AS jsonb))`,
      {actor:actor.id,name:actor.full_name,id,reason:why,details:JSON.stringify({old_rate:oldRate,new_rate:next,
        old_card_enabled:oldCard,new_card_enabled:card})},transaction);
    const [updated]=await query(`UPDATE events SET commercial_supplement_rate=:rate,
      commercial_supplement_card_enabled=:card,updated_at=clock_timestamp() WHERE id=:id
      RETURNING commercial_supplement_rate,commercial_supplement_card_enabled`,{id,rate:next,card},transaction);
    return {event_id:id,rate:Number(updated.commercial_supplement_rate),card_enabled:updated.commercial_supplement_card_enabled};
  });
}
module.exports={change,changeLocked,read,resolve,global,setGlobal,setOrganizer,organizer,rate,readSupplement,setSupplement};
