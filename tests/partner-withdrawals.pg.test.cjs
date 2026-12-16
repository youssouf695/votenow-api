// Parcours réel partnerFinance sur PostgreSQL LOCAL jetable (schéma VoteNow sans données).
// PARTNER_TEST_PGHOST=<répertoire de socket ou loopback> PARTNER_TEST_PGDATABASE=<base *_test>
//   node --test tests/partner-withdrawals.pg.test.cjs
// Sans ces variables, les tests sont ignorés : jamais de connexion à la base partagée.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

const host=process.env.PARTNER_TEST_PGHOST,database=process.env.PARTNER_TEST_PGDATABASE;
const skip=host&&database?false:'base locale de test non fournie';
if(!skip){
 if(!(host.startsWith('/')||['localhost','127.0.0.1','::1'].includes(host))||!database.endsWith('_test'))
  throw new Error('Base locale dont le nom finit par _test obligatoire.');
 // Définies avant le chargement de dotenv, qui n’écrase pas les variables existantes.
 Object.assign(process.env,{DB_HOST:host,DB_PORT:process.env.PARTNER_TEST_PGPORT||'5432',DB_NAME:database,
  DB_USER:process.env.PARTNER_TEST_PGUSER||'postgres',DB_PASSWORD:'',DB_SSL:'false',NODE_ENV:'test',
  JWT_SECRET:'isolated-test-secret-0123456789abcdef',WITHDRAWAL_OTP_SECRET:'isolated-test-secret-0123456789abcdef'});
}
let db,finance,journal,authorization,account,codes=[];
const rows=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});

before(async()=>{
 if(skip)return;
 db=require('../src/config/database');
 const [server]=await rows('SELECT inet_server_addr() IS NULL OR host(inet_server_addr()) IN (\'127.0.0.1\',\'::1\') AS local,current_database() AS name');
 assert.ok(server.local&&server.name===database,'connexion locale exigée');
 // Seules les dépendances externes sont remplacées : devis prestataire, e-mail, politique de revue.
 const sponsored=require('../src/services/sponsoredPayout'),review=require('../src/services/withdrawalReview');
 authorization=require('../src/services/withdrawalAuthorization');
 account=randomUUID();const capability=randomUUID();
 sponsored.limits=async()=>({minimum:1,maximum:1000000});
 sponsored.quote=async(amount,rail)=>({policy:sponsored.POLICY,amount,net:amount,fee:0,gross:amount+10,provider_fee:10,
  network:'TEST',environment:'production',net_contract:'gross_less_fee_v1',
  provider_selection:{provider_code:'kpay',account_id:account,account_key:'test',capability_id:capability,rail,direction:'payout',amount},tariff_terms:{}});
 review.policy=async()=>({automatic:false,threshold_fcfa:null,email_notifications:false});
 authorization.sendChallenge=async challenge=>{codes.push(challenge.code);};
 finance=require('../src/services/partnerFinance');journal=require('../src/services/withdrawalJournal');
 await put('provider_accounts',{id:account,provider_code:'kpay',account_key:`test-${account}`,environment:'production'});
 await put('payout_fee_funding',{account_id:account,funded_fcfa:1000});
});
after(async()=>{if(db)await db.close();});

// Données de départ seulement : déclencheurs et clés étrangères suspendus pour cette transaction.
async function seed(sql,bind){return db.transaction(async t=>{
 await db.query("SET LOCAL session_replication_role='replica'",{transaction:t,logging:false});await rows(sql,bind,t);});}
const put=(table,value)=>seed(`INSERT INTO ${table}(${Object.keys(value)}) SELECT ${Object.keys(value)} FROM jsonb_populate_record(NULL::${table},$1::jsonb)`,[JSON.stringify(value)]);
async function partner(earned=10000){
 const user={id:randomUUID(),email:`${randomUUID()}@example.invalid`,full_name:'Partenaire Test'};
 const key=()=>randomUUID().replace(/-/g,'').slice(0,26).toUpperCase(),id=key(),agreement=key(),beneficiary=randomUUID(),now=new Date();
 await put('users',{...user,created_at:now,updated_at:now});
 await put('partner_agreements',{id:agreement,partner_id:id,version:1,title:'Test',rendered:'Test',digest:'0'.repeat(64),status:'signed',signed_at:now,
  signer_id:user.id,consents:{},signature_evidence:{},signed_pdf:'\\x00',signed_pdf_digest:'0'.repeat(64)});
 await put('partners',{id,user_id:user.id,referral_code:key().slice(0,20),status:'active',agreement_id:agreement});
 await put('withdrawal_beneficiaries',{id:beneficiary,user_id:user.id,full_name:'Test',phone:'237699000000',method:'mtn_momo',attempts:0,verified_at:now,created_at:now,updated_at:now});
 await put('partner_commission_entries',{partner_id:id,kind:'accrual',payment_id:randomUUID(),commission_base_fcfa:earned,share_bps:300,amount_fcfa:earned});
 return {user,id,beneficiary};
}
async function prepare(p,amount){
 const input={amount,beneficiary_id:p.beneficiary},quote=await finance.quote(p.user,input),otp=await finance.sendOtp(p.user,input);
 return {...input,authorization_id:otp.authorization_id,otp_code:codes.at(-1),expected_fee:quote.fee,expected_net:quote.net,expected_policy:quote.expected_policy};
}
const ask=async(p,amount)=>(await finance.request(p.user,await prepare(p,amount))).withdrawal;
// Règlement administratif : preuve en attente, écriture comptable, puis clôture, comme le contrôleur.
async function settle(withdrawal){
 await db.transaction(async t=>{
  const [row]=await rows('SELECT * FROM withdrawals WHERE public_id=$1 FOR UPDATE',[withdrawal.public_id],t);
  const admin=randomUUID(),now=new Date();
  await db.query("SET LOCAL session_replication_role='replica'",{transaction:t,logging:false});
  await rows(`INSERT INTO withdrawal_manual_settlements(id,withdrawal_id,amount_fcfa,method,external_reference,evidence_ref,reason,proposed_by,created_at)
   VALUES($1,$2,$3,$4,'TEST','TEST','Règlement de test isolé',$5,$6)`,[randomUUID(),row.id,row.net_fcfa,'cash',admin,now],t);
  await db.query("SET LOCAL session_replication_role='origin'",{transaction:t,logging:false});
  await journal.postWithdrawal(row,'settle','admin_manual_settlement',t,null,'release');
  await rows("UPDATE withdrawals SET status='done',completed_at=clock_timestamp() WHERE id=$1",[row.id],t);
 });
}
const balance=async p=>(await finance.overview(p.user)).balance;

