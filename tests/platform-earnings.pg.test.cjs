// Retrait des gains de VoteNow sur PostgreSQL LOCAL jetable (schéma VoteNow sans données).
// PARTNER_TEST_PGHOST=<socket ou loopback> PARTNER_TEST_PGDATABASE=<base *_test> node --test tests/platform-earnings.pg.test.cjs
// Sans ces variables, les tests sont ignorés : jamais de connexion à la base partagée.
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const host=process.env.PARTNER_TEST_PGHOST,database=process.env.PARTNER_TEST_PGDATABASE;
const skip=host&&database?false:'base locale de test non fournie';
if(!skip){
 if(!(host.startsWith('/')||['localhost','127.0.0.1','::1'].includes(host))||!database.endsWith('_test'))throw new Error('Base locale dont le nom finit par _test obligatoire.');
 Object.assign(process.env,{DB_HOST:host,DB_PORT:process.env.PARTNER_TEST_PGPORT||'5432',DB_NAME:database,DB_USER:process.env.PARTNER_TEST_PGUSER||'postgres',DB_PASSWORD:'',DB_SSL:'false',NODE_ENV:'test',
  JWT_SECRET:'isolated-test-secret-0123456789abcdef',WITHDRAWAL_OTP_SECRET:'isolated-test-secret-0123456789abcdef'});
}
let db,service,authorization,processing,account,cash,codes=[],mails=[],failSend=null;
const rows=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await rows(...args))[0];
const seed=(sql,bind=[])=>db.transaction(async t=>{await db.query("SET LOCAL session_replication_role='replica'",{transaction:t,logging:false});await rows(sql,bind,t);});
const put=(table,value)=>seed(`INSERT INTO ${table}(${Object.keys(value)}) SELECT ${Object.keys(value)} FROM jsonb_populate_record(NULL::${table},$1::jsonb)`,[JSON.stringify(value)]);
const script=name=>db.query(readFileSync(join(__dirname,'../scripts',name),'utf8'),{logging:false});
const book=(kind,lines)=>seed('INSERT INTO financial_book(kind,source_id,nominal_fcfa,lines) VALUES($1,$2,0,$3::jsonb)',
 [kind,randomUUID(),JSON.stringify(Object.entries(lines).map(([account,amount])=>({account,amount})))]);
const FEE=10;

