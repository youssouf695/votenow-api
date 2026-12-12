const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if(!process.argv.includes('--apply'))console.log('Utilisez --apply pour convertir les réclamations en conversations. Migration additive : conserve messages, fichiers et remboursements. À appliquer après déploiement du backend compatible.');
else db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='5s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82115501)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,'conversations.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Schéma conversations installé')).catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1}).finally(()=>db.close());
