const db = require('../config/database');
const {monotonicFactory} = require('ulid');
const {createHash} = require('node:crypto');
const id = monotonicFactory();
const read = (sql,bind=[],transaction) => db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one = async (...args) => (await read(...args))[0];
const fail = (message,status=400) => Object.assign(new Error(message),{status});
const ref = value => {
  if(typeof value!=='string'||!/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value)) throw fail('Référence de contrat invalide.');
  return value;
};
const string = (value,max) => {
  if(typeof value!=='string'||!value.trim()||value.length>max||value.includes('\0')) throw fail('Vérifiez le titre et le contenu.');
  return value.trim();
};
const platformFields = ['votenow_name','votenow_address','votenow_registration','votenow_email'];
const customFields = ['financial_terms','party_obligations','withdrawal_terms','contract_start','contract_end','contract_duration'];
const contextFields = ['organizer_name','organizer_email','organizer_phone','campaign_title','campaign_start','campaign_end','commission_rate','contract_reference','contract_version'];
function variables(value={},keys) {
  if(!value||typeof value!=='object'||Array.isArray(value)) throw fail('Variables de contrat invalides.');
  return Object.fromEntries(keys.map(key=>{
    const entry=value[key]??'';
    if(typeof entry!=='string'||entry.length>20000||entry.includes('\0')) throw fail('Variable de contrat invalide.');
    return [key,entry.trim()];
  }));
}
const fields = [...platformFields,...customFields,...contextFields];
function render(body,values) {
  let expanded=body.length;
  return body.replace(/\{\{([^{}]+)\}\}/g,(_,name)=>{
    const key=name.trim();
    if(!fields.includes(key)||values[key]==null||values[key]==='') throw fail('Renseignez la variable {{'+key+'}}.');
    const value=String(values[key]);
    expanded+=value.length;
    if(expanded>250000) throw fail('Le document est trop long.');
    return value;
  });
}
const snapshotDigest = (title,body) => createHash('sha256').update(JSON.stringify([title,body])).digest('hex');
const settings = transaction => one('SELECT required,default_template,platform FROM organizer_contract_settings WHERE singleton',[],transaction);
const templates = () => read('SELECT id,title,body,archived_at FROM organizer_contract_templates ORDER BY archived_at NULLS FIRST,title,id');
async function settingsUpdate(input) {
  if(typeof input.required!=='boolean') throw fail('Choisissez une politique de publication.');
  const template = input.default_template ? ref(input.default_template) : null;
  return db.transaction(async transaction=>{
    await one('SELECT singleton FROM organizer_contract_settings WHERE singleton FOR UPDATE',[],transaction);
    if(template&&!await one('SELECT id FROM organizer_contract_templates WHERE id=$1 AND archived_at IS NULL',[template],transaction)) throw fail('Modèle indisponible.',409);
    return one('UPDATE organizer_contract_settings SET required=$1,default_template=$2,platform=$3::jsonb WHERE singleton RETURNING required,default_template,platform',
      [input.required,template,JSON.stringify(variables(input.platform,platformFields))],transaction);
  });
}
async function templateSave(input,key) {
  const title=string(input.title,180),body=string(input.body,100000);
  const row=key?await one('UPDATE organizer_contract_templates SET title=$2,body=$3 WHERE id=$1 AND archived_at IS NULL RETURNING *',[ref(key),title,body]):
    await one('INSERT INTO organizer_contract_templates(id,title,body) VALUES($1,$2,$3) RETURNING *',[id(),title,body]);
  if(!row) throw fail('Modèle indisponible.',404);
  return row;
}
async function templateArchive(key) {
  return db.transaction(async transaction=>{
    await one('SELECT singleton FROM organizer_contract_settings WHERE singleton FOR UPDATE',[],transaction);
    const row=await one('UPDATE organizer_contract_templates SET archived_at=now() WHERE id=$1 AND archived_at IS NULL RETURNING id',[ref(key)],transaction);
    if(!row) throw fail('Modèle indisponible.',404);
    await read('UPDATE organizer_contract_settings SET default_template=NULL WHERE default_template=$1',[key],transaction);
    return row;
  });
}
const pageOf = value => Math.max(1,Math.min(10000,parseInt(value,10)||1));
async function list(user,query,admin) {
  const rows = await read(`SELECT c.id,c.title,c.version,c.status,c.created_at,c.sent_at,e.title AS campaign_title,
     u.full_name AS organizer_name FROM organizer_contracts c JOIN events e ON e.id=c.event_id JOIN users u ON u.id=c.organizer_id
     WHERE ($1::uuid IS NULL OR (c.organizer_id=$1 AND c.sent_at IS NOT NULL))
     AND ($2='' OR strpos(lower(concat_ws(' ',c.title,e.title,u.full_name,u.email,c.id)),lower($2))>0)
     ORDER BY c.id DESC LIMIT 26 OFFSET $3`,[admin?null:user.id,String(query.q||'').trim().slice(0,150),(pageOf(query.page)-1)*25]);
  return {items:rows.slice(0,25),has_more:rows.length>25};
}
async function campaigns(query) {
  return read(`SELECT e.id,e.status,coalesce(nullif(s.data#>>'{basics,title}',''),e.title) AS title,u.full_name AS organizer_name
    FROM events e JOIN users u ON u.id=e.organizer_id LEFT JOIN campaign_setups s ON s.event_id=e.id AND s.published_at IS NULL
    WHERE e.archived_at IS NULL AND ($1='' OR strpos(lower(concat_ws(' ',e.title,s.data#>>'{basics,title}',u.full_name,u.email)),lower($1))>0)
    ORDER BY e.created_at DESC LIMIT 30`,[String(query.q||'').trim().slice(0,150)]);
}
async function lockedCampaign(event,transaction) {
  if(typeof event!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(event)) throw fail('Choisissez une campagne.');
  const row=await one('SELECT id,organizer_id,title,starts_at,ends_at,commission_rate,archived_at FROM events WHERE id=$1 FOR UPDATE',[event],transaction);
  if(!row) throw fail('Campagne introuvable.',404);
  return row;
}
async function detail(user,key,admin,transaction) {
  const row=await one(`SELECT c.*,e.title AS campaign_title,u.full_name AS organizer_name FROM organizer_contracts c
    JOIN events e ON e.id=c.event_id JOIN users u ON u.id=c.organizer_id
    WHERE c.id=$1 AND ($2::uuid IS NULL OR (c.organizer_id=$2 AND c.sent_at IS NOT NULL))`,[ref(key),admin?null:user.id],transaction);
  if(!row) throw fail('Contrat introuvable.',404);
  const history=await read(`SELECT a.action,a.occurred_at,a.document_digest,u.full_name AS actor
    FROM organizer_contract_events a JOIN users u ON u.id=a.actor_id WHERE a.contract_id=$1
    AND ($2 OR a.action<>'draft') ORDER BY a.occurred_at,a.id`,[key,admin],transaction);
  const {event_id,organizer_id,variables:custom,body,...visible}=row;
  return {...visible,...(admin?{body,variables:custom,event_id}:{}),history};
}
const record = (row,action,user,transaction) => read(
  'INSERT INTO organizer_contract_events(id,contract_id,action,actor_id,document_digest) VALUES($1,$2,$3,$4,$5)',
  [id(),row.id,action,user.id,row.digest||null],transaction);