test('10 000 gagnés, 4 000 réglés : 6 000 affichés puis réellement retirables',{skip},async()=>{
 const p=await partner();
 await settle(await ask(p,4000));
 assert.deepEqual(await balance(p),{available:6000,earned:10000,reserved:0,paid:4000});
 await assert.rejects(finance.quote(p.user,{amount:6001,beneficiary_id:p.beneficiary}),{code:'PARTNER_BALANCE_INSUFFICIENT'});
 const second=await ask(p,6000);
 assert.deepEqual(await balance(p),{available:0,earned:10000,reserved:6000,paid:4000});
 await settle(second);
 assert.deepEqual(await balance(p),{available:0,earned:10000,reserved:0,paid:10000});
 const ledger=await rows(`SELECT l.account,sum(l.amount)::int AS total FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) l(account text,amount numeric)
  WHERE l.account LIKE '%'||$1 GROUP BY 1 ORDER BY 1`,[p.id]);
 assert.deepEqual(ledger.map(x=>x.total),[10000,0],'dette débitée de 10 000, réserve soldée');
});
test('annulation : montant restitué une seule fois et de nouveau disponible',{skip},async()=>{
 const p=await partner(),w=await ask(p,4000);
 assert.equal((await balance(p)).available,6000);
 await finance.cancel(p.user,w.public_id);
 assert.deepEqual(await balance(p),{available:10000,earned:10000,reserved:0,paid:0});
 await assert.rejects(finance.cancel(p.user,w.public_id),{status:409});
 assert.equal((await balance(p)).available,10000);
 await ask(p,10000);
});
test('rejeu de la même demande : une seule réservation',{skip},async()=>{
 const p=await partner(),input=await prepare(p,7000);
 const first=await finance.request(p.user,input),replay=await finance.request(p.user,input);
 assert.equal(first.withdrawal.public_id,replay.withdrawal.public_id);
 assert.deepEqual(await balance(p),{available:3000,earned:10000,reserved:7000,paid:0});
});
test('deux réservations simultanées des mêmes fonds : une seule aboutit',{skip},async()=>{
 const p=await partner(),base=await ask(p,1);
 await finance.cancel(p.user,base.public_id);
 const reserve=()=>db.transaction(async t=>{
  const id=randomUUID(),quote=await require('../src/services/sponsoredPayout').quote(7000,'mtn_momo');
  const [row]=await rows(`INSERT INTO withdrawals(id,organizer_id,partner_id,public_id,processing_mode,fee_policy,fee_fcfa,net_fcfa,pricing_snapshot,
   beneficiary_verified_at,beneficiary_id,request_key,destination_name,amount_fcfa,method,destination_phone,status,requested_at,created_at,updated_at)
   SELECT $1,organizer_id,partner_id,$2,'manual',fee_policy,0,7000,$3::jsonb,beneficiary_verified_at,beneficiary_id,$4,destination_name,7000,method,destination_phone,'pending',now(),now(),now()
   FROM withdrawals WHERE public_id=$5 RETURNING *`,[id,id.replace(/-/g,'').slice(0,26),JSON.stringify(quote),randomUUID(),base.public_id],t);
  await journal.postWithdrawal(row,'reserve','test',t);
 });
 const results=await Promise.allSettled([reserve(),reserve()]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(results.find(r=>r.status==='rejected').reason.code,'PARTNER_BALANCE_INSUFFICIENT');
 assert.deepEqual(await balance(p),{available:3000,earned:10000,reserved:7000,paid:0});
});
test('un partenaire ne voit ni n’annule le retrait d’un autre, et le solde organisateur reste intact',{skip},async()=>{
 const a=await partner(),b=await partner(),w=await ask(a,4000);
 await assert.rejects(finance.cancel(b.user,w.public_id),{status:409});
 assert.equal((await balance(b)).available,10000);
 const [user]=await rows('SELECT coalesce(balance_fcfa,0)::int AS balance FROM users WHERE id=$1',[a.user.id]);
 assert.equal(user.balance,0);
 const [entries]=await rows('SELECT count(*)::int AS n FROM financial_journal_entries e JOIN withdrawals w ON w.id=e.withdrawal_id WHERE w.partner_id=$1',[a.id]);
 assert.equal(entries.n,0);
});
