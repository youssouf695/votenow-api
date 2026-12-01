const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if(!process.argv.includes('--apply')) console.log('Utilisez --apply pour installer la politique de retrait.');
else db.transaction(async transaction=>{
 const query=sql=>db.query(sql,{transaction,logging:false});
 await query("SET LOCAL lock_timeout='4s'");
 await query('SELECT pg_advisory_xact_lock(82114737)');
 await query(readFileSync(join(__dirname,'withdrawal-policy.sql'),'utf8'));
}).then(()=>console.log('Politique de retrait installée')).catch(error=>{
 console.error(error.original?.code||error.name);process.exitCode=1;
}).finally(()=>db.close());
