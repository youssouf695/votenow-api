const axios=require('axios');
const jwt=require('jsonwebtoken');
const {normalizePhone}=require('../kpayAmounts');
const {outgoing}=require('../operationKinds');

const networks={mtn_momo:'MTN',orange_money:'ORANGE'};
const sessions=new Map();
const unavailable=()=>Object.assign(new Error('Service Mobile Money indisponible.'),{status:503});
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
function settings(route){
 const key=route.account_key||'default';
 if(!/^[a-z0-9_]+$/.test(key)||!['production','sandbox'].includes(route.environment))throw unavailable();
 const namespace=`CAMPAY_${route.environment.toUpperCase()}_${key.toUpperCase()}`;
 const param=name=>process.env[`${namespace}_${name}`];
 const defaultHost=route.environment==='sandbox'?'https://demo.campay.net':'https://www.campay.net';
 const url=new URL(param('BASE_URL')||defaultHost);
 const allowed=route.environment==='sandbox'?['demo.campay.net']:['campay.net','www.campay.net'];
 if(url.protocol!=='https:'||!allowed.includes(url.hostname)||url.username||url.password||url.port||
    url.search||url.hash||!['/','/api','/api/'].includes(url.pathname))throw unavailable();
 return {namespace,param,host:url.origin};
}
async function request(config,method,path,data,token,timeout=4500){
 try{
  return (await axios({method,url:config.host+'/api/'+path,data,timeout,maxRedirects:0,maxContentLength:1024*1024,
   headers:{'Content-Type':'application/json',...(token?{Authorization:'Token '+token}:{})}})).data;
 }catch(error){
  // An HTTP or network error on initiation does not establish non-execution.
  throw Object.assign(unavailable(),{providerHttpStatus:error.response?.status||null});
 }
}
async function token(config){
 const permanent=config.param('TOKEN');
 if(permanent)return permanent;
 const cached=sessions.get(config.namespace);
 if(cached?.expires>Date.now()+30000)return cached.token;
 if(!config.param('USERNAME')||!config.param('PASSWORD'))throw unavailable();
 const response=await request(config,'POST','token/',{username:config.param('USERNAME'),password:config.param('PASSWORD')});
 if(typeof response?.token!=='string'||!Number.isFinite(Number(response.expires_in))||Number(response.expires_in)<=0)throw unavailable();
 sessions.set(config.namespace,{token:response.token,expires:Date.now()+Number(response.expires_in)*1000});
 return response.token;
}
async function read(route,path,method='GET',body){
 const config=settings(route);
 return request(config,method,path,body,await token(config));
}
const numeric=value=>typeof value==='number'||(typeof value==='string'&&/^\d+(?:\.\d{1,4})?$/.test(value))?Number(value):null;
function railFor(route,phone){
 const config=settings(route);
 const value=config.param(route.rail==='mtn_momo'?'MTN_PREFIXES':'ORANGE_PREFIXES')||'';
 const other=config.param(route.rail==='mtn_momo'?'ORANGE_PREFIXES':'MTN_PREFIXES')||'';
 const local=normalizePhone(phone).slice(3);
 const matches=items=>items.split(',').map(x=>x.trim()).filter(x=>/^6\d{1,5}$/.test(x)).some(x=>local.startsWith(x));
 return matches(value)&&!matches(other);
}
function normalize(route,data,operation){
 if(!data||!uuid(data.reference))throw unavailable();
 const config=settings(route);
 const payout=outgoing(operation.kind);
 if(data.endpoint!==(payout?'withdraw':'collect'))throw unavailable();
 const prefix=payout?null:numeric(data.app_amount);
 const amount=numeric(data.amount);
 // CamPay Merchant mode receives the requested withdrawal amount; the merchant
 // bears the fee separately. Use the transaction amount as the net confirmation.
 const received=payout?numeric(config.param('PAYOUT_NET_FIELD')?data[config.param('PAYOUT_NET_FIELD')]:data.amount):prefix;
 const fee=payout?numeric(data[config.param('PAYOUT_FEE_FIELD')]):
  (prefix!==null&&amount!==null&&prefix<=amount?Math.round((amount-prefix)*10000)/10000:null);
 return {id:data.reference,externalId:data.external_reference,amount,currency:data.currency,
  provider:typeof data.operator==='string'?data.operator.toUpperCase():null,phoneNumber:data.phone_number,
  status:({PENDING:'PENDING',SUCCESSFUL:'COMPLETED',FAILED:'FAILED'})[data.status],
  reference:data.operator_reference||data.code,feeAmount:fee,netAmount:received,failureReason:data.reason};
}

