const {test}=require('node:test'),assert=require('node:assert/strict');
process.env.NODE_ENV='test';
const models=require('../src/models'),sequelize=require('../src/config/database');
const {publicEvent,resultsHidden,ranking}=require('../src/services/publicResults');
const published=require('../src/middleware/publishedCampaign');
const event=extra=>({id:'e',title:'T',status:'active',show_results:true,site_config:{},total_votes:9,total_collected:900,updated_at:'x',
 candidates:[{id:'b',name:'B',number:2,vote_count:8,updated_at:'x'},{id:'a',name:'A',number:1,vote_count:1,updated_at:'x'}],...extra});
test('résultats masqués : aucun vote, total, montant, date ni ordre révélateur, même après clôture',()=>{
 for(const extra of [{show_results:false},{site_config:{show_counts:false}},{show_results:false,status:'closed'}]){
  const view=publicEvent(event(extra));
  assert.deepEqual(view.candidates,[{id:'a',name:'A',number:1},{id:'b',name:'B',number:2}]);
  for(const key of ['total_votes','total_collected','updated_at'])assert.equal(key in view,false);
 }
});
test('résultats visibles : la réponse publique reste inchangée',()=>{const data=event();assert.deepEqual(publicEvent(data),data);assert.equal(resultsHidden({show_results:true,site_config:null}),false)});
test('les routes de votes sont refusées quand les résultats sont masqués',async()=>{
 const original=models.Event.findOne,id='11111111-1111-4111-8111-111111111111';
 try{for(const hidden of [true,false]){
  models.Event.findOne=async()=>({show_results:!hidden,site_config:{}});
  const req={params:{eventId:id}};let status=200,passed=false;const res={status(n){status=n;return this},json(){return this}};
  await published(req,res,()=>published.visibleResults(req,res,()=>{passed=true}));
  assert.equal(passed,!hidden);assert.equal(status,hidden?403:200);
 }}finally{models.Event.findOne=original}
});
test('résultats détaillés : propriétaire et administrateur seulement',async()=>{
 const original=models.Event.findOne;models.Event.findOne=async q=>q.where.organizer_id==='proprietaire'?{id:'e'}:null;
 try{for(const [user,allowed] of [[{id:'proprietaire',role:'organizer'},true],[{id:'autre',role:'organizer'},false],[{id:'x',role:'admin'},true]]){
  let status=200,passed=false;await published.owned({user,params:{eventId:'e'}},{status(n){status=n;return this},json(){}},()=>{passed=true});
  assert.equal(passed,allowed);assert.equal(status,allowed?200:403);
 }}finally{models.Event.findOne=original}
});
test('consultation par numéro : authentification, rôle puis propriété exigés',()=>{
 const layer=require('../src/routes/voteRoutes').stack.find(l=>l.route?.path==='/check/:eventId/:phone');
 const names=layer.route.stack.map(l=>l.handle),{auth}=require('../src/middleware/auth');
 assert.ok(names.indexOf(auth)>=0&&names.indexOf(auth)<names.indexOf(published.owned));
 assert.equal(names.indexOf(published.owned),names.length-2);
});
// Table temporaire propre à la connexion : aucune donnée de la base n'est lue ni modifiée.
test('classement exact au-delà de 100 candidats, quelle que soit la limite',{skip:!process.env.PUBLIC_RESULTS_PG},async()=>{
 const query=sequelize.query.bind(sequelize),id='11111111-1111-4111-8111-111111111111';
 try{await sequelize.transaction(async transaction=>{
  await query(`CREATE TEMP TABLE candidates(id uuid,event_id uuid,name text,number int,photo_url text,vote_count int,is_active boolean) ON COMMIT DROP`,{transaction,logging:false});
  await query(`INSERT INTO candidates SELECT gen_random_uuid(),'${id}','C'||n,n,null,(250-n)/2,n<=250 FROM generate_series(1,251) n`,{transaction,logging:false});
  sequelize.query=(sql,options)=>query(sql,{...options,transaction});
  const full=await ranking(id,{compact:true}),page=await ranking(id,{limit:10});
  assert.equal(full.ranking.length,250);assert.equal(page.ranking.length,10);assert.equal(full.total,page.total);
  assert.equal(full.total,full.ranking.reduce((n,c)=>n+c.vote_count,0));
  for(const row of full.ranking)assert.equal(row.rank,1+full.ranking.filter(c=>c.vote_count>row.vote_count).length);
  assert.deepEqual(page.ranking.map(c=>[c.id,c.rank]),full.ranking.slice(0,10).map(c=>[c.id,c.rank]));
 })}finally{sequelize.query=query;await sequelize.close()}
});
