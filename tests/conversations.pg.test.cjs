// Aucun envoi : la tâche d'e-mail n'est pas démarrée et la transaction est annulée.
const interval=global.setInterval;global.setInterval=()=>({unref(){}});
const {test,after}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{readFileSync}=require('node:fs'),path=require('node:path');
process.env.NODE_ENV='test';
const db=require('../src/config/database'),{User}=require('../src/models');
const conversations=require('../src/services/conversations'),claims=require('../src/services/financialClaims');
global.setInterval=interval;
const query=db.query.bind(db),transaction=db.transaction.bind(db),fixture=name=>readFileSync(path.join(__dirname,'fixtures',name));
after(()=>db.close());
test('vocaux enregistrés en direct : durée réelle pour WebM et MP4 fragmenté (iPhone)',()=>{
 for(const [name,type] of [['vocal-direct.webm','audio/webm'],['vocal-fragmente.mp4','audio/mp4']]){
  const buffer=fixture(name);assert.equal(claims.validateAttachment(buffer),type);
  const seconds=claims.mediaDuration(buffer,type);assert.ok(seconds>2&&seconds<4,`${name} : ${seconds}`);
 }
});
test('messagerie : échanges, compteurs, pièces jointes, réouverture, confidentialité et anciennes réclamations',{skip:!process.env.CONVERSATIONS_PG},async()=>{
 await transaction(async tx=>{
  let point=0;
  db.query=(sql,options={})=>query(sql,{...options,transaction:tx,logging:false});
  db.transaction=async work=>{const name=`t${++point}`;await db.query(`SAVEPOINT ${name}`);try{return await work(tx)}catch(error){await db.query(`ROLLBACK TO SAVEPOINT ${name}`);throw error}};
  try{
   const make=role=>User.create({full_name:`Essai ${role}`,email:`${crypto.randomUUID()}@example.invalid`,password_hash:'x',role},{transaction:tx});
   const admin=await make('admin'),user=await make('organizer'),other=await make('organizer'),missing={status:404};
   const before=(await conversations.counters(admin,true)).needs_admin;
   const request_id=claims.id(),input={subject:'Essai',category:'payment',message:'Bonjour',request_id};
   const {reference:key,first_message}=await conversations.create(user,input);
   assert.equal((await conversations.create(user,input)).reference,key,'double envoi sans doublon');
   assert.equal((await conversations.counters(admin,true)).needs_admin,before+1);
   const mine=async(filter='all')=>(await conversations.list(user,{filter},false)).items.find(row=>row.reference===key);
   const theirs=async filter=>(await conversations.list(admin,{filter,q:key},true)).items[0];
   for(const filter of ['unread','waiting_reply'])assert.equal((await theirs(filter)).reference,key);

   const reply=(who,isAdmin,body,files=[])=>conversations.reply(who,key,{body,files,request_id:claims.id()},isAdmin);
   await conversations.markRead(admin,key,true);assert.equal((await theirs('all')).unread_count,0);
   await reply(admin,true,'Réponse');assert.equal((await mine('unread')).unread_count,1);
   assert.equal((await conversations.counters(user,false)).unread_conversations,1);
   await conversations.markRead(user,key,false);assert.equal((await conversations.counters(user,false)).unread_conversations,0);

   const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(20)]),pdf=Buffer.from('%PDF-1.4 essai'),sent=[];
   await claims.upload(user,key,false,'capture.png',png,false,{message_reference:first_message});
   for(const [name,content] of [['recu.pdf',pdf],['vocal.m4a',fixture('vocal-fragmente.mp4')]])sent.push((await claims.upload(user,key,false,name,content,false,{defer:true})).id);
   await reply(user,false,'',sent);assert.equal((await mine()).last_message,'Message vocal');
   const thread=async(who,isAdmin)=>(await conversations.messages(who,key,{},isAdmin)).items;
   assert.deepEqual((await thread(admin,true)).map(m=>m.attachments.map(f=>f.mime)),[['image/png'],[],['application/pdf','audio/mp4']]);
   assert.ok((await claims.file(admin,key,true,sent[0])).content.equals(pdf));
   await assert.rejects(claims.upload(user,key,false,'x.html',Buffer.from('<script>'),false,{defer:true}),{status:400});
   const hidden=await claims.upload(admin,key,true,'interne.pdf',pdf,true);
   await assert.rejects(claims.file(user,key,false,hidden.id),missing);
   for(const attempt of [()=>conversations.detail(other,key,false),()=>conversations.messages(other,key,{},false),()=>conversations.reply(other,key,{body:'x',request_id:claims.id()},false),()=>claims.file(other,key,false,sent[0]),()=>conversations.markRead(other,key,false)])await assert.rejects(attempt(),missing);

   const act=fields=>conversations.adminUpdate(admin,key,{reason:'Essai de la messagerie',...fields});
   const length=(await thread(user,false)).length;
   await act({action:'priority',priority:3});assert.equal((await thread(user,false)).length,length,'priorité invisible');assert.equal((await conversations.detail(user,key,false)).priority,null);
   await act({action:'status',status:'resolved'});assert.equal((await thread(user,false)).at(-1).status,'resolved');assert.equal(await theirs('waiting_reply'),undefined);
   await reply(user,false,'Toujours un souci');assert.equal((await conversations.detail(user,key,false)).status,'working','réouverture');
   await act({action:'status',status:'closed'});await assert.rejects(reply(user,false,'x'),{status:409});

   // Opération réelle lue seulement ; l'association est annulée avec le reste.
   const [[operation]]=await db.query("SELECT o.external_id,e.organizer_id,e.slug FROM kpay_operations o JOIN payments p ON o.kind='DEPOSIT' AND p.id=o.domain_id JOIN events e ON e.id=p.event_id LIMIT 1");
   if(operation){const owner={id:operation.organizer_id},linked={...input,operation_reference:operation.external_id,request_id:claims.id()};
    await assert.rejects(conversations.create(other,linked),missing);await assert.rejects(conversations.create(other,{...input,campaign_reference:operation.slug,request_id:claims.id()}),missing);
    const {reference}=await conversations.create(owner,linked),detail=await conversations.detail(owner,reference,false);assert.equal(detail.campaign.reference,operation.slug);assert.equal(detail.operation.kind,'DEPOSIT');}

   // Ancienne réclamation, avec réponse et changement d'état à l'ancien format.
   const old=(await claims.create(other,{subject:'Ancienne',body:'Texte'})).id;
   await claims.reply(admin,old,{body:'Votre dossier est réglé.',status:'resolved'},true);
   assert.deepEqual((await conversations.messages(other,old,{},false)).items.map(m=>[m.author_role,m.body]),[['user','Texte'],['system','Votre dossier est réglé.']]);
   assert.equal((await conversations.counters(other,false)).unread_conversations,1);
   await conversations.reply(other,old,{body:'Merci',request_id:claims.id()},false);
   assert.equal((await claims.detail(admin,old,true)).status,'working');
  }finally{db.query=query;db.transaction=transaction}
  throw Object.assign(new Error('annulation'),{rollback:true});
 }).catch(error=>{if(!error.rollback)throw error});
});
