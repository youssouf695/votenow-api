// Solde partenaire : vrais modules partnerBalance et withdrawalJournal, grand livre en mémoire.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function load(file,deps){
 deps={'./withdrawalScope':{isPlatform:async()=>false},...deps};
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/services',file),'utf8'),{module,exports:module.exports,
  Object,Number,Math,BigInt,Error,require:name=>Object.hasOwn(deps,name)?deps[name]:require(name)});
 return module.exports;
}
function fixture(earned){
 const entries=earned?[{partner_id:'P1',kind:'accrual',amount_fcfa:earned}]:[],organizer={balance:10000,deltas:[]};
 const db={QueryTypes:{SELECT:'SELECT'},query:async(sql,options={})=>{
  if(sql.includes('FROM partner_commission_entries')){
   const totals={};for(const e of entries)if(e.partner_id===options.bind[0])totals[e.kind]=(totals[e.kind]||0)+e.amount_fcfa;
   return Object.entries(totals).map(([kind,total])=>({kind,total:String(total)}));
  }
  if(sql.includes("'partner_id' AS partner_id"))return [{partner_id:null}];
  if(sql.includes('SELECT id FROM partners'))return [[{id:'P1'}]];
  if(sql.includes('UPDATE users SET balance_fcfa')){
   const {delta,amount}=options.replacements;
   if(delta<0&&organizer.balance<amount)return [[]];
   organizer.balance+=delta;organizer.deltas.push(delta);return [[{balance_fcfa:organizer.balance}]];
  }
  if(sql.includes('SELECT id FROM financial_accounts'))return [[{id:options.replacements.kind}]];
  return [[]];
 }};
 const lines=[];
 const balanceModule=load('partnerBalance.js',{'../config/database':db});
 const journal=load('withdrawalJournal.js',{'../config/database':db,'./partnerBalance':balanceModule,
  './sponsoredPayout':{POLICY:'votenow_pays_v1',postFee:async()=>{}},
  '../models':{PartnerCommissionEntry:{create:async row=>{entries.push({...row});}}},
  '../models/FinancialJournal':{FinancialJournalEntry:{create:async()=>{},findOne:async()=>({id:'reserve'})},
   FinancialJournalLine:{bulkCreate:async rows=>{lines.push(rows.map(r=>[r.side,r.account_id,r.amount_fcfa]));}}}});
 const post=(id,amount,kind,partner='P1')=>journal.postWithdrawal({id,organizer_id:'U1',partner_id:partner,amount_fcfa:amount},kind,'test',{});
 return {post,entries,organizer,lines,balance:()=>balanceModule.balance('P1')};
}
const plain=value=>JSON.parse(JSON.stringify(value));
const refused={code:'PARTNER_BALANCE_INSUFFICIENT'};

test('un retrait réglé n’est déduit qu’une fois et le reste est retirable',async()=>{
 const f=fixture(10000);
 await f.post('W1',4000,'reserve');
 assert.deepEqual(plain(await f.balance()),{available:6000,earned:10000,reserved:4000,paid:0});
 await f.post('W1',4000,'settle');
 assert.deepEqual(plain(await f.balance()),{available:6000,earned:10000,reserved:0,paid:4000});
 await assert.rejects(f.post('W2',6001,'reserve'),refused);
 await f.post('W2',6000,'reserve');await f.post('W2',6000,'settle');
 assert.deepEqual(plain(await f.balance()),{available:0,earned:10000,reserved:0,paid:10000});
 await assert.rejects(f.post('W3',1,'reserve'),refused);
});
test('une annulation restitue exactement le montant réservé',async()=>{
 const f=fixture(10000);
 await f.post('W1',4000,'reserve');await f.post('W1',4000,'release');
 assert.deepEqual(plain(await f.balance()),{available:10000,earned:10000,reserved:0,paid:0});
 await f.post('W2',10000,'reserve');
 assert.equal((await f.balance()).available,0);
});
test('les fonds réservés ne peuvent pas être retirés une seconde fois',async()=>{
 const f=fixture(10000);
 await f.post('W1',7000,'reserve');
 await assert.rejects(f.post('W2',4000,'reserve'),refused);
 assert.equal(f.entries.length,2);
});
test('un partenaire sans écriture a un solde nul',async()=>{
 const f=fixture(0);
 assert.deepEqual(plain(await f.balance()),{available:0,earned:0,reserved:0,paid:0});
 await assert.rejects(f.post('W1',1,'reserve'),refused);
});
test('le retrait organisateur garde son propre solde et son propre journal',async()=>{
 const f=fixture(10000);
 await f.post('O1',4000,'reserve',null);await f.post('O1',4000,'settle',null);
 assert.equal(f.organizer.balance,6000);
 await f.post('O2',6000,'reserve',null);
 await assert.rejects(f.post('O3',1,'reserve',null),{status:409});
 await f.post('O2',6000,'release',null);
 assert.equal(f.organizer.balance,6000);
 assert.deepEqual(plain(f.lines[1]),[['debit','reserved',4000],['credit','provider_clearing',4000]]);
 assert.equal((await f.balance()).available,10000);
});
