// PARTNER_TEST_PGHOST=<loopback> PARTNER_TEST_PGDATABASE=<base *_test> node --test tests/campaign-refund.pg.test.cjs
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {skip,db,rows,one,seed,put,script,book,local,ledger,user,campaign,vote,stamp}=require('./support/localDatabase.cjs');
let control,refunds,funds,debts,kpay,admin,account,sent,cash,answer;
const FEE=10,MINIMUM=1000,choice={reason_code:'request',message:'Merci de votre demande.'};
const act=(id,action,extra={})=>control.act(admin,id,{action,...extra});
const disable=id=>act(id,'disable',choice);
const balance=async id=>Number((await one('SELECT balance_fcfa AS n FROM users WHERE id=$1',[id])).n);
const status=async id=>(await one('SELECT status::text AS s FROM payments WHERE id=$1',[id])).s;
const balanced=async()=>assert.equal(Number((await one('SELECT coalesce(sum(l.amount),0) AS n FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) l(account text,amount numeric)')).n),0);
// Paiement Mobile Money confirmé : 5 % de frais payés par le votant en plus du vote.
async function paid(event,amount,{phone='237690000001',...extra}={}){
 const payment=await vote(event,amount,extra),fee=Math.round(amount*5/100),id=randomUUID();
 await put('kpay_operations',{id,kind:'DEPOSIT',domain_id:payment.id,request_key:randomUUID(),fingerprint:'x',external_id:`d-${id}`,environment:'production',status:'COMPLETED',expected_amount:amount+fee,
  request_payload:{phoneNumber:phone},pricing_snapshot:{provider_selection:{rail:'mtn_momo'}},...stamp()});
 await seed("UPDATE financial_book SET lines=(SELECT jsonb_agg(CASE WHEN l->>'account'='collection_receivable' THEN jsonb_set(l,'{amount}',to_jsonb($2::int)) ELSE l END) FROM jsonb_array_elements(lines) l)||jsonb_build_array(jsonb_build_object('account','payment_fee','amount',-$3::int)) WHERE kind='mobile_vote' AND source_id=$1",[payment.id,amount+fee,fee]);
 return payment;
}
const withdrawn=async(owner,event,amount)=>{ // déjà versé à l'organisateur
 await book('withdrawal_settle',randomUUID(),{[`organizer_campaign_available:${event.id}`]:amount,provider_outflow:-amount});
 await seed('UPDATE users SET balance_fcfa=balance_fcfa-$2 WHERE id=$1',[owner.id,amount]);
};
const now=()=>seed('UPDATE campaign_refund_transfers SET attempted_at=NULL');
const op=async transfer=>one("SELECT o.* FROM kpay_operations o JOIN campaign_refund_transfers t ON t.id=o.domain_id WHERE o.kind='VOTE_REFUND' AND t.public_id=$1",[transfer]);
const confirm=async(operation,result='COMPLETED')=>kpay.applyEvent({event:`payout.${result.toLowerCase()}`,status:result,externalId:operation.external_id,paymentId:operation.provider_id,amount:operation.expected_amount,
 currency:'XAF',feeAmount:FEE,netAmount:operation.target_net},false,true,'campay');
const list=async(id,filter)=>(await refunds.transfers(id,{filter})).transfers;

