const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const rollback=process.argv.includes('--rollback');
if(!process.argv.includes('--apply')){
 console.log(rollback?'Retour arrière : rétablit la version précédente du grand livre des retraits.'
  :'Grand livre des retraits : un retrait diminue l’argent de sa campagne.');
 console.log('Ajoutez --apply pour l’appliquer.');
 process.exit(0);
}
const db=require('../src/config/database');
db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114783)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,rollback?'withdrawal-campaign-ledger-rollback.sql':'withdrawal-campaign-ledger.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log(rollback?'Retour arrière effectué.':'Grand livre des retraits corrigé.'))
 .catch(error=>{console.error(error.original?.message||error.message);process.exitCode=1})
 .finally(()=>db.close());
