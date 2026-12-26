const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const rollback=process.argv.includes('--rollback');
if(!process.argv.includes('--apply')){
 console.log(rollback?'Retour arrière : retire les avenants de commission si aucun n’est enregistré.'
  :'Migration additive : commission modifiable sur une campagne, avec avenant.');
 console.log('Ajoutez --apply pour l’appliquer.');
 process.exit(0);
}
const db=require('../src/config/database');
db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114785)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,rollback?'campaign-commission-changes-rollback.sql':'campaign-commission-changes.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log(rollback?'Retour arrière effectué.':'Avenants de commission installés.'))
 .catch(error=>{console.error(error.original?.message||error.message);process.exitCode=1})
 .finally(()=>db.close());
