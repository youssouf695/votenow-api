const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
if(!process.argv.includes('--apply'))console.log('Utilisez --apply.');
else db.transaction(async transaction=>{
 const q=sql=>db.query(sql,{transaction,logging:false});
 await q("SET LOCAL lock_timeout='4s'");
 await q('SELECT pg_advisory_xact_lock(82114738)');
 await q(readFileSync(join(__dirname,'financial-claims.sql'),'utf8'));
}).then(()=>console.log('Réclamations installées'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1})
 .finally(()=>db.close());
