const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

async function migrate(transaction){
 await db.query("SET LOCAL lock_timeout='5s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82115557)',{transaction,logging:false});
 const [state]=await db.query(`SELECT to_regclass('public.partners') IS NOT NULL AS partners,
  to_regclass('public.partner_notifications') IS NOT NULL AS notifications,
  to_regclass('public.partner_commission_entries') IS NOT NULL AS commissions,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='withdrawals' AND column_name='partner_id') AS payouts`,
  {transaction,type:db.QueryTypes.SELECT,logging:false});
 if(!state.partners||!state.notifications||!state.commissions||!state.payouts)
  throw new Error('Migrations 53.1 et 53.2 doivent être appliquées avant les notifications partenaires par email.');
 await db.query(readFileSync(join(__dirname,'partner-notification-emails.sql'),'utf8'),{transaction,logging:false});
}
if(!process.argv.includes('--apply'))console.log('Migration additive préparée; appliquez-la après le déploiement backend compatible et les migrations partenaires 53.1/53.2.');
else db.transaction(migrate).then(()=>console.log('Préférences et file email partenaires installées.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1}).finally(()=>db.close());