before(async()=>{
 if(skip)return;
 process.env.PAYMENT_PROVIDER_MANAGER_ENABLED='true';
 await local();await script('campaign-control.sql');await script('campaign-refund.sql');await script('campaign-refund.sql');await script('withdrawal-campaign-ledger.sql');await script('campaign-refund-reference.sql');await script('campaign-commission-changes.sql');
 require('../src/services/email').sendTransactionalEmail=async()=>{};
 require('../src/services/paymentProviders/runtime').environment=()=>'production';
 const sponsored=require('../src/services/sponsoredPayout'),manager=require('../src/services/paymentProviders/manager');
 account=randomUUID();
 sponsored.limits=async()=>({minimum:MINIMUM,maximum:400000});
 sponsored.quote=async(amount,rail)=>({policy:sponsored.POLICY,amount,net:amount,fee:0,gross:amount+FEE,provider_fee:FEE,network:'TEST',environment:'production',net_contract:'gross_less_fee_v1',
  provider_selection:{provider_code:'campay',account_id:account,account_key:'test',rail,direction:'payout',amount},tariff_terms:{}});
 manager.accountBalance=async()=>({total:cash});manager.assertDispatch=async()=>{};
 manager.operationAdapter=()=>({initiate:async(direction,payload)=>{sent.push({direction,...payload});if(answer)throw answer;return {id:randomUUID(),externalId:payload.externalId,amount:payload.amount,currency:'XAF',status:'PENDING'};}});
 kpay=require('../src/services/kpayOperations');control=require('../src/services/campaignControl');refunds=require('../src/services/campaignRefund');funds=require('../src/services/campaignFunds');debts=require('../src/services/organizerDebts');
});
beforeEach(async()=>{
 if(skip)return;
 sent=[];cash=1000000;answer=null;
 await seed('TRUNCATE organizer_debt_payments,organizer_debts,campaign_refund_items,campaign_refund_transfers,campaign_refunds,campaign_controls,campaign_commission_changes,financial_book,kpay_operations,payments,votes,withdrawals,wallet_entries,wallet_accounts,provider_accounts,payment_providers CASCADE');
 await put('payment_providers',{id:randomUUID(),code:'campay',enabled:true});
 await put('provider_accounts',{id:account,provider_code:'campay',account_key:'test',environment:'production',enabled:true});
 admin=await user('admin');
});
after(async()=>{if(db)await db.close();});

test('argent complet : chaque numéro reçoit tout ce qu’il a payé, frais compris',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),a=await paid(c,10000),b=await paid(c,2000),d=await paid(c,3000,{phone:'237690000002'});
 await assert.rejects(act(c.id,'refund'),{status:409});
 const before=await disable(c.id);
 assert.deepEqual(before.refund_quote,{payments:3,total:15750,available:12750,votenow:3000,missing:0,untraced:0});
 const started=await act(c.id,'refund');
 assert.equal(started.control.funds,'refunding');assert.equal(started.refund.total,15750);assert.equal(started.refund.missing,0);
 assert.equal(await balance(owner.id),0);assert.equal(await ledger('commercial_commission'),0);assert.equal(await ledger('payment_fee'),0);
 assert.equal(await ledger(`voter_refund_payable:${c.id}`),-15750);
 assert.equal((await require('../src/services/votenowEarnings').owed()).refunds,15750);
 await assert.rejects(act(c.id,'refund'),{status:409});
 await assert.rejects(act(c.id,'enable'),{status:409});await assert.rejects(act(c.id,'release'),{status:409});
 await refunds.sweep();
 assert.deepEqual(sent.map(x=>[x.phoneNumber,x.amount]).sort(),[['237690000001',12600+FEE],['237690000002',3150+FEE]]);
 assert.equal(await status(a.id),'success');
 await refunds.sweep();await now();await refunds.sweep();assert.equal(sent.length,2,'aucun double envoi');
 for(const t of await list(c.id,'waiting')){const operation=await op(t.id);await confirm(operation);await confirm(operation);}
 for(const p of [a,b,d])assert.equal(await status(p.id),'refunded');
 assert.equal(await ledger(`voter_refund_payable:${c.id}`),0);assert.equal(await ledger('payout_cost'),2*FEE);
 await refunds.sweep();
 const view=(await control.detail(c.id)).refund;
 assert.equal(view.status,'done');assert.equal(view.returned,15750);assert.equal(view.fees_due,2*FEE);
 assert.equal((await rows('SELECT 1 FROM votes WHERE event_id=$1',[c.id])).length,3,'les votes restent');
 await balanced();
});

