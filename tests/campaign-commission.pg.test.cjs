// PARTNER_TEST_PGHOST=<loopback> PARTNER_TEST_PGDATABASE=<base *_test> node --test tests/campaign-commission.pg.test.cjs
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {skip,db,rows,one,seed,put,script,book,local,ledger,user,campaign,vote,stamp}=require('./support/localDatabase.cjs');
let commission,funds,debts,control,refunds,admin;
const balance=async id=>Number((await one('SELECT balance_fcfa AS n FROM users WHERE id=$1',[id])).n);
const rate=async id=>Number((await one('SELECT commission_rate AS n FROM events WHERE id=$1',[id])).n);
const balanced=async()=>assert.equal(Number((await one('SELECT coalesce(sum(l.amount),0) AS n FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) l(account text,amount numeric)')).n),0);
const change=(id,commission_rate,scope,expected_fcfa)=>commission.change(admin,id,{commission_rate,scope,expected_fcfa});
const pending=async id=>(await commission.detail(id)).pending;
const answer=(owner,id,row,accept)=>commission.answer(owner,id,{id:row.id,accept,expected_fcfa:row.expected});
async function paid(event,amount,extra={}){
 const payment=await vote(event,amount,extra),id=randomUUID();
 await put('kpay_operations',{id,kind:'DEPOSIT',domain_id:payment.id,request_key:randomUUID(),fingerprint:'x',external_id:`d-${id}`,environment:'production',status:'COMPLETED',expected_amount:amount,
  request_payload:{phoneNumber:'237690000001'},pricing_snapshot:{provider_selection:{rail:'mtn_momo'}},...stamp()});
 return payment;
}
const withdrawn=async(owner,event,amount)=>{
 await book('withdrawal_settle',randomUUID(),{[`organizer_campaign_available:${event.id}`]:amount,provider_outflow:-amount});
 await seed('UPDATE users SET balance_fcfa=balance_fcfa-$2 WHERE id=$1',[owner.id,amount]);
};
before(async()=>{
 if(skip)return;
 await local();
 for(const name of ['campaign-control','campaign-refund','campaign-refund','withdrawal-campaign-ledger','campaign-refund-reference','campaign-commission-changes','campaign-commission-changes'])await script(`${name}.sql`);
 require('../src/services/email').sendTransactionalEmail=async()=>{};
 commission=require('../src/services/commissionChange');funds=require('../src/services/campaignFunds');debts=require('../src/services/organizerDebts');control=require('../src/services/campaignControl');refunds=require('../src/services/campaignRefund');
});
beforeEach(async()=>{
 if(skip)return;
 await seed('TRUNCATE campaign_commission_changes,organizer_debt_payments,organizer_debts,campaign_refund_items,campaign_refund_transfers,campaign_refunds,campaign_controls,financial_book,kpay_operations,payments,votes,withdrawals CASCADE');
 admin=await user('admin');
});
after(async()=>{if(db)await db.close();});

test('avant le premier vote : le taux s’applique directement, sans mouvement d’argent',{skip},async()=>{
 const owner=await user(),c=await campaign(owner);
 await change(c.id,20,'next');
 assert.equal(await rate(c.id),20);
 const [done]=(await commission.detail(c.id)).changes;
 assert.equal(done.status,'applied');assert.equal(done.by_organizer,false);assert.match(done.document,/15 % jusqu’ici, 20 % désormais/);
 await assert.rejects(change(c.id,20,'next'),{status:409});
 for(const wrong of [51,-1,'8,5',8.555,null])await assert.rejects(change(c.id,wrong,'next'),{status:400});
 await assert.rejects(change(c.id,8,'tout'),{status:400});
});

test('baisse sur les votes déjà reçus : 7 000 de VoteNow à l’organisateur, sans toucher aux votes',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),p=await paid(c,100000);
 await assert.rejects(change(c.id,8,'all',-6000),{code:'COMMISSION_AMOUNT_CHANGED'});
 await change(c.id,8,'all',-7000);
 assert.equal(await balance(owner.id),92000);assert.equal(await ledger('commercial_commission'),-8000);
 assert.equal(await ledger(`organizer_campaign_available:${c.id}`),-92000);
 assert.equal((await one('SELECT commission_amount AS n FROM payments WHERE id=$1',[p.id])).n,15000);
 const money=await funds.campaignMoney(c.id);
 assert.deepEqual([money.commission,money.net,money.remaining,money.withdrawn],[8000,92000,92000,0]);
 await change(c.id,8.5,'all',500).then(async()=>assert.equal((await pending(c.id)).new_rate,8.5));
 await balanced();
});

test('hausse : rien ne bouge avant l’accord de l’organisateur, et lui seul peut accepter',{skip},async()=>{
 const owner=await user(),other=await user(),c=await campaign(owner);await paid(c,100000);
 await change(c.id,20,'all',5000);
 assert.equal(await rate(c.id),15);assert.equal(await balance(owner.id),85000);
 const row=await pending(c.id);assert.equal(row.expected,5000);
 await assert.rejects(answer(other,c.id,row,true),{status:404});
 await assert.rejects(commission.detail(c.id,other.id),{status:404});
 await assert.rejects(rows("UPDATE campaign_commission_changes SET status='applied',decided_by=$2,decided_at=now(),document='x',digest=repeat('a',64) WHERE id=$1",[row.id,admin.id]),/requires the organizer/);
 await paid(c,10000);
 await assert.rejects(answer(owner,c.id,row,true),{code:'COMMISSION_AMOUNT_CHANGED'});
 const twice=await pending(c.id);assert.equal(twice.expected,5500);
 const both=await Promise.allSettled([answer(owner,c.id,twice,true),answer(owner,c.id,twice,true)]);
 assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(await rate(c.id),20);assert.equal(await balance(owner.id),88000);assert.equal(await ledger('commercial_commission'),-22000);
 const own=await commission.detail(c.id,owner.id);
 assert.equal(own.changes[0].adjustment,5500);assert.equal(own.partners,undefined);
 await assert.rejects(rows('DELETE FROM campaign_commission_changes'),/retained/);
 await assert.rejects(rows('UPDATE campaign_commission_changes SET new_rate=1'),/immutable/);
 await balanced();
});

