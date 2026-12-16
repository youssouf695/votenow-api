const {test}=require('node:test'),assert=require('node:assert/strict');
process.env.NODE_ENV='test';
const models=require('../src/models'),sequelize=require('../src/config/database');
const {beneficiaryParam,beneficiaryBody,beneficiaryQuery}=require('../src/middleware/beneficiaryReference');
const uuid='11111111-1111-4111-8111-111111111111',ulid='01ARZ3NDEKTSV4RRFFQ69G5FAV';
async function call(middleware,req){let status=200,passed=false;const res={status(n){status=n;return this},json(){return this}};await middleware(req,res,()=>{passed=true});return {status,passed,req};}
test('seule la référence publique est acceptée et traduite en clé interne',async()=>{
 const original=models.WithdrawalBeneficiary.findOne;
 models.WithdrawalBeneficiary.findOne=async q=>q.where.public_id===ulid?{id:uuid}:null;
 try{
  let r=await call(beneficiaryParam,{params:{id:ulid}});assert.ok(r.passed);assert.equal(r.req.params.id,uuid);
  r=await call(beneficiaryBody,{body:{beneficiary_id:ulid}});assert.ok(r.passed);assert.equal(r.req.body.beneficiary_id,uuid);
  r=await call(beneficiaryQuery,{query:{beneficiary_id:ulid}});assert.ok(r.passed);assert.equal(r.req.beneficiaryId,uuid);
  for(const id of [uuid,undefined,['x'],{a:1}]){r=await call(beneficiaryBody,{body:{beneficiary_id:id}});assert.equal(r.status,400);assert.equal(r.passed,false);}
  r=await call(beneficiaryParam,{params:{id:'01ARZ3NDEKTSV4RRFFQ69G5FAW'}});assert.equal(r.status,404);
 }finally{models.WithdrawalBeneficiary.findOne=original;await sequelize.close();}
});
test('un retrait sérialisé ne contient pas la clé interne du bénéficiaire',()=>{
 const row=models.Withdrawal.build({beneficiary_id:uuid,amount_fcfa:500});
 assert.equal(row.beneficiary_id,uuid);assert.equal('beneficiary_id' in JSON.parse(JSON.stringify(row)),false);
});
