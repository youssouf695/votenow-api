const {test,after}=require('node:test'),assert=require('node:assert/strict');
process.env.NODE_ENV='test';
const {previousPeriod,filters}=require('../src/services/adminBusiness'),{result}=require('../src/services/votenowEarnings');
after(()=>require('../src/config/database').close());
test('la période précédente a la même durée et finit la veille',()=>{
 assert.deepEqual(previousPeriod('2026-12-01','2026-12-30'),{from:'2026-11-01',to:'2026-11-30'});
 assert.deepEqual(previousPeriod('2026-12-26','2026-12-26'),{from:'2026-12-25',to:'2026-12-25'});
});
test('les filtres inconnus et les périodes inversées sont refusés',()=>{
 const period={from:'2026-12-01',to:'2026-12-26'};
 assert.equal(filters({...period,method:'votenow_card'}).method,'votenow_card');
 for(const bad of [{from:'2026-12-26',to:'2026-12-01'},{...period,to:'2026-13-01'},{...period,method:'cash'},{...period,mode:"x' OR 1=1"},{from:'2020-01-01',to:'2026-12-26'}])
  assert.throws(()=>filters(bad),{status:400});
});
test('la part nette retire les frais des prestataires et la part des partenaires',()=>{
 const share=result({commission:2454,supplement:0,payment_fees:360,collection_cost:185,payout_cost:0},100);
 assert.equal(share.gross,2814);assert.equal(share.net,2529);
});
