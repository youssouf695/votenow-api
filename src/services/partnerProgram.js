const db=require('../config/database');
const {monotonicFactory}=require('ulid');
const {randomBytes,createHash}=require('node:crypto');
const contractPdf=require('./contractPdf');
const contractService=require('./organizerContracts');
const id=monotonicFactory();
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await read(...args))[0];
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const consents=contractService.signatureConsents;
const codeAlphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function code(){const bytes=randomBytes(12);let out='';for(let i=0;i<10;i++)out+=codeAlphabet[bytes[i]%codeAlphabet.length];return out;}
function cleanCode(value){return typeof value==='string'?value.trim().toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,24):'';}
async function schemaReady(transaction){
 const row=await one(`SELECT count(*)::integer AS n FROM information_schema.columns WHERE table_schema=current_schema()
  AND table_name='organizer_contracts' AND column_name IN ('signed_at','signature_evidence','signed_pdf')`,[],transaction);
 return Number(row?.n)===3;
}
async function financeTermsReady(transaction){
 const row=await one(`SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema=current_schema()
  AND table_name='partner_agreements' AND column_name IN ('policy_version','reward_share_bps','scope_type','campaign_limit','duration_days','duration_unlimited'))=6
  AND to_regclass('partner_commission_entries') IS NOT NULL AS ready`,[],transaction);
 return Boolean(row?.ready);
}
async function emailPreferenceReady(transaction){
 return Boolean((await one(`SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema()
  AND table_name='partners' AND column_name='email_notifications_enabled') AS ready`,[],transaction))?.ready);
}
// Un schéma migré le reste : seul un résultat entièrement positif est mémorisé,
// pour qu'une migration appliquée à chaud soit détectée sans redémarrage.
let migratedSchema=null;
async function dashboardReadiness(){
 if(migratedSchema)return migratedSchema;
 const [signatureReady,financeReady,emailReady]=await Promise.all([schemaReady(),financeTermsReady(),emailPreferenceReady()]);
 const state={signatureReady,financeReady,emailReady};
 if(signatureReady&&financeReady&&emailReady)migratedSchema=state;
 return state;
}
function publicLink(slug){const base=require('../config/env').clientUrl;return new URL(`/events/${encodeURIComponent(slug)}`,base).toString();}
async function programSettings(transaction){return one('SELECT * FROM partner_program_settings WHERE singleton'+(transaction?' FOR SHARE':''),[],transaction);}
async function validateReferral(value,transaction){
 const referral=cleanCode(value);if(!referral)return null;
 if(referral.length<8)throw fail('Code de parrainage invalide.',422);
 const partner=await one(`SELECT p.id,p.user_id,p.status,u.email,u.phone FROM partners p JOIN users u ON u.id=p.user_id
   WHERE p.referral_code=$1`,[referral],transaction);
 const policy=await programSettings(transaction);
 if(!policy?.enabled||!partner||partner.status!=='active'||!await financeTermsReady(transaction))throw fail('Ce code de parrainage est indisponible.',422);
 return partner;
}
async function validateRegistrationCode(value,registering){
 try{
  const partner=await validateReferral(value);
  if(partner&&(partner.email.toLowerCase()===registering.email.toLowerCase()||
    (registering.phone&&String(partner.phone||'').replace(/\D/g,'')===String(registering.phone).replace(/\D/g,''))))
   throw fail('Le parrainage de son propre compte est interdit.',422);
  return partner?partner.id:null;
 }catch(error){if(error.status===422)error.code='REFERRAL_INVALID';throw error;}
}
async function attachReferral(userId,value,source,transaction){
 const referral=cleanCode(value);if(!referral)return null;
 const partner=await one(`SELECT p.id,p.user_id,p.status,u.email,u.phone FROM partners p JOIN users u ON u.id=p.user_id WHERE p.referral_code=$1 FOR UPDATE OF p`,[referral],transaction);
 const policy=await programSettings(transaction);
 if(!policy?.enabled||partner?.status!=='active'||!await financeTermsReady(transaction))return null;
 const user=await one('SELECT email,phone,role FROM users WHERE id=$1',[userId],transaction);
 if(user?.role!=='organizer')throw fail('Le parrainage concerne uniquement les comptes organisateur.',422);
 if(partner.user_id===userId||partner.email.toLowerCase()===String(user?.email||'').toLowerCase()||
  (partner.phone&&String(partner.phone).replace(/\D/g,'')===String(user?.phone||'').replace(/\D/g,'')))
  throw fail('Le parrainage de son propre compte est interdit.',422);
 const row=await one(`INSERT INTO partner_referrals(id,partner_id,organizer_id,source) VALUES($1,$2,$3,$4)
   ON CONFLICT(organizer_id) DO NOTHING RETURNING id,partner_id`,[id(),partner.id,userId,source],transaction);
 if(!row){const existing=await one('SELECT partner_id FROM partner_referrals WHERE organizer_id=$1',[userId],transaction);
  if(existing?.partner_id!==partner.id)throw fail('Ce compte est déjà rattaché à un partenaire.',409);return existing;}
 await read(`INSERT INTO partner_notifications(partner_id,kind,organizer_id) VALUES($1,'new_referral',$2) ON CONFLICT DO NOTHING`,[partner.id,userId],transaction);
 return row;
}
function canJoin(settings,signatureReady,financeReady){return Boolean(settings?.enabled&&settings?.agreement_template_id&&signatureReady&&financeReady);}
function programView(settings,signatureReady,financeReady){
 const agreementReady=Boolean(settings?.agreement_template_id);
 return {enabled:Boolean(settings?.enabled),can_join:canJoin(settings,signatureReady,financeReady),agreement_ready:agreementReady,signature_ready:signatureReady,finance_ready:financeReady,
  reward_share_bps:settings?.reward_share_bps??null,scope_type:settings?.scope_type??null,campaign_limit:settings?.campaign_limit??null,duration_days:settings?.duration_days??null,duration_unlimited:settings?.duration_unlimited??null,
  blocker:!settings?.enabled?'disabled':!agreementReady?'agreement_unconfigured':!signatureReady?'contract_migration_required':!financeReady?'partner_finance_migration_required':null};
}
async function agreementTemplate(key,transaction){
 return one('SELECT id,title,body FROM partner_agreement_templates WHERE id=$1 AND archived_at IS NULL',[key],transaction);
}
function dashboardUrl(code){const url=new URL('/register',require('../config/env').clientUrl);url.searchParams.set('ref',code);return url.toString();}
function agreementTerms(policy){
 const rate=(Number(policy.reward_share_bps)/100).toFixed(2).replace(/\.00$/,'');
 const scope=policy.scope_type==='first_campaign'?'Première campagne uniquement':policy.scope_type==='first_n_campaigns'?`Les ${policy.campaign_limit} premières campagnes`:policy.duration_unlimited?'Durée indéterminée':`Durée de ${policy.duration_days} jours`;
 const eligibleCampaigns=policy.scope_type==='first_campaign'?'la première campagne éligible du filleul':policy.scope_type==='first_n_campaigns'?`les ${policy.campaign_limit} premières campagnes éligibles du filleul`:'toutes les campagnes éligibles de ses filleuls';
 const eligibilityDuration=policy.scope_type==='duration'&&!policy.duration_unlimited?`${policy.duration_days} jours`:'indéfinie';
 const agreementDurationSentence=eligibilityDuration==='indéfinie'?'La présente convention est conclue pour une durée indéterminée à compter de son acceptation.':`La présente convention est conclue pour une durée de ${policy.duration_days} jours à compter de son acceptation.`;
 return {eligible_share_percent:rate,eligibility_scope:scope,eligible_campaigns:eligibleCampaigns,eligibility_duration:eligibilityDuration,agreement_duration_sentence:agreementDurationSentence};
}
// Lecture seule : même modèle et mêmes conditions que l'adhésion, sans créer de dossier.
async function agreementPreview(user){
 const policy=await programSettings();
 const template=policy?.agreement_template_id&&await agreementTemplate(policy.agreement_template_id);
 if(!policy?.enabled||!template)throw fail('La convention partenaire est indisponible pour le moment.',409);
 const assigned='attribué(e) à l’adhésion';
 const values={partner_name:user.full_name,partner_email:user.email,referral_code:assigned,agreement_reference:assigned,agreement_version:assigned,effective_date:assigned,...agreementTerms(policy)};
 return {title:template.title,body:contractService.renderTemplate(template.body,values,contractService.partnerFields)};
}
async function join(user){
 return db.transaction(async transaction=>{
  const policy=await programSettings(transaction),ready=await schemaReady(transaction),financeReady=await financeTermsReady(transaction);
  if(!policy?.enabled)throw fail('Le programme Partenaires est actuellement fermé.',409);
  if(!ready)throw fail('L’activation des conventions partenaires attend la migration du système contractuel.',503);
  if(!financeReady)throw fail('L’adhésion financière partenaire attend la migration compatible des commissions.',503,'PARTNER_FINANCE_MIGRATION_REQUIRED');
  const template=await agreementTemplate(policy.agreement_template_id,transaction);
  if(!template)throw fail('La convention partenaire doit être configurée par l’administration.',409);
  const existing=await one('SELECT id,status,agreement_id,referral_code FROM partners WHERE user_id=$1 FOR UPDATE',[user.id],transaction);
  if(existing){
   if(existing.agreement_id){const agreement=await agreementDetail(user,existing.agreement_id,transaction);return {partner:{id:existing.id,status:existing.status,agreement_id:existing.agreement_id},agreement};}
   throw fail('Un dossier partenaire existe déjà et doit être traité par l’administration.',409);
  }
  const owner=await one('SELECT id,full_name,email FROM users WHERE id=$1',[user.id],transaction);
  let referralCode,partnerId;
  for(let i=0;i<4;i++){
   referralCode=code();partnerId=id();
   try{await read('INSERT INTO partners(id,user_id,referral_code,status) VALUES($1,$2,$3,\'pending_agreement\')',[partnerId,user.id,referralCode],transaction);break;}
   catch(error){if(i===3||error.original?.constraint!=='partners_referral_code_key')throw error;}
  }
  const version=await one('SELECT coalesce(max(version),0)+1 AS version FROM partner_agreements WHERE partner_id=$1',[partnerId],transaction);
  const policyVersion=await one('SELECT version FROM partner_program_policy_versions WHERE effective_at<=clock_timestamp() ORDER BY effective_at DESC,version DESC LIMIT 1',[],transaction);
  const values={partner_name:owner.full_name,partner_email:owner.email,referral_code:referralCode,agreement_reference:'',agreement_version:String(version.version),effective_date:new Date().toISOString().slice(0,10),...agreementTerms(policy)};
  const agreementId=id();values.agreement_reference=agreementId;
  const rendered=contractService.renderTemplate(template.body,values,contractService.partnerFields),digest=createHash('sha256').update(JSON.stringify([template.title,rendered])).digest('hex');
  const agreement=await one(`INSERT INTO partner_agreements(id,partner_id,version,template_id,title,rendered,digest,status,
   policy_version,reward_share_bps,scope_type,campaign_limit,duration_days,duration_unlimited)
   VALUES($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10,$11,$12,$13)
   RETURNING id,partner_id,version,title,rendered,digest,status,sent_at`,
   [agreementId,partnerId,version.version,template.id,template.title,rendered,digest,policyVersion?.version??null,
    Number(policy.reward_share_bps),policy.scope_type,policy.scope_type==='first_campaign'?1:Number(policy.campaign_limit),
    policy.scope_type==='duration'?policy.duration_days:null,policy.scope_type==='duration'?Boolean(policy.duration_unlimited):false],transaction);
  await read('UPDATE partners SET agreement_id=$2 WHERE id=$1',[partnerId,agreementId],transaction);
  return {partner:{id:partnerId,status:'pending_agreement',agreement_id:agreementId},agreement};
 });
}
async function agreementDetail(user,agreementId,transaction){
 const row=await one(`SELECT a.id,a.version,a.title,a.rendered,a.digest,a.status,a.sent_at,a.signed_at,
  a.signer_name,a.signer_email,a.signed_pdf_digest FROM partner_agreements a JOIN partners p ON p.id=a.partner_id
  WHERE a.id=$1 AND p.user_id=$2`,[agreementId,user.id],transaction);
 if(!row)throw fail('Convention partenaire introuvable.',404);return row;
}
async function sign(user,agreementId,input){
 if(consents.some(key=>input.consents?.[key]!==true))throw fail('Confirmez chaque déclaration avant de signer la convention.',422);
 return db.transaction(async transaction=>{
  if(!await schemaReady(transaction))throw fail('L’activation des signatures attend la migration du système contractuel.',503);
  const row=await one(`SELECT a.*,p.id AS partner_key,u.id AS signer_id,u.full_name AS signer_name,u.email AS signer_email
   FROM partner_agreements a JOIN partners p ON p.id=a.partner_id JOIN users u ON u.id=p.user_id
   WHERE a.id=$1 AND p.user_id=$2 FOR UPDATE OF a,p`,[agreementId,user.id],transaction);
  if(!row)throw fail('Convention partenaire introuvable.',404);
  if(row.status==='signed'&&input.digest===row.digest)return dashboard(user);
  if(row.status!=='pending'||input.digest!==row.digest)throw fail('La convention a changé. Rechargez-la et relisez-la.',409);
  const signedAt=new Date().toISOString();
  const normalized=Object.fromEntries(consents.map(key=>[key,true]));
  const pdf=await contractPdf.generate({id:row.id,version:row.version,title:row.title,
   document_label:'CONVENTION PARTENAIRE',campaign_title:'VoteNow Partners',organizer_name:row.signer_name,rendered:row.rendered,sent_at:row.sent_at},
   {signer_name:row.signer_name,signer_email:row.signer_email,signed_at:signedAt,document_digest:row.digest,consents:normalized});
  const pdfDigest=createHash('sha256').update(pdf).digest('hex');
  const evidence={authenticated_user_id:user.id,signer_name:row.signer_name,signer_email:row.signer_email,signed_at:signedAt,
   document_digest:row.digest,pdf_digest:pdfDigest,consents:normalized};
  await one(`UPDATE partner_agreements SET status='signed',signer_id=$2,signer_name=$3,signer_email=$4,signed_at=$5,
   consents=$6::jsonb,signature_evidence=$7::jsonb,signed_pdf=$8,signed_pdf_digest=$9 WHERE id=$1 AND status='pending' RETURNING id`,
   [row.id,user.id,row.signer_name,row.signer_email,signedAt,JSON.stringify(normalized),JSON.stringify(evidence),pdf,pdfDigest],transaction);
  await one(`UPDATE partners SET status='active',updated_at=clock_timestamp() WHERE id=$1 AND agreement_id=$2 RETURNING id`,[row.partner_key,row.id],transaction);
  return agreementDetail(user,row.id,transaction);
 });
}
function signedPdfFile(row){
 if(!row)throw fail('Convention partenaire introuvable.',404);
 if(row.status!=='signed'||!row.signed_pdf)throw fail('La convention doit être signée avant le téléchargement.',409);
 const digest=createHash('sha256').update(row.signed_pdf).digest('hex');
 if(digest!==String(row.signed_pdf_digest).trim())throw fail('Le PDF archivé ne correspond pas à sa preuve de signature.',503);
 return {buffer:row.signed_pdf,filename:`VoteNow_Convention_Partenaire_${row.id}.pdf`};
}
async function agreementPdf(user,agreementId){
 return signedPdfFile(await one(`SELECT a.id,a.status,a.signed_pdf,a.signed_pdf_digest FROM partner_agreements a
  JOIN partners p ON p.id=a.partner_id WHERE a.id=$1 AND p.user_id=$2`,[agreementId,user.id]));
}
async function adminAgreementPdf(partnerId,agreementId){
 return signedPdfFile(await one('SELECT id,status,signed_pdf,signed_pdf_digest FROM partner_agreements WHERE id=$1 AND partner_id=$2',[agreementId,partnerId]));
}
// Lectures communes à l'espace partenaire et à la fiche administrateur.
const agreementVersions=partnerId=>read(`SELECT id,version,title,rendered AS body,digest,status,sent_at,signed_at
 FROM partner_agreements WHERE partner_id=$1 ORDER BY version DESC`,[partnerId]);