before(async()=>{
 if(skip)return;
 db=require('../src/config/database');
 const server=await one("SELECT inet_server_addr() IS NULL OR host(inet_server_addr()) IN ('127.0.0.1','::1') AS local,current_database() AS name");
 assert.ok(server.local&&server.name===database,'connexion locale exigée');
 await script('platform-earnings.sql');await script('platform-earnings.sql');
 const sponsored=require('../src/services/sponsoredPayout');
 authorization=require('../src/services/withdrawalAuthorization');processing=require('../src/services/withdrawalProcessing');
 account=randomUUID();const capability=randomUUID();
 sponsored.limits=async()=>({minimum:100,maximum:1000000});
 sponsored.quote=async(amount,rail)=>({policy:sponsored.POLICY,amount,net:amount,fee:0,gross:amount+FEE,provider_fee:FEE,network:'TEST',environment:'production',net_contract:'gross_less_fee_v1',
  provider_selection:{provider_code:'kpay',account_id:account,account_key:'test',capability_id:capability,rail,direction:'payout',amount},tariff_terms:{}});
 require('../src/services/paymentProviders/manager').accountBalance=async()=>{if(cash===null)throw new Error('injoignable');return {total:cash};};
 authorization.sendChallenge=async challenge=>{codes.push(challenge.code);};
 require('../src/services/email').sendTransactionalEmail=async(to,content)=>{mails.push(content.textContent);if(failSend)throw failSend;};
 service=require('../src/services/platformEarnings');
});
after(async()=>{if(db)await db.close();});
// Chaque test repart d'une base vide : 10 000 FCFA de commission et 50 000 FCFA dus à un organisateur.
beforeEach(async()=>{
 if(skip)return;
 codes=[];mails=[];failSend=null;cash=100000;
 await seed('TRUNCATE financial_book,platform_earnings_entries,platform_withdrawal_unlocks,platform_beneficiaries,withdrawal_authorizations,payout_fee_reservations,partner_commission_entries,kpay_operations,withdrawals,withdrawal_beneficiaries,admin_withdrawal_permissions,wallet_accounts,provider_accounts,payment_providers,users CASCADE');
 await put('payment_providers',{id:randomUUID(),code:'kpay',enabled:true});
 await put('provider_accounts',{id:account,provider_code:'kpay',account_key:'test',environment:'production',enabled:true});
 await put('payout_fee_funding',{account_id:account,funded_fcfa:0});
 await put('users',{id:randomUUID(),email:'organisateur@example.invalid',full_name:'Organisateur',role:'organizer',balance_fcfa:50000,created_at:new Date(),updated_at:new Date()});
 await book('mobile_vote',{commercial_commission:-10000,collection_receivable:10000});
});
async function admin({allowed=true,waited=true}={}){
 const user={id:randomUUID(),email:`${randomUUID()}@example.invalid`,full_name:'Administrateur',role:'admin',password_hash:await require('bcryptjs').hash('mot-de-passe',4)};
 const now=new Date(),number=randomUUID();
 await put('users',{...user,balance_fcfa:0,created_at:now,updated_at:now});
 await put('admin_withdrawal_permissions',{admin_id:user.id,can_initiate:true,can_manual_settle:true,can_withdraw_platform:allowed,updated_at:now});
 await put('withdrawal_beneficiaries',{id:number,public_id:number.replace(/-/g,'').slice(0,26).toUpperCase(),user_id:user.id,full_name:'Test',phone:'237699000000',method:'mtn_momo',attempts:0,verified_at:now,created_at:now,updated_at:now});
 const {beneficiary}=await service.addBeneficiary(user,number);
 if(waited)await age(beneficiary.id);
 return {user,number,beneficiary:beneficiary.id};
}
const age=id=>seed("UPDATE platform_beneficiaries SET created_at=now()-interval '25 hours',available_at=now()-interval '1 hour' WHERE id=$1",[id]);
const order=(a,amount,extra={})=>({amount,beneficiary_id:a.beneficiary,request_key:randomUUID(),...extra});
const now=async()=>service.position(await service.treasury());
// L'envoi au prestataire est remplacé : la demande reste réservée, en attente.
const blocked=async work=>{const send=processing.processWithdrawal;processing.processWithdrawal=async(id,action,...rest)=>{if(action==='approve')throw Object.assign(new Error('attente'),{code:'PAYOUT_TREASURY_INSUFFICIENT'});return send(id,action,...rest);};
 try{return await work();}finally{processing.processWithdrawal=send;}};
const ask=(a,amount)=>blocked(()=>service.withdraw(a.user,order(a,amount)));
const ledger=async account=>Number((await one("SELECT coalesce(sum(l.amount),0) AS n FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) l(account text,amount numeric) WHERE l.account LIKE $1",[account])).n);

