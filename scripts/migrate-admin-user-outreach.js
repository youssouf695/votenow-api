const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

if(!process.argv.includes('--apply')){
 console.log('Migration additive: installe le suivi d’accueil, les modèles de messages et la préférence WhatsApp. Aucun événement historique n’est créé. Ajoutez --apply pour l’appliquer.');
 process.exit(0);
}

db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114761)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,'admin-user-outreach.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Suivi d’accompagnement VoteNow installé.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
 .finally(()=>db.close());
