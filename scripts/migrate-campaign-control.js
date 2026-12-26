const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const rollback=process.argv.includes('--rollback');
if(!process.argv.includes('--apply')){
 console.log(rollback?'Retour arrière : retire le contrôle des campagnes si aucune décision n’est enregistrée.'
  :'Migration additive : désactivation, suppression et restauration des campagnes, comptes bloqués ou clos.');
 console.log('Ajoutez --apply pour l’appliquer.');
 process.exit(0);
}
const db=require('../src/config/database');
db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114780)',{transaction,logging:false});
 await db.query(readFileSync(join(__dirname,rollback?'campaign-control-rollback.sql':'campaign-control.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log(rollback?'Retour arrière effectué.':'Contrôle des campagnes installé.'))
 .catch(error=>{console.error(error.original?.message||error.message);process.exitCode=1})
 .finally(()=>db.close());
