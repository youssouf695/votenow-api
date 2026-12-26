const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

if(!process.argv.includes('--apply')){
 console.log('Migration additive: ajoute le choix d’avatar des candidats sans photo. Aucun candidat existant ne change. Ajoutez --apply pour l’appliquer.');
 process.exit(0);
}

db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114765)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,'candidate-avatar.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Choix d’avatar installé.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
 .finally(()=>db.close());
