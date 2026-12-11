const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if(!process.argv.includes('--apply')) console.log('Utilisez --apply pour installer le programme VoteNow Partners. Migration additive; elle ne modifie aucun solde ni flux de paiement.');
else db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114753)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,'votenow-partners.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Schéma VoteNow Partners installé'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
 .finally(()=>db.close());