test('argent manquant : rien ne part avant que les autres campagnes aient comblé la dette',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),other=await campaign(owner);
 await paid(c,10000);await withdrawn(owner,c,6000);await vote(other,2000);
 assert.equal((await disable(c.id)).refund_quote.missing,6000);
 const started=await act(c.id,'refund');
 assert.equal(started.refund.missing,6000);
 await refunds.sweep();
 assert.equal(sent.length,0);assert.equal((await control.detail(c.id)).refund.missing,4300);assert.equal(await balance(owner.id),0);
 await vote(other,3000);
 await assert.rejects(funds.available(owner.id,other.id),{code:'ORGANIZER_DEBT'});
 await assert.rejects(rows(`INSERT INTO withdrawals(id,organizer_id,event_id,processing_mode,amount_fcfa,method,destination_phone,destination_name,status,requested_at,created_at,updated_at)
  VALUES($1,$2,$3,'manual',1000,'mtn_momo','237690000001','Test','pending',now(),now(),now())`,[randomUUID(),owner.id,other.id]),/debt outstanding/);
 await refunds.sweep();assert.equal(sent.length,0);
 await vote(other,3000);await refunds.sweep();
 assert.equal(sent.length,1);assert.equal(sent[0].amount,10500+FEE);
 assert.equal(await ledger(`organizer_debt:${owner.id}`),0);
 assert.equal(await balance(owner.id),2550+2550-4300);
 await confirm(await op((await list(c.id,'waiting'))[0].id));
 await refunds.sweep();
 assert.equal(await balance(owner.id),800-FEE,'les frais d’envoi sont repris ensuite');assert.equal(await ledger('refund_fee_recovery'),-FEE);
 assert.equal(await funds.available(owner.id,other.id),790);
 assert.equal(await debts.outstanding(owner.id),0);await balanced();
});

test('VoteNow Card recréditée, petits montants à rendre à la main, paiement sans preuve écarté',{skip},async()=>{
 const owner=await user(),voter=await user('voter'),c=await campaign(owner),wallet=randomUUID();
 await put('wallet_accounts',{id:wallet,user_id:voter.id,balance_fcfa:0,...stamp()});
 const card=await vote(c,1000,{method:'votenow_card',wallet_user_id:voter.id});
 await seed("UPDATE financial_book SET kind='card_vote',lines=replace(lines::text,'collection_receivable','card:'||$2::text)::jsonb WHERE kind='mobile_vote' AND source_id=$1",[card.id,wallet]);
 const small=await paid(c,200);const demo=await vote(c,500);
 const quote=(await disable(c.id)).refund_quote;
 assert.equal(quote.payments,2);assert.equal(quote.total,1210);assert.equal(quote.untraced,1);
 await act(c.id,'refund');await refunds.sweep();
 assert.equal(Number((await one('SELECT balance_fcfa AS n FROM wallet_accounts WHERE id=$1',[wallet])).n),1000);
 assert.equal(await status(card.id),'refunded');assert.equal(await status(demo.id),'success');assert.equal(sent.length,0);
 const [manual]=await list(c.id,'todo');
 assert.equal(manual.status,'manual');assert.equal(manual.amount,210);assert.equal(manual.phone,'237690000001');
 await assert.rejects(act(c.id,'refund_mark',{transfer:manual.id,reference:'x'}),{status:400});
 await assert.rejects(act(c.id,'refund_retry',{transfer:manual.id}),{status:409});
 await act(c.id,'refund_mark',{transfer:manual.id,reference:'MP2612.1234'});
 await assert.rejects(act(c.id,'refund_mark',{transfer:manual.id,reference:'MP2612.1234'}),{status:409});
 assert.equal(await status(small.id),'refunded');await refunds.sweep();
 assert.equal((await control.detail(c.id)).refund.status,'done');await balanced();
});

test('refus du prestataire : renvoi possible, une seule fois à la fois',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),p=await paid(c,5000);
 await disable(c.id);await act(c.id,'refund');await refunds.sweep();
 const [first]=await list(c.id,'waiting');
 await confirm(await op(first.id),'FAILED');
 assert.equal(await status(p.id),'success');
 const [refused]=await list(c.id,'todo');assert.equal(refused.status,'failed');
 const again=await Promise.allSettled([act(c.id,'refund_retry',{transfer:refused.id}),act(c.id,'refund_retry',{transfer:refused.id})]);
 assert.equal(again.filter(x=>x.status==='fulfilled').length,1);
 await refunds.sweep();assert.equal(sent.length,2);
 await confirm(await op((await list(c.id,'waiting'))[0].id));
 assert.equal(await status(p.id),'refunded');assert.equal(await ledger(`voter_refund_payable:${c.id}`),0);await balanced();
});

