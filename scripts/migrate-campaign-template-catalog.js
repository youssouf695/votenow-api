const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

if(!process.argv.includes('--apply')){
 console.log('Migration additive: ajoute les modèles proposés à tous et le lien entre un modèle personnel et sa campagne. Aucune campagne existante ne change. Ajoutez --apply pour l’appliquer.');
 process.exit(0);
}

db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114763)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,'campaign-template-catalog.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Catalogue des modèles installé.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
 .finally(()=>db.close());
