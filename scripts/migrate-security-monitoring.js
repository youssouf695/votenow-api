const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if(!process.argv.includes('--apply'))console.log('Utilisez --apply pour installer le schéma de surveillance de sécurité. Migration additive; aucun flux financier ni compte n’est modifié.');
else db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82115401)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,'security-monitoring.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Schéma de surveillance installé')).catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1}).finally(()=>db.close());