test('envoi incertain : jamais renvoyé, marqué à la main, et une confirmation tardive ne compte pas deux fois',{skip},async()=>{
 const owner=await user(),c=await campaign(owner);await paid(c,5000);
 await disable(c.id);await act(c.id,'refund');answer=Object.assign(new Error('timeout'),{});
 await refunds.sweep();await now();await refunds.sweep();
 assert.equal(sent.length,1);
 const [t]=await list(c.id,'todo');assert.equal(t.status,'uncertain');
 await assert.rejects(act(c.id,'refund_retry',{transfer:t.id}),{status:409});
 await act(c.id,'refund_mark',{transfer:t.id,reference:'MP2612.9999'});
 const operation=await op(t.id);
 const late=await kpay.applyEvent({event:'payout.completed',status:'COMPLETED',externalId:operation.external_id,paymentId:'p1',amount:operation.expected_amount,currency:'XAF',feeAmount:FEE,netAmount:operation.target_net},false,true,'campay');
 assert.equal(late.error_code,'LOCAL_FINAL_STATE');assert.equal(await ledger(`voter_refund_payable:${c.id}`),0);
});

test('envoi connu du prestataire mais sans résultat confirmé : pas de marquage à la main',{skip},async()=>{
 const owner=await user(),c=await campaign(owner);await paid(c,5000);
 await disable(c.id);await act(c.id,'refund');await refunds.sweep();
 const [t]=await list(c.id,'waiting');
 await seed("UPDATE kpay_operations SET status='UNKNOWN' WHERE id=$1",[(await op(t.id)).id]);
 await assert.rejects(act(c.id,'refund_mark',{transfer:t.id,reference:'MP2612.8888'}),/pas encore confirmé/);
 await confirm(await op(t.id),'FAILED');
 await act(c.id,'refund_mark',{transfer:t.id,reference:'MP2612.8888'});
});

test('trésorerie insuffisante : l’envoi attend puis repart ; un paiement tardif rejoint le remboursement',{skip},async()=>{
 const owner=await user(),c=await campaign(owner);await paid(c,5000);
 await disable(c.id);await act(c.id,'refund');cash=100;
 await refunds.sweep();assert.equal(sent.length,0);
 assert.equal((await list(c.id,'waiting'))[0].error_code,'PAYOUT_TREASURY_INSUFFICIENT');
 cash=100000;await refunds.sweep();assert.equal(sent.length,0,'nouvel essai espacé');
 await now();await refunds.sweep();assert.equal(sent.length,1);
 await confirm(await op((await list(c.id,'waiting'))[0].id));await refunds.sweep();
 assert.equal((await control.detail(c.id)).refund.status,'done');
 const late=await paid(c,3000);assert.equal(await balance(owner.id),2550);
 await refunds.sweep();
 assert.equal(await balance(owner.id),0);assert.equal(sent.length,2);assert.equal(await status(late.id),'success');
 assert.equal((await control.detail(c.id)).refund.status,'sending');await balanced();
});

test('gains antérieurs à l’isolation : seule la part de la campagne est reprise',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),other=await campaign(owner);
 await paid(c,10000,{isolated:false});await vote(other,1000,{isolated:false});
 assert.equal((await disable(c.id)).refund_quote.missing,0);
 await act(c.id,'refund');
 assert.equal(await balance(owner.id),850);assert.equal(await funds.available(owner.id,null),850,'le reste du solde commun est libre');
 await balanced();
});

test('retrait demandé mais pas envoyé : annulé, son argent revient aux votants',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),other=await campaign(owner);
 await paid(c,10000);await vote(other,2000);
 const {Withdrawal}=require('../src/models'),{postWithdrawal}=require('../src/services/withdrawalJournal');
 const ask=(event,amount)=>db.transaction(async transaction=>{
  const row=await Withdrawal.create({organizer_id:owner.id,event_id:event,processing_mode:'manual',amount_fcfa:amount,method:'mtn_momo',destination_phone:'237690000001',destination_name:'Test',status:'pending'},{transaction});
  await postWithdrawal(row,'reserve','request',transaction);return row.id;
 });
 const online=await campaign(owner);await paid(online,1000);const kept=await ask(online.id,500);
 await assert.rejects(act(online.id,'refund'),{status:409});
 assert.equal((await one('SELECT status::text AS s FROM withdrawals WHERE id=$1',[kept])).s,'pending','une campagne en ligne ne perd aucune demande');
 const mine=await ask(c.id,5000),another=await ask(other.id,1000);
 assert.equal((await disable(c.id)).refund_quote.missing,5000);
 const view=await act(c.id,'refund');
 const state=async id=>(await one('SELECT status::text AS s FROM withdrawals WHERE id=$1',[id])).s;
 assert.equal(await state(mine),'rejected');assert.equal(await state(another),'pending','la dette est nulle : l’autre campagne n’est pas touchée');
 assert.equal(view.refund.missing,0);assert.equal(await balance(owner.id),700+350);await balanced();
});