test('désactivé par défaut, et refusé à un administrateur non autorisé même en base',{skip},async()=>{
 const a=await admin({allowed:false});
 assert.equal(await service.permitted(a.user.id),false);
 assert.equal(await service.permitted(randomUUID()),false);
 await assert.rejects(ask(a,1000),{status:404});
 const [{n}]=await rows('SELECT count(*)::int AS n FROM withdrawals');assert.equal(n,0);
 await assert.rejects(rows(`INSERT INTO withdrawals(id,organizer_id,platform,processing_mode,amount_fcfa,method,destination_phone,destination_name,beneficiary_id,status,requested_at,created_at,updated_at)
  VALUES($1,$2,true,'automatic',1000,'mtn_momo','237699000000','Test',$3,'pending',now(),now(),now())`,[randomUUID(),a.user.id,a.number]),/authorized administrator/);
});
test('déverrouillage : mot de passe, code à usage unique, essais limités, expiration',{skip},async()=>{
 const {user}=await admin(),other=await admin();
 await assert.rejects(service.requestUnlock(user,'faux'),{status:403});assert.equal(codes.length,0);
 const first=await service.requestUnlock(user,'mot-de-passe'),good=codes.at(-1),wrong=good==='111111'?'222222':'111111';
 // Essais simultanés compris : jamais plus de cinq vérifications.
 const tries=await Promise.allSettled(Array.from({length:8},()=>service.confirmUnlock(user,{authorization_id:first.authorization_id,code:wrong})));
 assert.ok(tries.every(item=>item.status==='rejected'));
 assert.equal((await one('SELECT attempts FROM withdrawal_authorizations WHERE id=$1',[first.authorization_id])).attempts,5);
 await assert.rejects(service.confirmUnlock(user,{authorization_id:first.authorization_id,code:good}),{status:429});
 const second=await service.requestUnlock(user,'mot-de-passe'),proof={authorization_id:second.authorization_id,code:codes.at(-1)};
 await assert.rejects(service.confirmUnlock(other.user,proof));
 const {token}=await service.confirmUnlock(user,proof);
 await assert.rejects(service.confirmUnlock(user,proof),'code à usage unique');
 assert.equal(await service.unlocked(user.id,token),true);
 assert.equal(await service.unlocked(other.user.id,token),false);
 assert.equal(await service.unlocked(user.id,undefined),false);
 await seed("UPDATE platform_withdrawal_unlocks SET created_at=now()-interval '11 minutes',expires_at=now()-interval '1 minute'");
 assert.equal(await service.unlocked(user.id,token),false);
});
test('jamais l’argent des autres : part nette, argent dû, solde inconnu',{skip},async()=>{
 const a=await admin();
 assert.equal((await now()).withdrawable,10000);
 cash=55000;assert.equal((await now()).withdrawable,5000);
 await assert.rejects(ask(a,5000),{code:'PLATFORM_FUNDS_INSUFFICIENT'},'les frais comptent');
 cash=50000;assert.deepEqual([(await now()).withdrawable,(await now()).limited_by],[0,'treasury']);
 cash=null;assert.deepEqual([(await now()).withdrawable,(await now()).limited_by],[0,'unknown_balance']);
 await assert.rejects(ask(a,100),{status:409});
 cash=100000;
 await put('kpay_operations',{id:randomUUID(),kind:'DEPOSIT',domain_id:randomUUID(),request_key:randomUUID(),external_id:randomUUID(),fingerprint:'x',environment:'production',status:'RECONCILIATION',expected_amount:45000,target_net:45000,request_payload:{},pricing_snapshot:{},created_at:new Date(),updated_at:new Date()});
 assert.equal((await now()).withdrawable,5000,'un paiement à vérifier n’est pas à VoteNow');
});
test('numéro : 24 heures d’attente, puis refus s’il a changé',{skip},async()=>{
 const a=await admin({waited:false});
 await assert.rejects(ask(a,1000),{code:'PLATFORM_BENEFICIARY_WAITING'});
 await age(a.beneficiary);
 await seed("UPDATE withdrawal_beneficiaries SET phone='237677000000' WHERE id=$1",[a.number]);
 await assert.rejects(ask(a,1000),{code:'PLATFORM_BENEFICIARY_CHANGED'});
 const b=await admin();
 await assert.rejects(ask({user:a.user,beneficiary:b.beneficiary},1000),{status:404});
 await service.removeBeneficiary(b.user,b.beneficiary);
 await assert.rejects(ask(b,1000),{status:404});
 assert.ok(mails.some(text=>text.includes('24 heures')));
});
test('réservation, rejeu, un seul retrait à la fois, annulation',{skip},async()=>{
 const a=await admin(),input=order(a,4000);
 const first=await blocked(()=>service.withdraw(a.user,input)),again=await blocked(()=>service.withdraw(a.user,input));
 assert.equal(first.withdrawal.id,again.withdrawal.id);
 let p=await now();assert.deepEqual([p.withdrawable,p.reserved,p.owed],[5990,4000,50000]);
 assert.equal(await ledger('votenow_payout_reserved:%'),-4000);
 await assert.rejects(ask(a,1000),{code:'PLATFORM_WITHDRAWAL_PENDING'});
 const {id}=await one('SELECT id FROM withdrawals WHERE platform');
 await assert.rejects(processing.processWithdrawal(id,'reject',a.user,'refus'),{status:404},'l’écran habituel des retraits ne peut pas y toucher');
 await assert.rejects(processing.processWithdrawal(id,'approve',(await admin()).user),{status:404});
 await service.cancel(a.user,first.withdrawal.id);
 p=await now();assert.deepEqual([p.withdrawable,p.reserved],[10000,0]);
 assert.equal(await ledger('votenow_withdrawn'),0);
 await assert.rejects(service.cancel(a.user,first.withdrawal.id),{status:409});
 assert.equal(Number((await one("SELECT balance_fcfa FROM users WHERE id=$1",[a.user.id])).balance_fcfa),0);
});
test('deux demandes simultanées : une seule aboutit',{skip},async()=>{
 const a=await admin();
 const results=await blocked(()=>Promise.allSettled([service.withdraw(a.user,order(a,6000)),service.withdraw(a.user,order(a,6000))]));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1,results.map(r=>r.reason?.message).join());
 assert.equal((await now()).reserved,6000);
});
test('versement confirmé puis échec d’un autre : grand livre juste',{skip},async()=>{
 const a=await admin(),journal=require('../src/services/withdrawalJournal');
 const close=async(kind,status)=>{
  const row=await one("SELECT * FROM withdrawals WHERE platform AND status='pending'"),op=randomUUID();
  await put('kpay_operations',{id:op,kind:'PAYOUT',domain_id:row.id,request_key:row.id,external_id:op,fingerprint:'x',environment:'production',status:'COMPLETED',expected_amount:row.amount_fcfa,target_net:row.amount_fcfa,request_payload:{},pricing_snapshot:row.pricing_snapshot,created_at:new Date(),updated_at:new Date()});
  await db.transaction(async t=>{await journal.postWithdrawal(row,kind,'provider',t,op);await rows("UPDATE withdrawals SET status=$2,completed_at=now()-interval '5 minutes' WHERE id=$1",[row.id,status],t);});
 };
 await ask(a,3000);await close('settle','done');
 assert.equal(await ledger('votenow_withdrawn'),3000);assert.equal(await ledger('provider_outflow'),-3000);assert.equal(await ledger('votenow_payout_reserved:%'),0);
 await ask(a,2000);await close('release','rejected');
 const p=await now();assert.deepEqual([p.withdrawn,p.reserved],[3000,0]);assert.ok(p.withdrawable<=7000);
});
test('retrait fait chez le prestataire : enregistré une fois, corrigeable une fois',{skip},async()=>{
 const {user}=await admin();
 const input={amount:2500,occurred_on:'2026-12-01',provider_code:'kpay',external_reference:'REF-0001',reason:'Retrait fait sur le tableau de bord'};
 const {id}=await service.recordExternal(user,input);
 assert.equal((await now()).withdrawable,7500);
 await assert.rejects(service.recordExternal(user,input),{status:409});
 for(const occurred_on of ['2999-01-01','2026-13-01'])await assert.rejects(service.recordExternal(user,{...input,external_reference:'REF-2',occurred_on}),{status:400});
 await service.reverseExternal(user,id,{reason:'Montant saisi par erreur'});
 assert.equal((await now()).withdrawable,10000);
 await assert.rejects(service.reverseExternal(user,id,{reason:'Montant saisi par erreur'}),{status:409});
 await service.recordExternal(user,{...input,amount:2600});
 assert.equal(await ledger('votenow_withdrawn'),2600);
 await assert.rejects(rows('DELETE FROM platform_earnings_entries'),/immuable/);
});
test('une alerte en panne ne bloque pas le retrait, et aucune donnée interne n’est renvoyée',{skip},async()=>{
 const a=await admin();failSend=new Error('panne');
 // Chemin réel jusqu'au devis d'envoi, indisponible ici : la demande reste en attente, avec son motif.
 const {withdrawal}=await service.withdraw(a.user,order(a,1000));
 assert.equal(withdrawal.status,'pending');assert.ok(withdrawal.blocked);
 const text=JSON.stringify(await service.overview(a.user));
 for(const secret of [a.user.id,a.number,account])assert.ok(!text.includes(secret));
});
test('envoi refusé si la trésorerie ne couvre plus l’argent dû',{skip},async()=>{
 const a=await admin();await ask(a,4000);
 cash=52000;await assert.rejects(service.assertCovered(),{code:'PLATFORM_FUNDS_INSUFFICIENT'});
});
test('la commission des partenaires n’est retirée qu’une fois de la part de VoteNow',{skip},async()=>{
 await book('partner_commission_accrual',{commercial_commission:1000,partner_total:-1000});
 await put('partner_commission_entries',{partner_id:'P'.repeat(26),kind:'accrual',payment_id:randomUUID(),commission_base_fcfa:10000,share_bps:1000,amount_fcfa:1000});
 assert.equal((await now()).net,9000);
});
test('adresses : inexistante sans autorisation, fermée sans déverrouillage, ouverte avec',{skip},async()=>{
 const allowed=(await admin()).user,refused=(await admin({allowed:false})).user;let user;
 const express=require('express'),app=express();
 app.use(express.json(),(req,res,next)=>{req.user=user;next();});
 app.use('/platform',require('../src/routes/platformEarningsRoutes'));
 const server=await new Promise(resolve=>{const started=app.listen(0,'127.0.0.1',()=>resolve(started));});
 const call=async(path,{method='GET',body,token}={})=>{const response=await fetch(`http://127.0.0.1:${server.address().port}${path}`,{method,
  headers:{'Content-Type':'application/json',...(token?{'X-Platform-Unlock':token}:{})},body:body&&JSON.stringify(body)});
  const text=await response.text();return {status:response.status,headers:response.headers,text,json:()=>JSON.parse(text)};};
 try{
  user=refused;
  const hidden=await call('/platform/access'),missing=await call('/platforms/access');
  assert.equal(hidden.status,404);assert.equal(hidden.headers.get('cache-control'),missing.headers.get('cache-control'));assert.equal(hidden.text.replace('platform/','platforms/'),missing.text,'réponse identique à une adresse inexistante');
  user=allowed;
  assert.equal((await call('/platform/access')).status,200);
  assert.equal((await call('/platform')).status,423);
  assert.equal((await call('/platform/withdrawals',{method:'POST',body:{amount:1000}})).status,423);
  assert.equal((await call('/platform/unlock',{method:'POST',body:{password:'faux'}})).status,403);
  const asked=await call('/platform/unlock',{method:'POST',body:{password:'mot-de-passe'}});
  const {token}=(await call('/platform/unlock/confirm',{method:'POST',body:{authorization_id:asked.json().authorization_id,code:codes.at(-1)}})).json();
  assert.equal((await call('/platform',{token})).json().position.withdrawable,10000);
  assert.equal((await call('/platform/withdrawals',{method:'POST',token,body:{amount:'x'}})).status,400);
  user=refused;assert.equal((await call('/platform',{token})).status,404);
  user=allowed;await call('/platform/lock',{method:'POST',token});
  assert.equal((await call('/platform',{token})).status,423);
 }finally{server.close();}
});

