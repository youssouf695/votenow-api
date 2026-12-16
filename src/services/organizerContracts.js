const db = require('../config/database');
const {monotonicFactory} = require('ulid');
const {createHash} = require('node:crypto');
const contractPdf=require('./contractPdf');
const id = monotonicFactory();
const read = (sql,bind=[],transaction) => db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one = async (...args) => (await read(...args))[0];
const fail = (message,status=400) => Object.assign(new Error(message),{status});
async function schemaColumns(transaction) {
  const rows=await read(`SELECT table_name,column_name,is_nullable FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name IN ('organizer_contract_settings','organizer_contracts','organizer_contract_events')`,[],transaction);
  return new Map(rows.map(row=>[`${row.table_name}.${row.column_name}`,row.is_nullable]));
}
const has=(schema,table,column)=>schema.has(`${table}.${column}`);
const uuid = value => typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)?value:null;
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
const partnerFields=['partner_name','partner_email','referral_code','agreement_reference','agreement_version','effective_date','eligible_share_percent','eligibility_scope','eligible_campaigns','eligibility_duration','agreement_duration_sentence'];
const signatureConsents=['read_full_contract','authority','financial_terms','electronic_signature'];
function variables(value={},keys) {
  if(!value||typeof value!=='object'||Array.isArray(value)) throw fail('Variables de contrat invalides.');
  return Object.fromEntries(keys.map(key=>{
    const entry=value[key]??'';
    if(typeof entry!=='string'||entry.length>20000||entry.includes('\0')) throw fail('Variable de contrat invalide.');
    return [key,entry.trim()];
  }));
}
const fields = [...platformFields,...customFields,...contextFields];
function render(body,values,allowedFields=fields) {
  let expanded=body.length;
  return body.replace(/\{\{([^{}]+)\}\}/g,(_,name)=>{
    const key=name.trim();
    if(!allowedFields.includes(key)||values[key]==null||values[key]==='') throw fail('Renseignez la variable {{'+key+'}}.');
    const value=String(values[key]);
    expanded+=value.length;
    if(expanded>250000) throw fail('Le document est trop long.');
    return value;
  });
}
const snapshotDigest = (title,body) => createHash('sha256').update(JSON.stringify([title,body])).digest('hex');
async function settings(transaction,schema) {
  const current=schema||await schemaColumns(transaction);
  const row=await one(`SELECT required,default_template,platform${has(current,'organizer_contract_settings','default_variables')?',default_variables':' ,\'{}\'::jsonb AS default_variables'}
    FROM organizer_contract_settings WHERE singleton`,[],transaction);
  return row?{...row,signature_capable:has(current,'organizer_contracts','signed_at')}:row;
}
const templates = () => read('SELECT id,title,body,archived_at FROM organizer_contract_templates ORDER BY archived_at NULLS FIRST,title,id');
async function settingsUpdate(input) {
  if(input.required!==true) throw fail('La signature du contrat est obligatoire avant la première publication.');
  const template = input.default_template ? ref(input.default_template) : null;
  return db.transaction(async transaction=>{
    const schema=await schemaColumns(transaction);
    await one('SELECT singleton FROM organizer_contract_settings WHERE singleton FOR UPDATE',[],transaction);
    if(template&&!await one('SELECT id FROM organizer_contract_templates WHERE id=$1 AND archived_at IS NULL',[template],transaction)) throw fail('Modèle indisponible.',409);
    if(has(schema,'organizer_contract_settings','default_variables')) return one('UPDATE organizer_contract_settings SET required=$1,default_template=$2,platform=$3::jsonb,default_variables=$4::jsonb WHERE singleton RETURNING required,default_template,platform,default_variables',
      [input.required,template,JSON.stringify(variables(input.platform,platformFields)),JSON.stringify(variables(input.default_variables,customFields))],transaction);
    const row=await one('UPDATE organizer_contract_settings SET required=$1,default_template=$2,platform=$3::jsonb WHERE singleton RETURNING required,default_template,platform',
      [input.required,template,JSON.stringify(variables(input.platform,platformFields))],transaction);
    return {...row,default_variables:{},signature_capable:false};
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
  const schema=await schemaColumns();
  const signatureColumns=`${has(schema,'organizer_contracts','signed_at')?'c.signed_at':'NULL::timestamptz AS signed_at'},${has(schema,'organizer_contracts','commission_origin')?'c.commission_origin':'NULL::text AS commission_origin'}`;
  const rows = await read(`SELECT c.id,c.title,c.version,c.status,c.created_at,c.sent_at,${signatureColumns},c.commission_rate,e.title AS campaign_title,
     u.full_name AS organizer_name FROM organizer_contracts c JOIN events e ON e.id=c.event_id JOIN users u ON u.id=c.organizer_id
     WHERE ($1::uuid IS NULL OR (c.organizer_id=$1 AND c.sent_at IS NOT NULL))
     AND ($2='' OR strpos(lower(concat_ws(' ',c.title,e.title,u.full_name,u.email,c.id)),lower($2))>0)
     AND ($4::uuid IS NULL OR c.event_id=$4)
     ORDER BY c.id DESC LIMIT 26 OFFSET $3`,[admin?null:user.id,String(query.q||'').trim().slice(0,150),(pageOf(query.page)-1)*25,query.event_id?uuid(query.event_id):null]);
  return {items:rows.slice(0,25),has_more:rows.length>25,signature_capable:has(schema,'organizer_contracts','signed_at')};
}
async function campaigns(query) {
  return read(`SELECT e.id,e.status,coalesce(nullif(s.data#>>'{basics,title}',''),e.title) AS title,u.full_name AS organizer_name
    FROM events e JOIN users u ON u.id=e.organizer_id LEFT JOIN campaign_setups s ON s.event_id=e.id AND s.published_at IS NULL
    WHERE e.archived_at IS NULL AND ($1='' OR strpos(lower(concat_ws(' ',e.title,s.data#>>'{basics,title}',u.full_name,u.email)),lower($1))>0)
    ORDER BY e.created_at DESC LIMIT 30`,[String(query.q||'').trim().slice(0,150)]);
}
async function lockedCampaign(event,transaction) {
  if(typeof event!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(event)) throw fail('Choisissez une campagne.');
  const row=await one(`SELECT e.id,e.organizer_id,e.title,e.starts_at,e.ends_at,e.commission_rate,e.commission_rate_override,
    u.commission_rate_override AS organizer_commission_override,e.archived_at FROM events e JOIN users u ON u.id=e.organizer_id
    WHERE e.id=$1 FOR UPDATE OF e`,[event],transaction);
  if(!row) throw fail('Campagne introuvable.',404);
  return row;
}
async function detail(user,key,admin,transaction) {
  const schema=await schemaColumns(transaction);
  const row=await one(`SELECT c.*,e.title AS campaign_title,u.full_name AS organizer_name FROM organizer_contracts c
    JOIN events e ON e.id=c.event_id JOIN users u ON u.id=c.organizer_id
    WHERE c.id=$1 AND ($2::uuid IS NULL OR (c.organizer_id=$2 AND c.sent_at IS NOT NULL))`,[ref(key),admin?null:user.id],transaction);
  if(!row) throw fail('Contrat introuvable.',404);
  const actor=has(schema,'organizer_contract_events','actor_label')?"coalesce(a.actor_label,u.full_name,'VoteNow')":"u.full_name";
  const history=await read(`SELECT a.action,a.occurred_at,a.document_digest,${actor} AS actor
    FROM organizer_contract_events a LEFT JOIN users u ON u.id=a.actor_id WHERE a.contract_id=$1
    AND ($2 OR a.action<>'draft') ORDER BY a.occurred_at,a.id`,[key,admin],transaction);
  const {event_id,organizer_id,variables:custom,body,signed_pdf,...visible}=row;
  return {...visible,...(admin?{body,variables:custom,event_id}:{}),history,signature_capable:has(schema,'organizer_contracts','signed_at')};
}
async function record(row,action,user,transaction) {
  const schema=await schemaColumns(transaction);
  if(has(schema,'organizer_contract_events','actor_label'))return read(
    'INSERT INTO organizer_contract_events(id,contract_id,action,actor_id,document_digest,actor_label) VALUES($1,$2,$3,$4,$5,$6)',
    [id(),row.id,action,user?.id||null,row.digest||null,user?.full_name||(!user?'VoteNow':null)],transaction);
  if(!user)return null;
  return read('INSERT INTO organizer_contract_events(id,contract_id,action,actor_id,document_digest) VALUES($1,$2,$3,$4,$5)',
    [id(),row.id,action,user.id,row.digest||null],transaction);
}

async function createForCampaign(eventId,transaction) {
  const event=await one(`SELECT e.id,e.organizer_id,e.title,e.starts_at,e.ends_at,e.commission_rate,e.commission_rate_override,
    u.commission_rate_override AS organizer_commission_override,e.archived_at FROM events e JOIN users u ON u.id=e.organizer_id
    WHERE e.id=$1 FOR UPDATE OF e`,[eventId],transaction);
  if(!event||event.archived_at)throw fail('Campagne introuvable ou archivée.',404);
  const existing=await one('SELECT id FROM organizer_contracts WHERE event_id=$1 AND sent_at IS NOT NULL ORDER BY version DESC LIMIT 1',[eventId],transaction);
  if(existing)return existing.id;
  const configuration=await settings(transaction);
  const template=configuration?.default_template?await one('SELECT id,title,body FROM organizer_contract_templates WHERE id=$1 AND archived_at IS NULL',[configuration.default_template],transaction):null;
  if(!template)throw fail('Le modèle standard des contrats doit être configuré par VoteNow avant de créer cette campagne.',503);
  const owner=await one('SELECT full_name,email,phone FROM users WHERE id=$1',[event.organizer_id],transaction);
  const date=value=>value?new Date(value).toISOString().slice(0,10):'';
  const contractId=id(),versionRow=await one('SELECT coalesce(max(version),0)+1 AS version FROM organizer_contracts WHERE event_id=$1',[eventId],transaction);
  const custom=variables(configuration.default_variables,customFields);
  const merged={...configuration.platform,...custom,organizer_name:owner.full_name,organizer_email:owner.email,
    organizer_phone:owner.phone,campaign_title:event.title,campaign_start:date(event.starts_at),campaign_end:date(event.ends_at),
    commission_rate:event.commission_rate,contract_reference:contractId,contract_version:String(versionRow.version)};
  const rendered=render(template.body,merged),digest=snapshotDigest(template.title,rendered);
  const commissionOrigin=event.commission_rate_override!==null?'campaign':event.organizer_commission_override!==null?'organizer':'standard';
  const currentSchema=await schemaColumns(transaction);
  const row=has(currentSchema,'organizer_contracts','commission_origin')
    ?await one(`INSERT INTO organizer_contracts(id,event_id,organizer_id,version,title,body,variables,status,sent_at,rendered,digest,commission_rate,commission_origin)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,'pending',clock_timestamp(),$8,$9,$10,$11) RETURNING id,title,version,status,sent_at,digest,commission_rate,commission_origin`,
      [contractId,eventId,event.organizer_id,versionRow.version,template.title,template.body,JSON.stringify(custom),rendered,digest,event.commission_rate,commissionOrigin],transaction)
    :await one(`INSERT INTO organizer_contracts(id,event_id,organizer_id,version,title,body,variables,status,sent_at,rendered,digest,commission_rate)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,'pending',clock_timestamp(),$8,$9,$10) RETURNING id,title,version,status,sent_at,digest,commission_rate`,
      [contractId,eventId,event.organizer_id,versionRow.version,template.title,template.body,JSON.stringify(custom),rendered,digest,event.commission_rate],transaction);
  if(has(currentSchema,'organizer_contract_events','actor_label'))await record(row,'generated',null,transaction);
  return row.id;
}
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
    const schema=await schemaColumns(transaction);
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
      const commissionOrigin=event.commission_rate_override!==null?'campaign':event.organizer_commission_override!==null?'organizer':'standard';
      const updated=has(schema,'organizer_contracts','commission_origin')
        ?await one(`UPDATE organizer_contracts SET status='pending',sent_at=clock_timestamp(),rendered=$2,digest=$3,commission_rate=$4,commission_origin=$5
          WHERE id=$1 RETURNING *`,[key,rendered,snapshotDigest(row.title,rendered),event.commission_rate,commissionOrigin],transaction)
        :await one(`UPDATE organizer_contracts SET status='pending',sent_at=clock_timestamp(),rendered=$2,digest=$3,commission_rate=$4
          WHERE id=$1 RETURNING *`,[key,rendered,snapshotDigest(row.title,rendered),event.commission_rate],transaction);
      const replaced=await read(`UPDATE organizer_contracts SET status='${has(schema,'organizer_contracts','signed_at')?'replaced':'cancelled'}'
        WHERE event_id=$1 AND id<>$2 AND status='pending' RETURNING *`,[event.id,key],transaction);
      for(const older of replaced) await record(older,has(schema,'organizer_contracts','signed_at')?'replaced':'cancelled',user,transaction);
      await record(updated,action,user,transaction);
      return detail(user,key,true,transaction);
    }
    if(!admin&&action==='accepted'){
      if(!has(schema,'organizer_contracts','signed_at'))throw fail('La signature électronique est temporairement indisponible pendant la mise à niveau des contrats.',503);
      const consentKeys=signatureConsents;
      const consents=Object.fromEntries(consentKeys.map(name=>[name,input.consents?.[name]===true]));
      if(Object.values(consents).some(value=>!value))throw fail('Confirmez chaque déclaration avant de signer le contrat.',422);
      if(row.status==='accepted'&&row.signed_at&&input.digest===row.digest)return detail(user,key,false,transaction);
      if(row.status!=='pending'||input.confirmed!==true||input.digest!==initial.digest)
        throw fail('Le contrat a changé. Relisez sa version intégrale avant de signer.',409);
      if(Number(row.commission_rate)!==Number(event.commission_rate))
        throw fail('Le taux de commission a changé depuis l’envoi. Une nouvelle version du contrat est requise.',409);
      const signer=await one('SELECT id,full_name,email FROM users WHERE id=$1 AND id=$2 FOR UPDATE',[user.id,row.organizer_id],transaction);
      if(!signer?.full_name||!signer.email)throw fail('Les informations vérifiées du signataire sont indisponibles.',409);
      const signedAt=new Date().toISOString();
      const signature={signer_name:signer.full_name,signer_email:signer.email,signed_at:signedAt,document_digest:row.digest};
      const pdf=await contractPdf.generate({...row,campaign_title:event.title,organizer_name:signer.full_name},signature);
      if(pdf.length>4_000_000)throw fail('Le PDF signé dépasse la taille autorisée.',413);
      const pdfDigest=createHash('sha256').update(pdf).digest('hex');
      const evidence={authenticated_user_id:user.id,signer_name:signer.full_name,signer_email:signer.email,
        signed_at:signedAt,document_digest:row.digest,pdf_digest:pdfDigest,consents};
      const updated=await one(`UPDATE organizer_contracts SET status='accepted',signer_id=$2,signer_name=$3,signer_email=$4,
        signed_at=$5,consents=$6::jsonb,signature_evidence=$7::jsonb,signed_pdf=$8,signed_pdf_digest=$9
        WHERE id=$1 AND status='pending' RETURNING id,digest`,
        [key,signer.id,signer.full_name,signer.email,signedAt,JSON.stringify(consents),JSON.stringify(evidence),pdf,pdfDigest],transaction);
      if(!updated)throw fail('Le contrat a déjà changé de statut.',409);
      await record(updated,'accepted',user,transaction);
      return detail(user,key,false,transaction);
    }
    const decision=!admin&&['accepted','refused'].includes(action);
    if(decision&&action==='accepted'&&Number(row.commission_rate)!==Number(event.commission_rate))
      throw fail('Le taux de commission a changé depuis l’envoi. Une nouvelle version du contrat est requise.',409);
    const allowed=decision ? row.status==='pending'&&input.confirmed===true&&input.digest===initial.digest
      : admin&&((action==='cancelled'&&['draft','pending'].includes(row.status))||
        (action==='archived'&&['draft','cancelled',...(has(schema,'organizer_contracts','signed_at')?['replaced']:[]),'accepted','refused'].includes(row.status)));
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
async function standard(user) {
  const [configuration,template,commission]=await Promise.all([
    settings(),
    one(`SELECT t.id,t.title,t.body FROM organizer_contract_templates t JOIN organizer_contract_settings s ON s.default_template=t.id
      WHERE s.singleton AND t.archived_at IS NULL`),
    one('SELECT default_rate FROM commercial_commission_settings WHERE singleton')
  ]);
  if(!template)throw fail('Le modèle standard des contrats n’est pas encore disponible.',404);
  return {type:'standard_template',title:template.title,body:template.body,commission_rate:Number(commission?.default_rate??15),
    requires_signature:Boolean(configuration?.required)};
}
async function download(user,key,admin) {
  const row=await one(`SELECT c.*,e.title AS campaign_title,u.full_name AS organizer_name FROM organizer_contracts c
    JOIN events e ON e.id=c.event_id JOIN users u ON u.id=c.organizer_id
    WHERE c.id=$1 AND ($2::uuid IS NULL OR (c.organizer_id=$2 AND c.sent_at IS NOT NULL))`,[ref(key),admin?null:user.id]);
  if(!row)throw fail('Contrat introuvable.',404);
  const contract=row;
  if(!contract.rendered)throw fail('Le contrat n’a pas encore été envoyé.',409);
  if(contract.signed_pdf&&contract.signed_at){
    const actual=createHash('sha256').update(contract.signed_pdf).digest('hex');
    if(actual!==String(contract.signed_pdf_digest||'').trim())throw fail('Le PDF archivé ne correspond pas à sa preuve de signature.',503);
    return {buffer:contract.signed_pdf,filename:pdfFilename(contract,true),signed:true};
  }
  const pdf=await contractPdf.generate(contract,null);
  return {buffer:pdf,filename:pdfFilename(contract,false),signed:false};
}
function pdfFilename(contract,signed) {
  const slug=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9]+/g,'_').replace(/^_|_$/g,'').slice(0,50)||'Organisateur';
  return `VoteNow_Contrat_${slug(contract.organizer_name)}_${slug(contract.campaign_title)}${signed?'_signe':''}.pdf`;
}
module.exports={settings,settingsUpdate,templates,templateSave,templateArchive,list,campaigns,detail,draft,transition,standard,download,createForCampaign,
  fields,platformFields,customFields,partnerFields,signatureConsents,renderTemplate:render,publicationFailure,publicationMessage};
