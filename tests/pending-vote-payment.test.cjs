const {test,after}=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module');
process.env.NODE_ENV='test';
const sequelize=require('../src/config/database'),operations=require('../src/services/kpayOperations');
const guard=require('../src/services/pendingVotePayment');
const scope={event_id:'11111111-1111-4111-8111-111111111111',candidate_id:'22222222-2222-4222-8222-222222222222',phone:'237600000000',environment:'production',request_id:'33333333-3333-4333-8333-333333333333'};
const query=sequelize.query,reconcile=operations.reconcileDeposit;
after(async()=>{sequelize.query=query;operations.reconcileDeposit=reconcile;await sequelize.close()});
test('reprise : la demande précédente est vérifiée, seul un échec confirmé libère la suivante',async()=>{
 for(const confirmedFailure of [true,false]){
  let pending=true,checked=0;
  sequelize.query=async()=>pending?[{id:'op'}]:[];
  operations.reconcileDeposit=async()=>{checked++;if(confirmedFailure)pending=false};
  if(confirmedFailure)await guard.refreshPending(scope);
  else await assert.rejects(guard.refreshPending(scope),{status:409,code:'PAYMENT_PENDING'});
  assert.equal(checked,1);
 }
 sequelize.query=query;operations.reconcileDeposit=reconcile;
});
test('plusieurs anciennes demandes : chacune est vérifiée avant de libérer la suivante',async()=>{
 for(const unresolved of [null,'b']){
  const waiting=['a','b'],checked=[];
  sequelize.query=async()=>waiting.length?[{id:waiting[0]}]:[];
  operations.reconcileDeposit=async id=>{checked.push(id);if(id!==unresolved)waiting.splice(waiting.indexOf(id),1)};
  if(unresolved)await assert.rejects(guard.refreshPending(scope),{code:'PAYMENT_PENDING'});else await guard.refreshPending(scope);
  assert.deepEqual(checked,['a','b']);
 }
 sequelize.query=query;operations.reconcileDeposit=reconcile;
});
test('balayage KPay : consultation de chaque opération, sans chevauchement',async()=>{
 const file=require.resolve('../src/services/paymentProviders/kpayReconciliation'),load=Module._load,seen=[];let sql;
 Module._load=function(name,...rest){
  if(name==='../../config/kpay')return {getConfig:()=>({mode:'production'})};
  if(name==='../kpayOperations')return {reconcileDeposit:async id=>{seen.push(id)}};
  if(name==='../../config/database')return {query:async text=>{sql=text;return [[{id:'a'},{id:'b'}]]}};
  return load.call(this,name,...rest);
 };
 try{delete require.cache[file];const {sweep}=require(file);await Promise.all([sweep(),sweep()])}finally{Module._load=load;delete require.cache[file]}
 assert.deepEqual(seen,['a','b']);assert.match(sql,/'kpay'\)='kpay'/);assert.doesNotMatch(sql,/kind[^)]*'PAYOUT'/);
});
// Tables temporaires propres à chaque connexion : aucune donnée de la base n'est lue ni modifiée.
const pg={skip:!process.env.PENDING_PAYMENT_PG};
const tables=transaction=>query.call(sequelize,`CREATE TEMP TABLE payments(id uuid,event_id uuid,candidate_id uuid,voter_phone text,status text) ON COMMIT DROP;
 CREATE TEMP TABLE kpay_operations(id uuid,domain_id uuid,kind text,environment text,request_key uuid,status text,error_code text,started_at timestamptz,created_at timestamptz,updated_at timestamptz) ON COMMIT DROP`,{transaction,logging:false});
test('demandes bloquantes : même numéro et même candidat, sans limite d’ancienneté',pg,async()=>{
 await sequelize.transaction(async transaction=>{
  await tables(transaction);
  const run=sql=>query.call(sequelize,sql,{transaction,logging:false});
  const cases=[
   ['en attente',{},true],['incertaine',{op:'UNKNOWN'},true],['à rapprocher',{op:'RECONCILIATION'},true],['envoi imminent',{op:'CREATED',started:'NULL',age:'1 second'},true],
   ['échec confirmé',{payment:'failed',op:'FAILED'},false],['réussie',{payment:'success',op:'COMPLETED'},false],
   ['jamais envoyée',{op:'CREATED',started:'NULL',error:"'NO_PAYMENT_PROVIDER'",age:'1 minute'},false],['ancienne sans résultat',{age:'36 minutes'},true],['très ancienne sans résultat',{op:'UNKNOWN',age:'90 days'},true],
   ['autre numéro',{phone:'237611111111'},false],['autre candidat',{candidate:scope.event_id},false],['même tentative',{key:scope.request_id},false]];
  for(const [name,c,blocked] of cases){
   const at=`now()-interval '${c.age||'10 minutes'}'`,id=crypto.randomUUID();
   await run(`TRUNCATE payments,kpay_operations;INSERT INTO payments VALUES('${id}','${scope.event_id}','${c.candidate||scope.candidate_id}','${c.phone||scope.phone}','${c.payment||'pending'}');
    INSERT INTO kpay_operations VALUES('${crypto.randomUUID()}','${id}','DEPOSIT','production','${c.key||crypto.randomUUID()}','${c.op||'PENDING'}',${c.error||'NULL'},${c.started||at},${at},${at})`);
   const attempt=guard.assertNoPending(scope,transaction);
   if(blocked)await assert.rejects(attempt,{code:'PAYMENT_PENDING'},name);else await assert.doesNotReject(attempt,name);
  }
 });
});
test('deux appareils : la seconde demande attend la fin de la première',pg,async()=>{
 const order=[];let locked,release;const held=new Promise(r=>{locked=r}),go=new Promise(r=>{release=r});
 const first=sequelize.transaction(async t=>{await tables(t);await guard.assertNoPending(scope,t);order.push('première');locked();await go;order.push('fin première')});
 await held;
 const second=sequelize.transaction(async t=>{await tables(t);await guard.assertNoPending({...scope,request_id:crypto.randomUUID()},t);order.push('seconde')});
 await new Promise(r=>setTimeout(r,2500));release();await Promise.all([first,second]);
 assert.deepEqual(order,['première','fin première','seconde']);
});
