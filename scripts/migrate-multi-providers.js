const fs=require('node:fs');
const path=require('node:path');
if(!process.argv.includes('--apply'))console.log('Plan : capacités CamPay désactivées, soldes observés, fiabilité et tarif client versionné.');
else{
 const db=require('../src/config/database');
 db.transaction(async transaction=>{
  const run=sql=>db.query(sql,{transaction,logging:false});
  await run("SET LOCAL search_path TO public; SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='20s'");
  await run('SELECT pg_advisory_xact_lock(82114732)');
  await run(fs.readFileSync(path.join(__dirname,'multi-providers.sql'),'utf8'));
 }).then(()=>console.log('Catalogue multi-prestataires installé.'))
 .catch(e=>{console.error(e.original?.code||e.message);process.exitCode=1;}).finally(()=>db.close());
}
