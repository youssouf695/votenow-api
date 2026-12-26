const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {skip,db,rows,seed,put,script,local,user,campaign,vote,stamp}=require('./support/localDatabase.cjs');
if(!skip)test.after(()=>db.close());
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Africa/Douala'});
test('Santé, nouveautés, décompte et journal',{skip},async t=>{
 await local();await script('admin-inbox.sql');await script('admin-inbox.sql');
 const health=require('../src/services/systemHealth'),inbox=require('../src/services/adminInbox'),audit=require('../src/services/transactionAudit');
 const admin=await user('admin',{created_at:new Date(Date.now()-60e3)}),before=await audit.activity({from:today(),to:today()});
 const owner=await user('organizer',{created_at:new Date()}),event=await campaign(owner,{created_at:new Date()});
 await t.test('le décompte suit les statuts et ignore les essais',async()=>{
  await vote(event,1000);await vote(event,500,{status:'failed'});await vote(event,500,{status:'pending'});
  const trial=await vote(event,700);
  await put('kpay_operations',{id:randomUUID(),kind:'DEPOSIT',domain_id:trial.id,external_id:randomUUID(),request_key:randomUUID(),fingerprint:randomUUID(),environment:'sandbox',status:'COMPLETED',expected_amount:700,request_payload:{},pricing_snapshot:{},...stamp()});
  const after=await audit.activity({from:today(),to:today()}),delta=key=>after[key]-before[key];
  assert.deepEqual(['total','succeeded','failed','pending','paid','unpaid'].map(delta),[3,1,1,1,1,1]);
  const list=await audit.list({from:today(),to:today(),event_id:event.id,environment:'real',type:'vote'});
  assert.equal(list.summary.total,3);assert.equal(list.summary.succeeded,1);assert.equal(list.summary.types.vote,3);
  assert.equal((await audit.list({event_id:event.id})).summary.total,4);
 });
 await t.test('chaque administrateur a ses propres nouveautés',async()=>{
  const other=await user('admin',{created_at:new Date(Date.now()-60e3)});
  let view=await inbox.summary(admin);
  assert.ok(view.users.items.find(row=>row.key===owner.id).unread);assert.ok(view.campaigns.items.find(row=>row.key===event.id).unread);
  await inbox.markRead(admin,{topic:'users',key:owner.id});
  assert.equal((await inbox.summary(admin)).users.unread,view.users.unread-1);
  await inbox.markRead(admin,{topic:'campaigns'});await inbox.markRead(admin,{topic:'messages'});
  view=await inbox.summary(admin);assert.equal(view.campaigns.unread,0);assert.equal(view.messages.unread,0);
  assert.ok((await inbox.summary(other)).users.items.find(row=>row.key===owner.id).unread);
  await assert.rejects(inbox.markRead(admin,{topic:'inconnu'}),{status:400});
  await assert.rejects(inbox.markRead(admin,{topic:'users',key:"x' OR 1"}),{status:400});
 });
 await t.test('les contrôles changent de couleur et une alerte vue redevient nouvelle si elle change',async()=>{
  const operation=()=>put('kpay_operations',{id:randomUUID(),kind:'DEPOSIT',domain_id:randomUUID(),external_id:randomUUID(),request_key:randomUUID(),fingerprint:randomUUID(),environment:'production',status:'UNKNOWN',expected_amount:2500,request_payload:{},pricing_snapshot:{},...stamp()});
  const find=async code=>(await health.status()).checks.find(row=>row.code===code),start=await find('blocked_payments');
  await operation();
  const blocked=await find('blocked_payments');
  assert.equal(blocked.tone,'warning');assert.equal(blocked.count-start.count,1);assert.equal(blocked.amount-start.amount,2500);
  await inbox.markRead(admin,{topic:'alerts'});assert.equal((await inbox.summary(admin)).alerts.unread,0);
  const extra=await operation();assert.equal((await inbox.summary(admin)).alerts.unread,1);
  // Même nombre, mais un autre paiement : l'alerte est de nouveau annoncée.
  await inbox.markRead(admin,{topic:'alerts'});await seed("UPDATE kpay_operations SET status='FAILED' WHERE id=$1",[extra.id]);
  await put('kpay_operations',{...extra,id:randomUUID(),domain_id:randomUUID(),external_id:randomUUID(),request_key:randomUUID(),fingerprint:randomUUID(),created_at:new Date(Date.now()+5000)});
  assert.equal((await inbox.summary(admin)).alerts.unread,1);
  const enabled=(await rows('SELECT id FROM provider_accounts WHERE enabled')).map(row=>row.id);
  t.after(()=>seed('UPDATE provider_accounts SET enabled=true WHERE id=ANY($1::uuid[])',[enabled]));
  await seed("UPDATE provider_accounts SET enabled=false WHERE environment='production'");
  assert.equal((await health.status()).level,'danger');assert.equal((await find('no_provider')).tone,'danger');
  assert.notEqual((await find('coverage')).tone,'success');
 });
 await t.test('le journal réunit les traces et cache les gains aux administrateurs non autorisés',async()=>{
  await require('../src/services/campaignControl').log(admin,'ACCOUNT_PROMOTED','account',owner.id,'Rôle modifié',{});
  const entry=await health.journal(admin,{category:'accounts'});
  assert.equal(entry.items[0].action,'ACCOUNT_PROMOTED');assert.equal(entry.items[0].subject,owner.full_name);
  await put('platform_earnings_entries',{id:randomUUID(),public_id:require('ulid').ulid(),kind:'external',amount_fcfa:1000,provider_code:'campay',external_reference:'REF-1234',occurred_on:today(),reason:'Sortie constatée chez le prestataire',actor_id:admin.id,created_at:new Date()});
  const has=async()=>(await health.journal(admin,{category:'money'})).items.some(row=>row.action==='EARNINGS_EXTERNAL');
  assert.equal(await has(),false);
  await seed('INSERT INTO admin_withdrawal_permissions(admin_id,can_withdraw_platform) VALUES($1,true)',[admin.id]);
  assert.equal(await has(),true);
  await assert.rejects(health.journal(admin,{category:'autre'}),{status:400});
  await rows('SELECT 1');
 });
 await t.test('la vue d’ensemble donne les petits chiffres',async()=>{
  const {activity}=await require('../src/services/adminBusiness').dashboard({from:today(),to:today()},admin);
  assert.ok(activity.running_campaigns>=1&&activity.new_organizers>=1&&activity.transactions.total>=3);assert.equal(activity.health.level,'danger');
 });
});
