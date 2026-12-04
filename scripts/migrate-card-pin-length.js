const {readFileSync}=require('node:fs');
const path=require('node:path');
async function migrate(query){
 await query(readFileSync(path.join(__dirname,'card-pin-length.sql'),'utf8'));
}
module.exports=migrate;
if(require.main===module){
 if(!process.argv.includes('--apply'))console.log('Plan : classer les cartes existantes en PIN historique 6 chiffres et préserver la compatibilité des anciens écrivains.');
 else{
  const db=require('../src/config/database');
  (async()=>{
   const [role]=await db.query(`SELECT coalesce(r.rolsuper,false) OR pg_has_role(current_user,c.relowner,'USAGE') AS can_alter
     FROM pg_class c JOIN pg_roles r ON r.rolname=current_user WHERE c.oid=to_regclass('wallet_cards')`,
    {type:db.QueryTypes.SELECT,logging:false});
   if(!role?.can_alter)throw new Error('MIGRATION_REQUIRES_WALLET_CARDS_OWNER');
   await db.transaction(transaction=>migrate(async sql=>(await db.query(sql,{transaction}))[0]));
  })()
   .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
   .finally(()=>db.close());
 }
}