const referredOrganizers=partnerId=>read(`SELECT u.full_name,r.created_at,COUNT(e.id)::integer AS public_campaign_count
 FROM partner_referrals r JOIN users u ON u.id=r.organizer_id LEFT JOIN events e ON e.organizer_id=u.id
  AND e.status IN ('active','paused','closed') AND e.archived_at IS NULL
 WHERE r.partner_id=$1 GROUP BY u.id,r.created_at ORDER BY r.created_at DESC`,[partnerId]);
const referredCampaigns=partnerId=>read(`SELECT e.slug,e.title,e.status,e.starts_at,e.ends_at,e.cover_image_url,e.vote_price_fcfa,u.full_name AS organizer_name
 FROM partner_referrals r JOIN events e ON e.organizer_id=r.organizer_id JOIN users u ON u.id=e.organizer_id
 WHERE r.partner_id=$1 AND e.status IN ('active','paused','closed') AND e.archived_at IS NULL
 ORDER BY e.created_at DESC LIMIT 100`,[partnerId]);
async function partnerNotifications(partnerId){
 // L'alerte de fin de campagne doit être créée avant la lecture de la liste.
 await read(`INSERT INTO partner_notifications(partner_id,kind,event_id,organizer_id)
  SELECT $1::varchar,'campaign_ending_soon',e.id,e.organizer_id FROM partner_referrals r JOIN events e ON e.organizer_id=r.organizer_id
  WHERE r.partner_id=$1::varchar AND e.status='active' AND e.archived_at IS NULL AND e.ends_at>now() AND e.ends_at<=now()+interval '7 days'
  ON CONFLICT DO NOTHING`,[partnerId]);
 return read(`SELECT n.kind,n.created_at,n.read_at,u.full_name AS organizer_name,e.title AS campaign_title,
  CASE WHEN e.slug IS NOT NULL THEN $2||'/events/'||e.slug END AS campaign_url
  FROM partner_notifications n LEFT JOIN users u ON u.id=n.organizer_id LEFT JOIN events e ON e.id=n.event_id
  WHERE n.partner_id=$1 ORDER BY n.created_at DESC LIMIT 50`,[partnerId,require('../config/env').clientUrl.replace(/\/$/,'')]);
}
async function dashboard(user){
 // to_jsonb : la préférence e-mail vaut null tant que sa colonne n'est pas migrée.
 const [policy,{signatureReady,financeReady,emailReady},partner]=await Promise.all([programSettings(),dashboardReadiness(),
  one(`SELECT p.id,p.status,p.referral_code,p.joined_at,(to_jsonb(p)->>'email_notifications_enabled')::boolean AS email_notifications_enabled,a.status AS agreement_status
   FROM partners p LEFT JOIN partner_agreements a ON a.id=p.agreement_id WHERE p.user_id=$1`,[user.id])]);
 const program=programView(policy,signatureReady,financeReady);
 if(!partner)return {program,partner:null,organizers:[],campaigns:[],notifications:[]};
 const base={id:partner.id,status:partner.status,joined_at:partner.joined_at,email_notifications_enabled:partner.email_notifications_enabled,email_notifications_ready:emailReady};
 if(partner.status!=='active')return {program,partner:base,agreements:await agreementVersions(partner.id),organizers:[],campaigns:[],notifications:[]};
 const [agreements,organizers,campaigns,notifications]=await Promise.all([agreementVersions(partner.id),referredOrganizers(partner.id),referredCampaigns(partner.id),
  partnerNotifications(partner.id)]);
 return {program,partner:{...base,referral_code:partner.referral_code,referral_url:dashboardUrl(partner.referral_code),agreement_status:partner.agreement_status},agreements,organizers,campaigns:campaigns.map(row=>({...row,public_url:publicLink(row.slug)})),notifications};
}
async function notificationPreference(user,enabled){
 if(typeof enabled!=='boolean')throw fail('Préférence de notification invalide.');
 if(!await emailPreferenceReady())throw fail('Les préférences email partenaires seront disponibles après la mise à niveau compatible.',503);
 const row=await one('UPDATE partners SET email_notifications_enabled=$1,updated_at=clock_timestamp() WHERE user_id=$2 RETURNING email_notifications_enabled',[enabled,user.id]);
 if(!row)throw fail('Compte partenaire introuvable.',404);return row;
}
async function markNotificationRead(user,notificationId){
 if(!/^\d+$/.test(String(notificationId)))throw fail('Notification invalide.');
 const row=await one(`UPDATE partner_notifications n SET read_at=coalesce(read_at,clock_timestamp()) FROM partners p
  WHERE n.id=$1 AND n.partner_id=p.id AND p.user_id=$2 RETURNING n.read_at`,[notificationId,user.id]);
 if(!row)throw fail('Notification introuvable.',404);return row;
}
async function settingsAdmin(){
 const [settings,templates,history]=await Promise.all([
  programSettings(),read('SELECT id,title,body,created_at,archived_at FROM partner_agreement_templates ORDER BY archived_at NULLS FIRST,id DESC'),
  read('SELECT version,enabled,reward_share_bps,scope_type,campaign_limit,duration_days,duration_unlimited,effective_at,reason,created_at FROM partner_program_policy_versions ORDER BY version DESC LIMIT 50')
 ]);
 return {settings:{...settings,signature_schema_ready:await schemaReady(),finance_schema_ready:await financeTermsReady()},templates,history};
}
async function updateSettings(input,actor){
 const enabled=input.enabled,rate=Number(input.reward_share_bps),scope=input.scope_type,campaignLimit=Number(input.campaign_limit||1),durationDays=input.duration_days==null||input.duration_days===''?null:Number(input.duration_days),durationUnlimited=input.duration_unlimited===true,reason=typeof input.reason==='string'?input.reason.trim():'';
 // A policy version takes effect only when atomically saved; never accept a
 // client-supplied backdated or future timestamp as the activation clock.
 const effectiveAt=new Date();
 if(typeof enabled!=='boolean'||!Number.isInteger(rate)||rate<0||rate>10000||!['first_campaign','first_n_campaigns','duration'].includes(scope)||
  !Number.isInteger(campaignLimit)||campaignLimit<1||campaignLimit>10000||
  (scope==='duration'&&(!durationUnlimited&&(!Number.isInteger(durationDays)||durationDays<1||durationDays>36500)))||
  (scope!=='duration'&&(durationDays!==null||durationUnlimited))||reason.length<10||reason.length>500)
  throw fail('Vérifiez les paramètres et le motif de la modification.',400);
 return db.transaction(async transaction=>{
  const current=await one('SELECT * FROM partner_program_settings WHERE singleton FOR UPDATE',[],transaction);
  const template=input.agreement_template_id?await agreementTemplate(input.agreement_template_id,transaction):null;
  if(enabled&&(!await schemaReady(transaction)||!await financeTermsReady(transaction)))throw fail('Installez les socles de signature et de commissions avant de configurer le programme.',409);
  if(input.agreement_template_id&&!template)throw fail('Convention partenaire indisponible.',404);
  const version=await one('SELECT coalesce(max(version),0)+1 AS version FROM partner_program_policy_versions',[],transaction);
  const selectedTemplate=input.agreement_template_id||null;
  await read(`INSERT INTO partner_program_policy_versions(id,version,enabled,reward_share_bps,scope_type,campaign_limit,duration_days,duration_unlimited,agreement_template_id,effective_at,changed_by,reason)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[id(),version.version,enabled,rate,scope,campaignLimit,scope==='duration'?durationDays:null,scope==='duration'?durationUnlimited:false,selectedTemplate,effectiveAt,actor.id,reason],transaction);
  return one(`UPDATE partner_program_settings SET enabled=$1,reward_share_bps=$2,scope_type=$3,campaign_limit=$4,duration_days=$5,
   duration_unlimited=$6,agreement_template_id=$7,effective_at=$8,updated_at=clock_timestamp() WHERE singleton RETURNING *`,
   [enabled,rate,scope,campaignLimit,scope==='duration'?durationDays:null,scope==='duration'?durationUnlimited:false,selectedTemplate,effectiveAt],transaction);
 });
}
async function saveTemplate(input,actor){
 const title=typeof input.title==='string'?input.title.trim():'',body=typeof input.body==='string'?input.body.trim():'';
 if(title.length<3||title.length>180||body.length<20||body.length>50000)throw fail('Titre ou texte de convention invalide.',400);
 return one('INSERT INTO partner_agreement_templates(id,title,body,created_by) VALUES($1,$2,$3,$4) RETURNING id,title,body,archived_at',[id(),title,body,actor.id]);
}
async function archiveTemplate(templateId){
 const selected=await one('SELECT 1 FROM partner_program_settings WHERE singleton AND agreement_template_id=$1',[templateId]);
 if(selected)throw fail('Sélectionnez un autre modèle dans la politique avant d’archiver cette convention.',409);
 const row=await one('UPDATE partner_agreement_templates SET archived_at=clock_timestamp() WHERE id=$1 AND archived_at IS NULL RETURNING id',[templateId]);
 if(!row)throw fail('Modèle introuvable ou déjà archivé.',404);return row;
}
async function adminPartners(query={}){
 const page=Math.max(1,Number.parseInt(query.page,10)||1),status=['pending_agreement','active','suspended'].includes(query.status)?query.status:null,term=String(query.q||'').trim().slice(0,120);
 const rows=await read(`SELECT p.id,p.status,p.referral_code,p.joined_at,p.updated_at,u.full_name,u.email,
  (SELECT count(*) FROM partner_referrals r WHERE r.partner_id=p.id)::integer AS organizer_count,
  (SELECT count(*) FROM partner_referrals r JOIN events e ON e.organizer_id=r.organizer_id WHERE r.partner_id=p.id AND e.status IN ('active','paused','closed') AND e.archived_at IS NULL)::integer AS public_campaign_count
  FROM partners p JOIN users u ON u.id=p.user_id WHERE ($1::text IS NULL OR p.status=$1)
   AND ($2='' OR strpos(lower(concat_ws(' ',u.full_name,u.email,p.referral_code)),lower($2))>0)
  ORDER BY p.joined_at DESC LIMIT 51 OFFSET $3`,[status,term,(page-1)*50]);
 return {items:rows.slice(0,50),has_more:rows.length>50,page};
}
async function adminPartner(partnerId){
 const [partner,organizers,campaigns,agreements]=await Promise.all([
  one(`SELECT p.id,p.status,p.referral_code,p.joined_at,u.full_name,u.email,u.phone FROM partners p JOIN users u ON u.id=p.user_id WHERE p.id=$1`,[partnerId]),
  referredOrganizers(partnerId),referredCampaigns(partnerId),agreementVersions(partnerId)]);
 if(!partner)throw fail('Partenaire introuvable.',404);
 return {partner,organizers,campaigns,agreements};
}
async function adminSetStatus(partnerId,input,actor){
 const target=input.status,reason=typeof input.reason==='string'?input.reason.trim():'';
 if(!['active','suspended'].includes(target)||reason.length<10||reason.length>500)throw fail('Statut ou motif invalide.',400);
 return db.transaction(async transaction=>{
  const partner=await one('SELECT * FROM partners WHERE id=$1 FOR UPDATE',[partnerId],transaction);if(!partner)throw fail('Partenaire introuvable.',404);
  if(target==='active'){
   const agreement=partner.agreement_id&&await one('SELECT id FROM partner_agreements WHERE id=$1 AND partner_id=$2 AND status=\'signed\'',[partner.agreement_id,partner.id],transaction);
   if(!agreement)throw fail('Une convention signée est obligatoire pour réactiver ce partenaire.',409);
  }
  if(partner.status===target)return partner;
  const action=target==='suspended'?'suspended':'reactivated';
  await read('INSERT INTO partner_admin_events(id,partner_id,actor_id,action,reason) VALUES($1,$2,$3,$4,$5)',[id(),partner.id,actor.id,action,reason],transaction);
  return one('UPDATE partners SET status=$2,updated_at=clock_timestamp() WHERE id=$1 RETURNING id,status,referral_code,joined_at,updated_at',[partner.id,target],transaction);
 });
}
async function adminHistory(partnerId){return read(`SELECT e.action,e.reason,e.created_at,u.full_name AS actor_name FROM partner_admin_events e JOIN users u ON u.id=e.actor_id WHERE e.partner_id=$1 ORDER BY e.created_at DESC`,[partnerId]);}
module.exports={cleanCode,validateRegistrationCode,attachReferral,agreementPreview,join,sign,agreementDetail,agreementPdf,dashboard,notificationPreference,markNotificationRead,
 settingsAdmin,updateSettings,saveTemplate,archiveTemplate,adminPartners,adminPartner,adminAgreementPdf,adminSetStatus,adminHistory,schemaReady};
