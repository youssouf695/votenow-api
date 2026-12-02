const db=require('../src/config/database');
const fs=require('node:fs');
const path=require('node:path');
if(!process.argv.includes('--apply')){console.log('Utilisez --apply après sauvegarde et revue du schéma partagé.');process.exit(0);}
db.transaction(async transaction=>{
 const run=sql=>db.query(sql,{transaction,logging:false});
 await run("SET LOCAL lock_timeout='4s'");
 await run('SELECT pg_advisory_xact_lock(82114746)');
 await run(fs.readFileSync(path.join(__dirname,'withdrawal-lifecycle.sql'),'utf8'));
}).then(()=>console.log('Cycle de vie des retraits installé.')).catch(error=>{
 console.error(error.original?.code||error.name);process.exitCode=1;
}).finally(()=>db.close());
