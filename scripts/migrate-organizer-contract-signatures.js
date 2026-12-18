const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if (!process.argv.includes('--apply')) console.log('Utilisez --apply pour installer la signature et l’archivage PDF des contrats.');
else db.transaction(async transaction=>{
  await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
  await db.query('SELECT pg_advisory_xact_lock(82114735)',{transaction,logging:false});
  await db.query(readFileSync(join(__dirname,'organizer-contract-signatures.sql'),'utf8')+'\n'+readFileSync(join(__dirname,'organizer-contract-settings-audit.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Signature et PDF contractuels installés'))
  .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
  .finally(()=>db.close());
