const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if (!process.argv.includes('--apply')) console.log('Utilisez --apply pour installer les contrats.');
else db.transaction(async transaction=>{
  const run=sql=>db.query(sql,{transaction,logging:false});
  await run("SET LOCAL lock_timeout='4s'");
  await run('SELECT pg_advisory_xact_lock(82114734)');
  await run(readFileSync(join(__dirname,'organizer-contracts.sql'),'utf8'));
}).then(()=>console.log('Contrats organisateurs installés'))
  .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
  .finally(()=>db.close());
