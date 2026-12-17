// Parcours réel des contrats, entièrement annulé : rien n'est conservé en base.
const {test,after}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
process.env.NODE_ENV='test';
const db=require('../src/config/database'),{User,Event}=require('../src/models');
const contracts=require('../src/services/organizerContracts'),setup=require('../src/services/campaignSetup'),commission=require('../src/services/campaignCommission');
const query=db.query.bind(db),transaction=db.transaction.bind(db);
after(()=>db.close());
test('contrat organisateur : création, taux, signature, PDF, publication et historique',{skip:!process.env.CONTRACTS_PG},async()=>{
 await transaction(async tx=>{
  await query("SET LOCAL lock_timeout='5s'",{transaction:tx,logging:false});
  let point=0;
  db.query=(sql,options={})=>query(sql,{...options,transaction:tx,logging:false});
  // Chaque transaction de service devient un point de reprise de la transaction annulée.
  db.transaction=async work=>{const name=`t${++point}`;await db.query(`SAVEPOINT ${name}`);try{return await work(tx)}catch(error){await db.query(`ROLLBACK TO SAVEPOINT ${name}`);throw error}};
  try{
   const make=role=>User.create({full_name:`Essai ${role}`,email:`${crypto.randomUUID()}@example.invalid`,password_hash:'x',role},{transaction:tx});
   const admin=await make('admin'),user=await make('organizer'),other=await make('organizer');
   const candidate=n=>({id:crypto.randomUUID(),name:`Candidat ${n}`,number:n,slogan:'',bio:'',photo_url:'',category_id:null,is_active:true});
   const data={basics:{candidate_mode:'manual',title:'Campagne essai',description:'',vote_price_fcfa:100,cover_image_url:'',avatar_url:'',starts_at:'',ends_at:'',allow_anonymous:true,show_results:true},categories:[],candidates:[candidate(1),candidate(2)],content:{header_text:'',footer_text:'',partners:[]}};
   const consents=Object.fromEntries(contracts.signatureConsents.map(key=>[key,true]));
   await db.query("UPDATE organizer_contract_settings SET required=true,default_template=NULL WHERE singleton");

   // Sans modèle configuré : la campagne se crée, le contrat est annoncé indisponible.
   let state=await setup.create(user,{request_key:crypto.randomUUID(),data,target_step:2});const id=state.event.id;
   await assert.rejects(contracts.prepare(user,id),{code:'CONTRACT_NOT_READY'});

   // Le modèle de référence exige ses valeurs avant de devenir le modèle par défaut.
   await assert.rejects(contracts.templateSave({title:'x',body:'{{inconnue}}'}),/inconnue/);
   const model=await contracts.templateSave(contracts.reference);
   await assert.rejects(contracts.settingsUpdate({required:true,default_template:model.id,platform:{}}),/votenow_name/);
   await contracts.settingsUpdate({required:true,default_template:model.id,
    platform:{votenow_name:'VoteNow (essai)',votenow_registration:'ESSAI',votenow_address:'Adresse essai',votenow_representative:'Représentant essai',votenow_governing_law:'droit essai'},
    default_variables:{financial_terms:'aucune',contract_duration:'la durée de la campagne'}});

   const first=await contracts.prepare(user,id);
   assert.deepEqual(await contracts.prepare(user,id),first,'aucune version inutile');
   await assert.rejects(contracts.prepare(other,id),{status:404});
   const read=key=>contracts.detail(user,key,false);
   assert.match((await read(first.id)).rendered,/perçoit 15 % et l’Organisateur reçoit 85 %/);
   for(let step=2;step<5;step++)state=await setup.save(user,id,{data:{...state.data,basics:{...state.data.basics,title:'Campagne renommée',starts_at:step===4?'2027-01-31T23:30:00.000Z':''}},step,target_step:step+1,expected_revision:state.setup.revision});
   const publish=()=>db.transaction(()=>setup.publish(user,id,{expected_revision:state.setup.revision}));
   await assert.rejects(publish(),error=>contracts.publicationFailure(error));

   // Taux négocié et informations modifiées : nouvelle version, l'ancienne est conservée.
   await commission.change(id,admin,{commission_rate:12.5,reason:'Taux négocié pour essai',request_id:crypto.randomUUID()});
   const old=await read(first.id);
   await assert.rejects(contracts.transition(user,first.id,'accepted',{consents,confirmed:true,digest:old.digest},false),{status:409});
   const second=await contracts.prepare(user,id),doc=await read(second.id);
   assert.equal(doc.version,2);assert.equal(Number(doc.commission_rate),12.5);assert.equal((await read(first.id)).status,'replaced');
   assert.match(doc.rendered,/perçoit 12,5 % et l’Organisateur reçoit 87,5 %/);assert.match(doc.rendered,/« Campagne renommée » \(début : 01\/02\/2027 ; fin : non définie\)/);

   await assert.rejects(contracts.transition(user,second.id,'accepted',{consents:{...consents,authority:false},confirmed:true,digest:doc.digest},false),{status:422});
   await assert.rejects(contracts.transition(other,second.id,'accepted',{consents,confirmed:true,digest:doc.digest},false),{status:404});
   const signed=await contracts.transition(user,second.id,'accepted',{consents,confirmed:true,digest:doc.digest},false);
   assert.equal(signed.status,'accepted');assert.equal('signed_pdf' in signed,false);
   const pdf=await contracts.download(user,second.id,false),copy=await contracts.download(admin,second.id,true);
   assert.equal(pdf.signed,true);assert.equal(pdf.buffer.subarray(0,5).toString(),'%PDF-');assert.ok(pdf.buffer.equals(copy.buffer));
   await assert.rejects(contracts.download(other,second.id,false),{status:404});
   if(process.env.CONTRACTS_PDF)require('node:fs').writeFileSync(process.env.CONTRACTS_PDF,pdf.buffer);

   // Contrat signé : le taux est verrouillé, puis la publication est acceptée.
   await assert.rejects(commission.change(id,admin,{commission_rate:20,reason:'Changement après signature',request_id:crypto.randomUUID()}),{status:409});
   assert.deepEqual(await contracts.prepare(user,id),{id:second.id,status:'accepted'});
   assert.equal((await publish()).event.status,'active');
   assert.equal(Number((await Event.findByPk(id,{transaction:tx})).commission_rate),12.5);

   // Historique : conservé, immuable, visible des deux espaces.
   for(const [who,isAdmin] of [[user,false],[admin,true]])assert.deepEqual((await contracts.list(who,{event_id:id},isAdmin)).items.map(row=>[row.version,row.status]),[[2,'accepted'],[1,'replaced']]);
   for(const sql of ['DELETE FROM organizer_contracts WHERE id=$1',"UPDATE organizer_contracts SET rendered='x' WHERE id=$1",'DELETE FROM organizer_contract_events WHERE contract_id=$1'])
    await assert.rejects(db.transaction(()=>db.query(sql,{bind:[second.id]})));
   const standard=await contracts.standard(user);assert.equal(standard.commission_rate,15);assert.doesNotMatch(standard.body,/\{\{|à compléter/);
   // Campagne déjà publiée sans contrat : rien n'est créé ni exigé.
   const [[legacy]]=await db.query("SELECT id,organizer_id FROM events WHERE contract_publication_recorded AND archived_at IS NULL AND id<>$1 LIMIT 1",{bind:[id]});
   if(legacy)assert.deepEqual(await contracts.prepare({id:legacy.organizer_id},legacy.id),{id:null,status:null});
  }finally{db.query=query;db.transaction=transaction}
  throw Object.assign(new Error('annulation'),{rollback:true});
 }).catch(error=>{if(!error.rollback)throw error});
});
