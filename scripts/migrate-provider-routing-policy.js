const fs=require('node:fs');
const path=require('node:path');
if(!process.argv.includes('--apply'))console.log('Plan : politique de routage modifiable et certification des capacités.');
else {
 const db=require('../src/config/database');
 db.transaction(async transaction=>{
  const run=sql=>db.query(sql,{transaction,logging:false});
  await run("SET LOCAL search_path TO public; SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='20s'");
  await run('SELECT pg_advisory_xact_lock(82114733)');
  await run(fs.readFileSync(path.join(__dirname,'provider-routing-policy.sql'),'utf8'));
 }).then(()=>console.log('Politique de routage installée.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1;}).finally(()=>db.close());
}
