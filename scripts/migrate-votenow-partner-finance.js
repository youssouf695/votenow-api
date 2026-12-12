const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if(!process.argv.includes('--apply')) console.log('Utilisez --apply après déploiement du backend compatible. Migration additive; aucune écriture d’ouverture ni reprise rétroactive.');
else db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114754)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,'votenow-partner-finance.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Schéma financier Partenaires installé'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
 .finally(()=>db.close());
