const {readFileSync}=require('node:fs');
const path=require('node:path');
const db=require('../src/config/database');
if(!process.argv.includes('--apply')){
 console.log('Migration préparée. Utilisez --apply pour l’installer après validation du schéma cible.');
 process.exit(0);
}
db.transaction(async transaction=>{
 const [[state]]=await db.query(`SELECT to_regclass('events') IS NOT NULL AND to_regclass('payments') IS NOT NULL
  AND to_regclass('transaction_admin_actions') IS NOT NULL AND to_regclass('financial_book') IS NOT NULL AS ready`,
  {transaction,type:db.QueryTypes.SELECT,logging:false});
 if(!state?.ready)throw new Error('Prerequisites accounting schema are missing');
 await db.query(readFileSync(path.join(__dirname,'commercial-supplement.sql'),'utf8'),{transaction,logging:false});
}).then(()=>console.log('Commercial supplement schema installed')).catch(error=>{console.error(error.message);process.exitCode=1}).finally(()=>db.close());
