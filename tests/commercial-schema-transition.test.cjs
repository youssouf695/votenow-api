const test = require('node:test');
const assert = require('node:assert/strict');
const {commercialPolicy,quoteBreakdown}=require('../src/services/votePricing');
const {paymentFields,state}=require('../src/services/commercialSupplementSchema');

test('legacy schema keeps Mobile Money working with a zero commercial supplement',()=>{
  const policy=commercialPolicy({commercial_supplement_schema_ready:false,commercial_supplement_rate:0},'mobile_money');
  const quote=quoteBreakdown(100,{gross:100,count:1},'mobile_money',{rate_bps:500},policy);
  assert.equal(quote.commercial_supplement_fcfa,0);
  assert.equal(quote.requested_amount_fcfa,105);
});

test('legacy Card schema keeps the vote fee-free and omits unavailable columns',()=>{
  const policy=commercialPolicy({commercial_supplement_schema_ready:false,commercial_supplement_rate:0,commercial_supplement_card_enabled:true},'votenow_card');
  const quote=quoteBreakdown(100,{gross:100,count:1},'votenow_card',null,policy);
  assert.equal(quote.total_debit_fcfa,100);
  const fields=paymentFields({rawAttributes:{id:{},commercial_supplement_amount:{},commercial_supplement_rate_applied:{},commercial_pricing_snapshot:{},status:{}}},false);
  assert.deepEqual(fields,['id','status']);
});

test('migrated schema applies configured supplements and includes immutable snapshot columns',()=>{
  const event={commercial_supplement_schema_ready:true,commercial_supplement_rate:7,commercial_supplement_card_enabled:true};
  const mobile=quoteBreakdown(100,{gross:100,count:1},'mobile_money',{rate_bps:500},commercialPolicy(event,'mobile_money'));
  const card=quoteBreakdown(100,{gross:100,count:1},'votenow_card',null,commercialPolicy(event,'votenow_card'));
  assert.equal(mobile.requested_amount_fcfa,112);
  assert.equal(card.total_debit_fcfa,107);
  assert.equal(paymentFields({rawAttributes:{id:{},commercial_supplement_amount:{},commercial_supplement_rate_applied:{},commercial_pricing_snapshot:{},status:{}}},true).length,5);
});

test('partially migrated or permission-incomplete schema fails closed',()=>{
  assert.equal(state(0,false),'legacy');
  assert.equal(state(3,false),'incomplete');
  assert.equal(state(5,false),'incomplete');
  assert.equal(state(5,true),'ready');
});
