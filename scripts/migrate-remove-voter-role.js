const {readFileSync}=require('node:fs');
const path=require('node:path');
if(!process.argv.includes('--apply'))console.log('Plan : passer les comptes votants en organisateurs (cartes et soldes inchangés) et changer le rôle par défaut.');
else{
 const db=require('../src/config/database');
 const roles=transaction=>db.query('SELECT role::text,count(*)::integer AS total FROM users GROUP BY role ORDER BY role',{transaction,type:db.QueryTypes.SELECT,logging:false});
 db.transaction(async transaction=>{
  console.log('Avant',JSON.stringify(await roles(transaction)));
  await db.query(readFileSync(path.join(__dirname,'remove-voter-role.sql'),'utf8'),{transaction,logging:false});
  console.log('Après',JSON.stringify(await roles(transaction)));
 }).catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1}).finally(()=>db.close());
}
