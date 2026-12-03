const {readFileSync}=require('node:fs');
const path=require('node:path');
async function migrate(query){
 await query(readFileSync(path.join(__dirname,'card-pin-length.sql'),'utf8'));
}
module.exports=migrate;
if(require.main===module){
 if(!process.argv.includes('--apply'))console.log('Plan : conserver le format historique par Card et définir 4 chiffres pour les nouveaux PIN.');
 else{
  const db=require('../src/config/database');
  db.transaction(transaction=>migrate(async sql=>(await db.query(sql,{transaction}))[0]))
   .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
   .finally(()=>db.close());
 }
}
