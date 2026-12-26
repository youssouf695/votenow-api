// Aucun envoi : files d'e-mails non démarrées, expéditeur simulé, transaction annulée.
const timers=[global.setInterval,global.setTimeout];global.setInterval=global.setTimeout=()=>({unref(){}});
const {test,after}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
process.env.NODE_ENV='test';
const mail=require('../src/services/email'),sent=[],codes=[];
mail.sendTransactionalEmail=async(to,content)=>{sent.push({to,...content})};mail.sendVerificationEmail=async(to,code)=>{codes.push(code)};
const db=require('../src/config/database'),{User}=require('../src/models');
const outreach=require('../src/services/adminUserOutreach'),partners=require('../src/services/partnerProgram'),partnerMail=require('../src/services/partnerNotificationEmails');
const registration=require('../src/controllers/registrationController'),events=require('../src/controllers/eventController');
[global.setInterval,global.setTimeout]=timers;
const query=db.query.bind(db),transaction=db.transaction.bind(db);
after(()=>db.close());
const call=(action,req)=>new Promise((resolve,reject)=>{const res={statusCode:200,set(){return res},status(code){res.statusCode=code;return res},json(body){resolve({status:res.statusCode,body})}};Promise.resolve(action({headers:{},get(){},query:{},params:{},...req},res)).catch(reject)});
test('inscription, première campagne, WhatsApp, consentement et notifications partenaires',{skip:!process.env.OUTREACH_PG},async()=>{
 await transaction(async tx=>{
  let point=0;
  db.query=(sql,options={})=>query(sql,{...options,transaction:tx,logging:false});
  db.transaction=async work=>{const name=`t${++point}`;await db.query(`SAVEPOINT ${name}`);try{return await work(tx)}catch(error){await db.query(`ROLLBACK TO SAVEPOINT ${name}`);throw error}};
  try{
   const make=role=>User.create({full_name:`Essai ${role}`,email:`${crypto.randomUUID()}@example.invalid`,password_hash:'x',role});
   const admin=await make('admin'),second=await make('admin'),before=(await outreach.counters(admin)).unread;
   // Inscription : rien avant la vérification du code.
   const email=`${crypto.randomUUID()}@example.invalid`,phone=`2376${crypto.randomInt(10000000,99999999)}`;
   const asked=await call(registration.send,{body:{full_name:'Awa $& Test',email,phone,password:'motdepasse-essai',account_type:'organizer',allow_whatsapp_contact:true,language:'en'}});
   assert.equal(asked.status,200,JSON.stringify(asked.body));assert.equal((await outreach.counters(admin)).unread,before);
   const verified=await call(registration.verify,{body:{email,code:codes.at(-1)}});assert.equal(verified.status,201,JSON.stringify(verified.body));
   const user=await User.findByPk(verified.body.user.id),mine=async type=>(await outreach.list(admin,{user_id:user.id,type})).items;
   assert.equal((await outreach.counters(admin)).unread,before+1);
   // Première campagne seulement.
   for(const title of ['Campagne 100$$ & plus','Seconde campagne']){const made=await call(events.createEvent,{user,body:{title,vote_price_fcfa:100}});assert.equal(made.status,201,JSON.stringify(made.body));}
   assert.equal((await mine('first_campaign')).length,1);assert.equal((await mine()).length,2);
   // Messages préremplis dans la langue choisie, sans numéro officiel configuré.
   await db.query("UPDATE admin_outreach_settings SET official_whatsapp='' WHERE singleton");
   const [signup]=await mine('signup'),[campaign]=await mine('first_campaign'),text=item=>new URL(item.contact.whatsapp_url).searchParams.get('text');
   assert.ok(signup.contact.whatsapp_url.startsWith(`https://wa.me/${phone}?`));assert.match(text(signup),/^Hello Awa /);assert.ok(text(campaign).includes('Campagne 100$$ & plus'));
   // Modèles FR/EN modifiables, champ vide refusé.
   const {updated_at,...settings}=await outreach.adminSettings();
   await outreach.updateAdminSettings(admin,{...settings,welcome_message_fr:'Salut {{ first_name }}',official_whatsapp:'+237 600 00 00 00'});
   await assert.rejects(outreach.updateAdminSettings(admin,{...settings,welcome_message_en:' '}),{status:400});
   await outreach.updatePreference(user,{whatsapp_allowed:true,preferred_language:'fr'});
   const [updated]=await mine('signup');assert.equal(text(updated),'Salut Awa');assert.equal(updated.contact.official_whatsapp,'237600000000');
   // Consentement retiré : plus de lien ni de confirmation.
   await outreach.updatePreference(user,{whatsapp_allowed:false});
   assert.equal((await mine('signup'))[0].contact.whatsapp_url,null);await assert.rejects(outreach.confirmContact(admin,signup.id),{status:409});
   await outreach.updatePreference(user,{whatsapp_allowed:true});
   const confirmed=await outreach.confirmContact(admin,signup.id);assert.equal((await outreach.confirmContact(second,signup.id)).contacted_by,confirmed.contacted_by);
   // Lecture propre à chaque administrateur.
   await outreach.markRead(admin,signup.id);assert.equal((await outreach.counters(admin)).unread,before+1);
   assert.equal((await outreach.list(admin,{limit:1})).items[0].read,false,'non lues en premier');
   assert.equal((await outreach.markAllRead(admin)).unread,0);assert.ok((await outreach.counters(second)).unread>=2);

   // Partenaire : une notification et un e-mail par événement, selon sa préférence.
   const owner=await make('organizer'),partnerId=String((await outreach.list(admin,{limit:1})).items[0].id).replace(/.{6}$/,'ZZZZZZ');
   await db.query("INSERT INTO partners(id,user_id,referral_code,status) VALUES($1,$2,$3,'pending_agreement')",{bind:[partnerId,owner.id,'ESSAI'+crypto.randomInt(1000,9999)]});
   const notify=()=>db.query("INSERT INTO partner_notifications(partner_id,kind,organizer_id) VALUES($1,'new_referral',$2) ON CONFLICT DO NOTHING",{bind:[partnerId,user.id]});
   await notify();await notify();
   const count=async sql=>Number((await db.query(sql,{bind:[partnerId],type:db.QueryTypes.SELECT}))[0].n);
   assert.equal(await count('SELECT count(*) n FROM partner_notification_email_outbox WHERE partner_id=$1'),1);
   await partners.markNotificationsRead(admin);assert.equal(await count('SELECT count(*) n FROM partner_notifications WHERE partner_id=$1 AND read_at IS NULL'),1);
   await partners.markNotificationsRead(owner);assert.equal(await count('SELECT count(*) n FROM partner_notifications WHERE partner_id=$1 AND read_at IS NULL'),0);
   const row={partner_id:partnerId,kind:'withdrawal_status',payload:{status:'done',amount_fcfa:1000,withdrawal_id:'X'}};
   assert.match((await partnerMail.build(row)).textContent,/statut : versé\.[\s\S]*status: paid\./);
   await partners.notificationPreference(owner,false);assert.deepEqual(await partnerMail.build(row),{skip:true});
   assert.equal(sent.length,0);
  }finally{db.query=query;db.transaction=transaction}
  throw Object.assign(new Error('annulation'),{rollback:true});
 }).catch(error=>{if(!error.rollback)throw error});
});