async function draft(user,input,key) {
  return db.transaction(async transaction=>{
    const previous=key?await one('SELECT event_id FROM organizer_contracts WHERE id=$1',[ref(key)],transaction):null;
    if(key&&!previous) throw fail('Contrat introuvable.',404);
    const event=await lockedCampaign(previous?.event_id||input.event_id,transaction);
    if(event.archived_at) throw fail('Campagne archivée.',409);
    const templateId=input.template || (!key&&(input.title==null||input.body==null) ? (await settings(transaction)).default_template : null);
    const template=templateId?await one('SELECT title,body FROM organizer_contract_templates WHERE id=$1 AND archived_at IS NULL',[ref(templateId)],transaction):null;
    if(templateId&&!template) throw fail('Modèle indisponible.',404);
    const data=[string(input.title??template?.title,180),string(input.body??template?.body,100000),
      JSON.stringify(variables(input.variables,customFields))];
    const row=key ? await one(`UPDATE organizer_contracts SET title=$2,body=$3,variables=$4::jsonb WHERE id=$1 AND status='draft' RETURNING *`,[key,...data],transaction)
      : await one(`INSERT INTO organizer_contracts(id,title,body,variables,event_id,organizer_id,version)
         SELECT $1,$2,$3,$4::jsonb,$5,$6,coalesce(max(version),0)+1 FROM organizer_contracts WHERE event_id=$5 RETURNING *`,
        [id(),...data,event.id,event.organizer_id],transaction);
    if(!row) throw fail('Créez une nouvelle version pour modifier ce contrat.',409);
    if(!key) await record(row,'draft',user,transaction);
    return detail(user,row.id,true,transaction);
  });
}
async function transition(user,key,action,input,admin) {
  return db.transaction(async transaction=>{
    const initial=await detail(user,key,admin,transaction);
    const {event_id}=await one('SELECT event_id FROM organizer_contracts WHERE id=$1',[key],transaction);
    const event=await lockedCampaign(event_id,transaction);
    const row=await one('SELECT * FROM organizer_contracts WHERE id=$1 FOR UPDATE',[key],transaction);
    if(action==='pending'&&admin) {
      if(row.status!=='draft'||event.archived_at||row.organizer_id!==event.organizer_id) throw fail('Ce contrat ne peut plus être envoyé.',409);
      if(await one('SELECT id FROM organizer_contracts WHERE event_id=$1 AND version>$2 AND sent_at IS NOT NULL',[event.id,row.version],transaction))
        throw fail('Une version plus récente a déjà été envoyée.',409);
      const owner=await one('SELECT full_name,email,phone FROM users WHERE id=$1',[event.organizer_id],transaction);
      const configuration=await settings(transaction);
      const setup=await one('SELECT data FROM campaign_setups WHERE event_id=$1 AND published_at IS NULL',[event.id],transaction);
      const basics=setup?.data?.basics||event;
      const date=value=>value?new Date(value).toISOString().slice(0,10):'';
      const rendered=render(row.body,{...configuration.platform,...row.variables,organizer_name:owner.full_name,organizer_email:owner.email,
        organizer_phone:owner.phone,campaign_title:basics.title,campaign_start:date(basics.starts_at),campaign_end:date(basics.ends_at),
        commission_rate:event.commission_rate,contract_reference:row.id,contract_version:row.version});
      const updated=await one(`UPDATE organizer_contracts SET status='pending',sent_at=clock_timestamp(),rendered=$2,digest=$3,commission_rate=$4
        WHERE id=$1 RETURNING *`,[key,rendered,snapshotDigest(row.title,rendered),event.commission_rate],transaction);
      const replaced=await read("UPDATE organizer_contracts SET status='cancelled' WHERE event_id=$1 AND id<>$2 AND status='pending' RETURNING *",[event.id,key],transaction);
      for(const older of replaced) await record(older,'cancelled',user,transaction);
      await record(updated,action,user,transaction);
      return detail(user,key,true,transaction);
    }
    const decision=!admin&&['accepted','refused'].includes(action);
    if(decision&&action==='accepted'&&Number(row.commission_rate)!==Number(event.commission_rate))
      throw fail('Le taux de commission a changé depuis l’envoi. Une nouvelle version du contrat est requise.',409);
    const allowed=decision ? row.status==='pending'&&input.confirmed===true&&input.digest===initial.digest
      : admin&&((action==='cancelled'&&['draft','pending'].includes(row.status))||
        (action==='archived'&&['draft','cancelled','accepted','refused'].includes(row.status)));
    if(!allowed) throw fail('Action indisponible. Rechargez le contrat et vérifiez la version.',409);
    await read('UPDATE organizer_contracts SET status=$2 WHERE id=$1',[key,action],transaction);
    await record(row,action,user,transaction);
    return detail(user,key,admin,transaction);
  });
}
function publicationFailure(error) {
  return error.original?.constraint==='organizer_contract_before_publish';
}
const publicationMessage='La campagne nécessite un contrat accepté pour cette version et ce taux de commission.';
module.exports={settings,settingsUpdate,templates,templateSave,templateArchive,list,campaigns,detail,draft,transition,
  fields,platformFields,customFields,publicationFailure,publicationMessage};
