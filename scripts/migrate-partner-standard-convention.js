process.env.NODE_ENV=process.env.NODE_ENV||'production';
const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {monotonicFactory}=require('ulid');
if(!process.argv.includes('--apply')){console.log('Use --apply after a private backup to install the approved standard partner convention and reward cap.');process.exit(0)}
const id=monotonicFactory();
db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='5s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82115932)',{transaction,logging:false});
 const [state]=await db.query(`SELECT (SELECT count(*)::int FROM partner_agreements WHERE status='signed') AS signed_count,
  to_regclass('public.partner_commission_entries') IS NOT NULL AS finance_ready`,{transaction,type:db.QueryTypes.SELECT,logging:false});
 if(!state.finance_ready||state.signed_count>0)throw new Error('Partner finance missing or signed conventions require a separate transition');
 const source=readFileSync(join(__dirname,'votenow-partner-finance.sql'),'utf8');
 const fn=source.match(/CREATE OR REPLACE FUNCTION vn_partner_commission_on_vote\(\)[\s\S]*?(?=DROP TRIGGER IF EXISTS)/);
 if(!fn)throw new Error('Partner reward function missing');
 await db.query(fn[0],{transaction,logging:false});
 const [policy]=await db.query('SELECT * FROM partner_program_settings WHERE singleton FOR UPDATE',{transaction,type:db.QueryTypes.SELECT,logging:false});
 if(!policy)throw new Error('Partner policy missing');
 if(!policy.agreement_template_id){
  const templateId=id(),body=readFileSync(join(__dirname,'../src/templates/partnerConventionStandard.fr.md'),'utf8').trim();
  await db.query(`INSERT INTO partner_agreement_templates(id,title,body) VALUES($1,$2,$3)`,
   {bind:[templateId,'Convention de partenariat commercial — VoteNow',body],transaction,logging:false});
  const [version]=await db.query('SELECT coalesce(max(version),0)+1 AS version FROM partner_program_policy_versions',{transaction,type:db.QueryTypes.SELECT,logging:false});
  await db.query(`INSERT INTO partner_program_policy_versions(id,version,enabled,reward_share_bps,scope_type,campaign_limit,duration_days,duration_unlimited,agreement_template_id,effective_at,changed_by,reason)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp(),NULL,$10)`,
   {bind:[id(),version.version,policy.enabled,policy.reward_share_bps,policy.scope_type,policy.campaign_limit,policy.duration_days,policy.duration_unlimited,templateId,'Convention standard approuvée fournie par le responsable'],transaction,logging:false});
  await db.query('UPDATE partner_program_settings SET agreement_template_id=$1,effective_at=clock_timestamp(),updated_at=clock_timestamp() WHERE singleton',
   {bind:[templateId],transaction,logging:false});
 }
}).then(()=>console.log('Approved partner convention installed; partner program ready.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
 .finally(()=>db.close());