test('refus, annulation, remplacement : le taux du contrat continue',{skip},async()=>{
 const owner=await user(),c=await campaign(owner);await paid(c,1000);
 await change(c.id,20,'next');await answer(owner,c.id,await pending(c.id),false);
 assert.equal(await rate(c.id),15);assert.equal((await commission.detail(c.id)).changes[0].status,'refused');
 await change(c.id,20,'next');const old=await pending(c.id);await commission.cancel(admin,c.id);
 await assert.rejects(answer(owner,c.id,old,true),{status:409});await assert.rejects(commission.cancel(admin,c.id),{status:409});
 await change(c.id,20,'next');await change(c.id,10,'next');
 assert.equal(await pending(c.id),null);assert.equal(await rate(c.id),10);assert.equal(await balance(owner.id),850);
});

test('argent déjà retiré : le reste est repris sur les prochains votes de cette campagne seulement',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),other=await campaign(owner);
 await paid(c,100000);await paid(other,10000);await withdrawn(owner,c,83000);
 await change(c.id,20,'all',5000);await answer(owner,c.id,await pending(c.id),true);
 assert.equal(await ledger('commercial_commission'),-15000-1500-5000);
 assert.equal((await commission.detail(c.id)).due,3000);assert.equal(await balance(owner.id),8500);
 const money=await funds.campaignMoney(c.id);assert.deepEqual([money.remaining,money.withdrawn],[0,83000]);
 await debts.collectAll();assert.equal(await balance(owner.id),8500);
 assert.equal(await funds.available(owner.id,other.id),8500,'les autres campagnes restent libres');
 await paid(c,5000,{rate:20});await debts.collectAll();
 assert.equal((await commission.detail(c.id)).due,0);assert.equal(await balance(owner.id),8500+1000);assert.equal(await ledger(`organizer_debt:${owner.id}`),0);
 const [line]=(await require('../src/services/balanceAudit').audit()).organizers.filter(x=>x.user_id===owner.id);
 assert.equal(line.difference_fcfa,String(9500-8500-(85000+4000-5000)),'seul le retrait simulé sans demande manque');
 await balanced();
});

test('remboursement après une correction : chacun rend exactement ce qu’il a gagné',{skip},async()=>{
 for(const [next,delta] of [[8,-7000],[20,5000]]){
  const owner=await user(),c=await campaign(owner);await paid(c,100000);
  const kept=await ledger('commercial_commission');
  await change(c.id,next,'all',delta);if(delta>0)await answer(owner,c.id,await pending(c.id),true);
  const state=await control.act(admin,c.id,{action:'disable',reason_code:'request',message:'Merci de votre demande.'});
  assert.equal(state.refund_quote.missing,0);assert.equal(state.refund_quote.available,100000-next*1000);
  await control.act(admin,c.id,{action:'refund'});
  assert.equal(await balance(owner.id),0);assert.equal(await ledger('commercial_commission'),kept+15000);
  assert.equal(await ledger(`voter_refund_payable:${c.id}`),-100000);
  await assert.rejects(change(c.id,10,'next'),{status:409});
  await balanced();
 }
});

test('une hausse héritée ou par l’ancienne voie ne touche pas une campagne qui a déjà des votes payés',{skip},async()=>{
 const legacy=require('../src/services/campaignCommission'),owner=await user(),voted=await campaign(owner),fresh=await campaign(owner);await paid(voted,1000);
 await seed('INSERT INTO commercial_commission_settings(singleton,default_rate) VALUES(true,15) ON CONFLICT DO NOTHING');
 const reason='Nouveau taux convenu';
 await legacy.setOrganizer(admin,owner.id,{commission_rate:20,reason});
 assert.deepEqual([await rate(voted.id),await rate(fresh.id)],[15,20]);
 await assert.rejects(legacy.change(voted.id,admin,{commission_rate:20,reason,request_id:randomUUID()}),{status:409});
 await legacy.setOrganizer(admin,owner.id,{commission_rate:10,reason});
 assert.deepEqual([await rate(voted.id),await rate(fresh.id)],[10,10]);
});

test('remboursement avec une commission pas encore reçue : la somme due rejoint ce que l’organisateur doit',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),other=await campaign(owner);await paid(c,100000);await withdrawn(owner,c,83000);
 await change(c.id,20,'all',5000);await answer(owner,c.id,await pending(c.id),true);
 const quote=(await control.act(admin,c.id,{action:'disable',reason_code:'request',message:'Merci de votre demande.'})).refund_quote;
 assert.deepEqual([quote.total,quote.available,quote.votenow,quote.missing],[100000,0,17000,83000]);
 await control.act(admin,c.id,{action:'refund'});
 assert.equal(await debts.outstanding(owner.id),83000);assert.equal((await commission.detail(c.id)).due,0);
 assert.equal(await ledger(`organizer_debt:${owner.id}`),83000);assert.equal(await ledger('commercial_commission'),0);
 await paid(other,100000);await debts.collectAll();
 assert.equal(await debts.outstanding(owner.id),0);assert.equal(await ledger(`organizer_debt:${owner.id}`),0);assert.equal(await balance(owner.id),2000);
 const money=await funds.campaignMoney(c.id);assert.equal(money.commission,15000,'la correction sort des sommes affichées');
 await balanced();
});
