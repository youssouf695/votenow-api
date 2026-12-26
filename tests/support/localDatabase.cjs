// PostgreSQL LOCAL jetable uniquement. Sans ces variables les tests sont ignorés : jamais de connexion à la base partagée.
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
const db=skip?null:require('../../src/config/database');
const rows=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await rows(...args))[0];
// Données de départ posées sans déclencheur ; les écritures testées, elles, les traversent tous.
const seed=(sql,bind=[])=>db.transaction(async t=>{await db.query("SET LOCAL session_replication_role='replica'",{transaction:t,logging:false});await rows(sql,bind,t);});
const put=async(table,value)=>{await seed(`INSERT INTO ${table}(${Object.keys(value)}) SELECT ${Object.keys(value)} FROM jsonb_populate_record(NULL::${table},$1::jsonb)`,[JSON.stringify(value)]);return value;};
const script=name=>db.query(readFileSync(join(__dirname,'../../scripts',name),'utf8'),{logging:false});
const book=(kind,source,lines,nominal=0)=>seed('INSERT INTO financial_book(kind,source_id,nominal_fcfa,lines) VALUES($1,$2,$3,$4::jsonb)',
 [kind,source,nominal,JSON.stringify(Object.entries(lines).map(([account,amount])=>({account,amount})))]);
async function local(){
 const server=await one("SELECT inet_server_addr() IS NULL OR host(inet_server_addr()) IN ('127.0.0.1','::1') AS local,current_database() AS name");
 assert.ok(server.local&&server.name===database,'connexion locale exigée');
}
const ledger=async account=>Number((await one("SELECT coalesce(sum(l.amount),0) AS n FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) l(account text,amount numeric) WHERE l.account LIKE $1",[account])).n);
const stamp=()=>({created_at:new Date(),updated_at:new Date()});
const user=(role='organizer',extra={})=>{const id=randomUUID();return put('users',{id,email:`${id}@example.invalid`,full_name:role==='admin'?'Admin 1':'Awa M.',role,is_verified:true,balance_fcfa:0,auth_version:0,...stamp(),...extra});};
async function campaign(owner,extra={}){
 const id=randomUUID();
 const event=await put('events',{id,organizer_id:owner.id,title:'Miss Campus',slug:`c-${id}`,status:'active',commission_rate:15,vote_price_fcfa:100,total_votes:0,total_collected:0,partners:[],registration_config:{},candidate_mode:'manual',registration_version:0,site_version:0,contract_publication_recorded:true,...stamp(),...extra});
 const candidate=await put('candidates',{id:randomUUID(),event_id:id,name:'Une candidate',vote_count:0,is_active:true,...stamp()});
 return {...event,candidate:candidate.id};
}
// Vote payé et comptabilisé ; isolated=false reproduit les gains antérieurs à l'isolation par campagne.
async function vote(event,amount,{isolated=true,rate=15,method='mtn_momo',partner=0,...extra}={}){
 const id=randomUUID(),commission=Math.round(amount*rate/100),net=amount-commission,count=Math.max(1,amount/100);
 const payment=await put('payments',{id,event_id:event.id,candidate_id:event.candidate,voter_phone:'237690000001',voter_name:'Votant',amount_fcfa:amount,votes_count:count,commission_amount:commission,net_to_organizer:net,commission_rate_applied:rate,method,status:'success',...stamp(),...extra});
 await book('mobile_vote',id,{collection_receivable:amount,[`organizer_available:${event.organizer_id}`]:-net,commercial_commission:-commission},amount);
 if(isolated)await book('campaign_allocation',id,{[`organizer_available:${event.organizer_id}`]:net,[`organizer_campaign_available:${event.id}`]:-net});
 await seed('UPDATE users SET balance_fcfa=balance_fcfa+$2 WHERE id=$1',[event.organizer_id,net]);
 await seed('UPDATE events SET total_votes=total_votes+$2,total_collected=total_collected+$3 WHERE id=$1',[event.id,count,amount]);
 await put('votes',{id:randomUUID(),payment_id:id,candidate_id:event.candidate,event_id:event.id,quantity:count,created_at:new Date()});
 return payment;
}
module.exports={skip,db,rows,one,seed,put,script,book,local,ledger,user,campaign,vote,stamp};
