// Les routes /api/users/me existent réellement dans l'application (elles n'étaient pas branchées).
const {test,after}=require('node:test'),assert=require('node:assert/strict');
process.env.NODE_ENV='test';
// Files d'e-mails non démarrées pendant le test.
const timer=global.setInterval;global.setInterval=()=>({unref(){}});
const app=require('../src/app'),db=require('../src/config/database');
global.setInterval=timer;
let server;after(async()=>{server?.close();await db.close();setImmediate(()=>process.exit())});
test('modèles et médias de l’utilisateur sont branchés et exigent une connexion',async()=>{
 server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))});
 const url=`http://127.0.0.1:${server.address().port}/api`;
 for(const path of ['/users/me/presentation-templates','/users/me/media','/admin/configurations/campaign-templates'])assert.equal((await fetch(url+path)).status,401,path);
});