module.exports={
 network:rail=>networks[rail],
 supports(route,{simulation=false}={}){
  const c=settings(route);
  return simulation||Boolean((!route.direction||route.contract_confirmed)&&(c.param('TOKEN')||(c.param('USERNAME')&&c.param('PASSWORD')))&&c.param('WEBHOOK_KEY'));
 },
 health(route){
  return this.supports(route)&&settings(route).param(route.rail==='mtn_momo'?'MTN_PREFIXES':'ORANGE_PREFIXES')?'available':'unknown';
 },
 eligible(route,phone){return this.supports(route)&&Boolean(phone&&railFor(route,phone));},
 async initiate(direction,payload,operation){
  const route={...operation.pricing_snapshot.provider_selection,environment:operation.environment};
  const config=settings(route);
  if(!uuid(payload.externalId))throw unavailable();
  let auth;
  try{auth=await token(config);}
  catch(error){error.code='PROVIDER_PRE_SEND';throw error;}
  const deposit=direction==='deposit';
  const data=await request(config,'POST',deposit?'collect/':'withdraw/',{
   amount:payload.amount,[deposit?'from':'to']:payload.phoneNumber,description:payload.description,
   external_reference:payload.externalId,...(deposit?{currency:'XAF'}:{})
  },auth,12000);
  if(!uuid(data?.reference))throw unavailable();
  // The acknowledgement establishes only the reference. Lookup proves the financial result.
  return {id:data.reference,externalId:payload.externalId,amount:payload.amount,currency:'XAF',
   provider:typeof data.operator==='string'?data.operator.toUpperCase():payload.provider,
   status:({SUCCESSFUL:'COMPLETED',FAILED:'FAILED'})[data.status]||'PENDING'};
 },
 async lookup(id,operation){
  const route={...operation.pricing_snapshot.provider_selection,environment:operation.environment};
  if(!uuid(id))throw unavailable();
  return normalize(route,await read(route,`transaction/${id}/`),operation);
 },
 async balance(route){
  const data=await read(route,'balance/');
  if(data?.currency!=='XAF'||numeric(data.total_balance)===null)throw unavailable();
  return {total:numeric(data.total_balance),mtn:numeric(data.mtn_balance),orange:numeric(data.orange_balance)};
 },
 history(route,body){return read(route,'history/','POST',body);},
 verifyCallback(route,signature){
  const key=settings(route).param('WEBHOOK_KEY');
  if(!key||typeof signature!=='string'||signature.length>8192)throw unavailable();
  return jwt.verify(signature,key,{algorithms:['HS256']});
 },
 quoteMerchantPayout(route,amount,terms){
  if(terms.source!=='configured'||terms.fixed_fee!==0||terms.min_fee!==0||terms.max_fee!==null||
    !Number.isSafeInteger(terms.rate_units)||terms.rate_units<0)return null;
  // Reserve a conservative fee estimate. The actual fee is reconciled from CamPay
  // after settlement; the organizer's requested amount remains the API amount.
  const fee=Number((BigInt(amount)*BigInt(terms.rate_units)+99999999n)/100000000n);
  if(!Number.isSafeInteger(fee)||amount+fee>2147483647)return null;
  return {gross:amount,fee,net:amount,cash_required:amount+fee,provider_fee_estimate:true,
   net_contract:'merchant_pays_fee_v1',payout_amount_mode:'recipient_net'};
 },
 quoteExactNet(route,amount,terms){
  const config=settings(route);
  if(!route.exact_net_confirmed||terms.source!=='configured'||
    !['net_amount','recipient_amount'].includes(config.param('PAYOUT_NET_FIELD'))||
    !['fee','fee_amount','charge_amount'].includes(config.param('PAYOUT_FEE_FIELD'))||
    terms.fixed_fee!==0||terms.min_fee!==0||terms.max_fee!==null)return null;
  return {...require('../kpayAmounts').grossForNet(amount,terms.rate_units/100000000,terms.rounding),net_contract:'gross_less_fee_v1'};
 }
};