test('retrait approuvé mais pas encore parti : annulé aussi, et aucun envoi tant qu’une dette existe',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),other=await campaign(owner);
 await paid(c,10000);await withdrawn(owner,c,3000);await vote(other,2000);
 const {Withdrawal}=require('../src/models'),{postWithdrawal}=require('../src/services/withdrawalJournal');
 const approved=async amount=>{
  const id=await db.transaction(async transaction=>{
   const row=await Withdrawal.create({organizer_id:owner.id,event_id:other.id,processing_mode:'manual',amount_fcfa:amount,method:'mtn_momo',destination_phone:'237690000001',destination_name:'Test',status:'pending'},{transaction});
   await postWithdrawal(row,'reserve','request',transaction);return row.id;});
  await rows("UPDATE withdrawals SET status='processing' WHERE id=$1",[id]);
  const operation=randomUUID();
  await put('kpay_operations',{id:operation,kind:'PAYOUT',domain_id:id,request_key:randomUUID(),fingerprint:'x',external_id:`w-${id}`,environment:'production',status:'CREATED',expected_amount:amount,target_net:amount,request_payload:{},pricing_snapshot:{provider_selection:{provider_code:'campay'}},...stamp()});
  return {id,operation};
 };
 const unsent=await approved(1000);
 await disable(c.id);await act(c.id,'refund');
 assert.equal((await one('SELECT status::text AS s FROM withdrawals WHERE id=$1',[unsent.id])).s,'rejected');
 await debts.collect(owner.id);assert.equal(await debts.outstanding(owner.id),1300);
 await seed('UPDATE users SET balance_fcfa=balance_fcfa+500 WHERE id=$1',[owner.id]);
 const late=await put('withdrawals',{id:randomUUID(),organizer_id:owner.id,processing_mode:'manual',amount_fcfa:500,method:'mtn_momo',destination_phone:'237690000001',destination_name:'Test',status:'processing',platform:false,requested_at:new Date(),...stamp()});
 const operation=randomUUID();
 await put('kpay_operations',{id:operation,kind:'PAYOUT',domain_id:late.id,request_key:randomUUID(),fingerprint:'x',external_id:'w-late',environment:'production',status:'CREATED',expected_amount:500,target_net:500,request_payload:{},pricing_snapshot:{provider_selection:{provider_code:'campay'}},...stamp()});
 await assert.rejects(kpay.dispatch(operation),{code:'ORGANIZER_DEBT'});assert.equal(sent.length,0);
});

test('supplément commercial : rendu au votant et retiré des recettes, Card comprise',{skip},async()=>{
 const owner=await user(),voter=await user('voter'),c=await campaign(owner),wallet=randomUUID();
 await put('wallet_accounts',{id:wallet,user_id:voter.id,balance_fcfa:0,...stamp()});
 const card=await vote(c,1000,{method:'votenow_card',wallet_user_id:voter.id});
 await put('wallet_entries',{id:randomUUID(),wallet_id:wallet,amount_delta:-1100,balance_after:0,source_kind:'vote',source_id:card.id,...stamp()});
 await seed("UPDATE financial_book SET kind='card_vote',lines=$2::jsonb WHERE kind='mobile_vote' AND source_id=$1",[card.id,JSON.stringify([[`card:${wallet}`,1100],[`organizer_available:${owner.id}`,-850],['commercial_commission',-150],['commercial_supplement',-100]].map(([account,amount])=>({account,amount})))]);
 assert.equal((await disable(c.id)).refund_quote.total,1100);
 await act(c.id,'refund');
 assert.equal(await ledger('commercial_supplement'),0);assert.equal(await ledger('pre_coverage_collection'),0);
 await refunds.sweep();
 assert.equal(Number((await one('SELECT balance_fcfa AS n FROM wallet_accounts WHERE id=$1',[wallet])).n),1100);
 assert.equal(await status(card.id),'refunded');await balanced();
});