const operation=(status,extra={})=>put('kpay_operations',{id:randomUUID(),kind:'DEPOSIT',domain_id:randomUUID(),request_key:randomUUID(),external_id:randomUUID(),fingerprint:'x',environment:'production',status,
 expected_amount:45000,target_net:45000,request_payload:{},pricing_snapshot:{},created_at:new Date(),updated_at:new Date(),...extra});
test('un paiement pas encore confirmé n’est pas de l’argent libre, un paiement abandonné ne bloque plus',{skip},async()=>{
 await operation('PENDING');assert.equal((await now()).withdrawable,5000);
 await operation('PENDING',{created_at:new Date(Date.now()-72*3600000)});assert.equal((await now()).withdrawable,5000);
});
test('les frais des futurs versements sont gardés au taux réel du prestataire ; taux inconnu : aucun retrait',{skip},async()=>{
 const driver=require('../src/services/paymentProviders/kpay'),real=driver.tariff,capability=randomUUID();
 await put('provider_capabilities',{id:capability,account_id:account,rail:'mtn_momo',direction:'payout',enabled:true,min_amount:100,max_amount:1000000,priority:1,country:'CMR',currency:'XAF'});
 await put('provider_tariff_versions',{id:randomUUID(),capability_id:capability,effective_at:new Date(Date.now()-1000),source:'adapter',rate_units:0,fixed_fee:0,min_fee:0,rounding:'exact'});
 try{
  driver.tariff=async()=>({rate_units:2000000});const p=await now();
  assert.equal(p.fees,Math.ceil(50000*2/98));assert.equal(p.withdrawable,10000-p.fees);
  driver.tariff=async()=>{throw new Error('injoignable');};
  assert.deepEqual([(await now()).withdrawable,(await now()).limited_by],[0,'unknown_balance']);
 }finally{driver.tariff=real;await seed('DELETE FROM provider_tariff_versions');await seed('DELETE FROM provider_capabilities');}
});
// Parcours réel : demande, envoi à un faux prestataire, puis confirmation ou échec.
test('envoi réel : versé une seule fois, échec restitué, alertes, numéro retiré avant l’envoi',{skip},async()=>{
 const sponsored=require('../src/services/sponsoredPayout'),manager=require('../src/services/paymentProviders/manager'),kpay=require('../src/services/kpayOperations');
 const mode=require('../src/config/kpay').getConfig().mode,kept={revalidate:sponsored.revalidate,treasury:sponsored.checkTreasury,dispatch:manager.assertDispatch,adapter:manager.operationAdapter};
 const quote=sponsored.quote,sent=[];
 process.env.PAYMENT_PROVIDER_MANAGER_ENABLED='true';await seed('UPDATE payout_fee_funding SET funded_fcfa=1000');
 sponsored.quote=async(...args)=>({...await quote(...args),environment:mode});
 sponsored.revalidate=async withdrawal=>withdrawal.pricing_snapshot;sponsored.checkTreasury=async()=>{};manager.assertDispatch=async()=>{};
 manager.operationAdapter=()=>({initiate:async(direction,payload)=>{sent.push(payload);return {id:`PAY-${sent.length}`,externalId:payload.externalId,amount:payload.amount,status:'PENDING'};}});
 const event=(name,op)=>({event:`payout.${name}`,status:name.toUpperCase(),externalId:op.external_id,paymentId:op.provider_id,amount:op.expected_amount,netAmount:op.target_net,feeAmount:FEE,currency:'XAF'});
 const last=()=>one("SELECT * FROM kpay_operations WHERE kind='PAYOUT' ORDER BY created_at DESC LIMIT 1"),settle=()=>new Promise(done=>setTimeout(done,150));
 try{
  const a=await admin(),first=await service.withdraw(a.user,order(a,3000));
  assert.equal(first.withdrawal.status,'processing',first.withdrawal.blocked);assert.equal(sent.length,1,JSON.stringify([first.withdrawal.blocked,(await last()).error_code]));
  let op=await last();
  await Promise.all([kpay.applyEvent(event('completed',op)),kpay.applyEvent(event('completed',op))]);await settle();
  assert.equal((await one('SELECT status FROM withdrawals WHERE platform')).status,'done');
  assert.equal(await ledger('votenow_withdrawn'),3000);assert.equal(mails.filter(text=>text.includes('a été versé')).length,process.env.ADMIN_EMAIL?2:1);
  await seed("UPDATE withdrawals SET completed_at=now()-interval '5 minutes'");
  await service.withdraw(a.user,order(a,2000));op=await last();
  await kpay.applyEvent(event('failed',op),false,true);await settle();
  const p=await now();assert.deepEqual([p.withdrawn,p.reserved],[3000,0]);assert.ok(mails.some(text=>text.includes('n’a pas abouti')));
  const waiting=await ask(a,1000);await service.removeBeneficiary(a.user,a.beneficiary);
  const {id}=await one("SELECT id FROM withdrawals WHERE platform AND status='pending'"),count=sent.length;
  await assert.rejects(processing.processWithdrawal(id,'approve',null),{code:'PLATFORM_RECIPIENT_REVOKED'});assert.equal(sent.length,count);
  const other=await admin();await service.cancel(other.user,waiting.withdrawal.id);
  assert.equal((await now()).reserved,0);
 }finally{Object.assign(sponsored,{quote,revalidate:kept.revalidate,checkTreasury:kept.treasury});Object.assign(manager,{assertDispatch:kept.dispatch,operationAdapter:kept.adapter});}
});
test('grand livre et fiche : les retraits de VoteNow ne se voient que par un administrateur autorisé',{skip},async()=>{
 const a=await admin(),refused=(await admin({allowed:false})).user;await ask(a,2000);
 await service.recordExternal(a.user,{amount:500,occurred_on:'2026-12-01',provider_code:'kpay',external_reference:'REF-0009',reason:'Retrait fait sur le tableau de bord'});
 const layer=require('../src/routes/financialBookRoutes').stack.find(item=>item.route?.path==='/').route.stack[0].handle;
 const view=async user=>{let body,status=200;const res={set(){},status(code){status=code;return res;},json(value){body=value;return res;}};await layer({query:{},user},res);assert.equal(status,200);return body;};
 const open=await view(a.user),closed=await view(refused);
 assert.ok(open.entries.some(row=>row.kind==='platform_external_withdrawal')&&open.entries.some(row=>row.kind==='withdrawal_reserve'));
 assert.equal(/votenow_withdrawn|votenow_payout_reserved|platform_external/.test(JSON.stringify(closed)),false);assert.equal(closed.allocations.length,0);assert.equal(closed.entries.length,1);
 let detail;await require('../src/controllers/adminController').getUserDetails({params:{userId:a.user.id}},{status(){return this;},json(value){detail=value;}});
 assert.equal(JSON.parse(JSON.stringify(detail.user)).withdrawals.length,0);
});
test('un administrateur ne peut pas reprendre le compte d’un autre',{skip},async()=>{
 const target=(await admin()).user,intruder=(await admin({allowed:false})).user,controller=require('../src/controllers/adminController');
 const call=async(userId,body,action='updateUser')=>{let status=200;const res={status(code){status=code;return res;},json(){return res;},set(){return res;}};await controller[action]({params:{userId},body,user:intruder},res);return status;};
 for(const body of [{email:'x@example.invalid'},{password:'nouveau-passe'},{role:'organizer'}])assert.equal(await call(target.id,body),403);
 assert.equal(await call(intruder.id,{password:'nouveau-passe'}),403,'ni changer le sien sans mot de passe actuel');
 assert.equal(await call(target.id,{action:'delete',reason_code:'rules',message:'Test.'},'accountControl'),403);
 const organizer=await one("SELECT id FROM users WHERE role='organizer'");
 assert.equal(await call(organizer.id,{balance_fcfa:0}),400);
 assert.equal(await call(organizer.id,{password:'nouveau-passe'}),200);
 assert.equal((await one('SELECT auth_version FROM users WHERE id=$1',[organizer.id])).auth_version,1);
});
