const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const service=path.resolve(__dirname,'../src/services/paymentProviders');

function load(name,deps,env={}) {
 const mod={exports:{}};
 const req=require('node:module').createRequire(path.join(service,name+'.js'));
 vm.runInNewContext(fs.readFileSync(path.join(service,name+'.js'),'utf8'),{
  module:mod,exports:mod.exports,process:{env},Date,Buffer,URL,console,
  require:id=>Object.hasOwn(deps,id)?deps[id]:req(id),
 });
 return mod.exports;
}
const makeRoute=(id,provider_code,priority)=>({
 id,provider_code,priority,account_id:id,account_key:'default',environment:'production',direction:'deposit',rail:'mtn_momo',
 cooldown_seconds:120,failure_threshold:3,min_amount:50,max_amount:1000000,enabled:true,account_enabled:true,provider_enabled:true,
});
function manager(routes,driver,tariffs={}) {
 const runtime=load('runtime',{'../../config/database':{}});
 const service=load('manager',{
  './kpay':{},'./campay':{},'./runtime':runtime,
  '../../config/database':{query:async(sql,{replacements})=>{
   if(sql.includes('SELECT c.*'))return [routes.slice()];
   if(sql.includes('SELECT * FROM provider_tariff_versions'))return [[{
    id:replacements.id+'tariff',source:'configured',rate_units:0,fixed_fee:0,min_fee:0,max_fee:null,rounding:'exact',
    customer_fee_bps:tariffs[replacements.id]??null,
   }]];
   throw Error('Unexpected SQL');
  }},
 });
 return service.createManager(driver);
}
const opts={environment:'production',direction:'deposit',amount:1000,rail:'mtn_momo',phone:'237677777777',customerFees:500};
const adapter=(available=true)=>({supports:()=>true,eligible:async()=>available,network:()=> 'MTN'});
test('priority, temporary degradation and lower route availability',async()=>{
 const cam=makeRoute('cam','campay',1), kp=makeRoute('kp','kpay',2);
 const drivers={campay:adapter(),kpay:adapter()};
 assert.equal((await manager([cam,kp],drivers,{cam:300}).select(opts)).requested_amount_fcfa,1030);
 cam.failures=2;cam.health_updated_at=new Date().toISOString();
 assert.equal((await manager([cam,kp],drivers).select(opts)).provider_selection.provider_code,'kpay');
 cam.failures=0;
 assert.equal((await manager([cam,kp],{...drivers,campay:adapter(false)}).select(opts)).provider_selection.provider_code,'kpay');
});
test('fallback only before send and at the same consented price',async()=>{
 const route=makeRoute('kp','kpay',2);
 let snapshot;
 const operation={kind:'DEPOSIT',environment:'production',domain_id:'id',expected_amount:1050,request_payload:{phoneNumber:opts.phone},
  pricing_snapshot:{provider_selection:{rail:'mtn_momo'},votenow_payment_fee_bps:500,votenow_payment_fee_fcfa:50},
  update:async input=>{snapshot=input;}};
 const drivers={kpay:adapter()};
 await manager([route],drivers).replaceUnsentDeposit(operation,{});
 assert.equal(snapshot.pricing_snapshot.provider_selection.provider_code,'kpay');
 await assert.rejects(manager([route],drivers,{kp:300}).replaceUnsentDeposit(operation,{}),{code:'NO_PAYMENT_PROVIDER'});
 await assert.rejects(manager([route],drivers).replaceUnsentDeposit({...operation,started_at:new Date()},{}),{code:'NO_PAYMENT_PROVIDER'});
});
test('CamPay payout certification, normalization and request reference; transport ambiguity stays uncertain',async()=>{
 const requests=[];
 const id='b378aeee-89ce-4bd9-8745-ab2ec1762edb';
 const provider='dcbf44bb-65cf-4ad6-917e-aab9c991c526';
 const env={CAMPAY_SANDBOX_DEFAULT_TOKEN:'fixture',CAMPAY_SANDBOX_DEFAULT_WEBHOOK_KEY:'fixture',
  CAMPAY_SANDBOX_DEFAULT_MTN_PREFIXES:'67',CAMPAY_SANDBOX_DEFAULT_ORANGE_PREFIXES:'69',
  CAMPAY_SANDBOX_DEFAULT_PAYOUT_NET_FIELD:'net_amount',CAMPAY_SANDBOX_DEFAULT_PAYOUT_FEE_FIELD:'fee_amount'};
 const cam=load('campay',{axios:async args=>{
  requests.push(args);
  if(args.url.endsWith('/withdraw/'))return {data:{reference:provider,status:'PENDING'}};
  if(args.url.includes('/transaction/'))return {data:{reference:provider,external_reference:id,endpoint:'withdraw',status:'SUCCESSFUL',
   amount:'1020.00',net_amount:'1000.00',fee_amount:'20.00',currency:'XAF',operator:'MTN',phone_number:'237677777777'}};
  throw Object.assign(Error(),{response:{status:400}});
 }},env);
 const route={environment:'sandbox',account_key:'default',rail:'mtn_momo'};
 const terms={source:'configured',rate_units:2000000,fixed_fee:0,min_fee:0,max_fee:null,rounding:'round_fee'};
 assert.equal(cam.quoteExactNet(route,1000,terms),null);
 const quote=cam.quoteExactNet({...route,exact_net_confirmed:true},1000,terms);
 assert.equal(quote.gross,1020);assert.equal(quote.net,1000);
 const operation={kind:'PAYOUT',environment:'sandbox',pricing_snapshot:{provider_selection:route}};
 const payload={externalId:id,amount:1020,phoneNumber:opts.phone,provider:'MTN'};
 assert.equal((await cam.initiate('payout',payload,operation)).id,provider);
 assert.equal(requests[0].data.external_reference,id);
 assert.equal((await cam.lookup(provider,operation)).netAmount,1000);
 await assert.rejects(cam.initiate('deposit',payload,operation),error=>error.providerHttpStatus===400&&!error.definitive);
});
