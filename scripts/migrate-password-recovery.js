const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if(!process.argv.includes('--apply')) console.log('Utilisez --apply pour installer la récupération.');
else db.transaction(async transaction=>{
 const query=sql=>db.query(sql,{transaction,logging:false});
 await query("SET LOCAL lock_timeout='4s'");
 await query('SELECT pg_advisory_xact_lock(82114736)');
 await query(readFileSync(join(__dirname,'password-recovery.sql'),'utf8'));
}).then(()=>console.log('Récupération installée')).catch(error=>{
 console.error(error.original?.code||error.name);process.exitCode=1;
}).finally(()=>db.close());
