process.env.NODE_ENV=process.env.NODE_ENV||'production';
const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {monotonicFactory}=require('ulid');
if(!process.argv.includes('--apply')){console.log('Use --apply after a private backup. Existing signed agreements are never rewritten.');process.exit(0)}
const nextId=monotonicFactory();
db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='5s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82115931)',{transaction,logging:false});
 const [state]=await db.query(`SELECT to_regclass('public.partner_commission_entries') IS NOT NULL AS finance_ready,
  (SELECT count(*)::int FROM partner_agreements WHERE status='signed') AS signed_count`,{transaction,type:db.QueryTypes.SELECT,logging:false});
 if(!state.finance_ready)throw new Error('Partner finance schema missing');
 if(state.signed_count>0)throw new Error('Signed partner agreements require a separate legal transition');
 await db.query('ALTER TABLE partner_commission_entries ADD COLUMN IF NOT EXISTS nominal_base_fcfa integer',{transaction,logging:false});
 await db.query('ALTER TABLE partner_program_policy_versions ALTER COLUMN changed_by DROP NOT NULL',{transaction,logging:false});
 const source=readFileSync(join(__dirname,'votenow-partner-finance.sql'),'utf8');
 for(const name of ['vn_partner_commission_entry_guard','vn_partner_commission_on_vote']){
  const match=source.match(new RegExp(`CREATE OR REPLACE FUNCTION ${name}\\(\\)[\\s\\S]*?(?=DROP TRIGGER IF EXISTS)`));
  if(!match)throw new Error(`Function ${name} missing from source migration`);
  await db.query(match[0],{transaction,logging:false});
 }
 const [current]=await db.query(`SELECT * FROM partner_program_settings WHERE singleton FOR UPDATE`,{transaction,type:db.QueryTypes.SELECT,logging:false});
 const [history]=await db.query(`SELECT count(*)::int AS n FROM partner_program_policy_versions`,{transaction,type:db.QueryTypes.SELECT,logging:false});
 if(current&&!history.n&&!current.enabled&&current.reward_share_bps===0&&!current.agreement_template_id){
  await db.query(`INSERT INTO partner_program_policy_versions
   (id,version,enabled,reward_share_bps,scope_type,campaign_limit,duration_days,duration_unlimited,agreement_template_id,effective_at,changed_by,reason)
   VALUES($1,1,true,300,'duration',1,NULL,true,NULL,clock_timestamp(),NULL,'Initialisation automatique des conditions standards')`,
   {bind:[nextId()],transaction,logging:false});
  await db.query(`UPDATE partner_program_settings SET enabled=true,reward_share_bps=300,scope_type='duration',
   campaign_limit=1,duration_days=NULL,duration_unlimited=true,effective_at=clock_timestamp(),updated_at=clock_timestamp()
   WHERE singleton`,{transaction,logging:false});
 }
}).then(()=>console.log('Partner nominal rewards and standard policy installed.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
 .finally(()=>db.close());
