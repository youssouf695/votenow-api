// Vraie base, transaction annulée à la fin : aucune donnée conservée.
const {test,after}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
process.env.NODE_ENV='test';
const db=require('../src/config/database'),{User,Event}=require('../src/models');
const catalog=require('../src/services/templateCatalog'),personal=require('../src/services/presentationTemplates'),{settings}=require('../src/services/campaignSettings');
const query=db.query.bind(db),transaction=db.transaction.bind(db);
after(()=>db.close());
test('modèles : personnel par campagne, copie globale, défaut et retrait',async()=>{
 await transaction(async tx=>{
  db.query=(sql,options={})=>query(sql,{...options,transaction:tx});db.transaction=async(a,b)=>(b||a)(tx);
  try{
   const make=role=>User.create({email:`${crypto.randomUUID()}@example.test`,password_hash:'x',full_name:'Test',role},{transaction:tx,hooks:false});
   const user=await make('organizer'),admin=await make('admin'),other=await make('organizer');
   await db.query('UPDATE global_presentation_templates SET is_default=false');
   assert.equal((await catalog.catalog()).default_id,'prestige');
   const event=config=>({id:row.id,title:'Miss Test',site_config:settings(config)});
   const row=await Event.create({organizer_id:user.id,title:'Miss Test',slug:crypto.randomUUID(),status:'draft'},{transaction:tx,hooks:false});
   // Modèle du catalogue inchangé : rien à garder.
   await catalog.remember(user,event({...catalog.baseLook('prestige'),sound:'chime'}));
   assert.equal((await personal.list(user)).items.length,0);
   await catalog.remember(user,event({template_id:'gala',accent:'#d3202f',header_text:'Privé',gallery:[{image_url:'https://example.test/a.jpg'}]}));
   await catalog.remember(user,event({template_id:'gala',accent:'#1d4ed8',header_text:'Privé'}));
   let {items}=await personal.list(user);
   assert.equal(items.length,1);assert.equal(items[0].site_config.accent,'#1d4ed8');assert.equal(items[0].name,'Miss Test');
   assert.ok(!JSON.stringify(items[0]).match(/Privé|example\.test/));
   assert.equal((await personal.list(other)).items.length,0);
   // Copie figée proposée à tous.
   await catalog.share(admin,{source_id:items[0].id});
   const shared=(await catalog.catalog()).global.find(t=>t.site_config.accent==='#1d4ed8');assert.ok(shared);
   await catalog.remember(user,event({template_id:'gala',accent:'#0b6b4f'}));
   assert.equal((await catalog.catalog()).global.find(t=>t.id===shared.id).site_config.accent,'#1d4ed8');
   await catalog.update(admin,shared.id,{action:'default'});
   assert.equal((await catalog.catalog()).default_id,shared.id);assert.equal((await catalog.defaultPresentation()).accent,'#1d4ed8');
   await assert.rejects(catalog.update(admin,shared.id,{action:'retire'}),{status:409});
   await catalog.update(admin,'nordic',{action:'default'});await catalog.update(admin,shared.id,{action:'retire'});await catalog.update(admin,'sport',{action:'retire'});
   const now=await catalog.catalog();assert.equal(now.default_id,'nordic');assert.ok(now.retired.includes('sport'));assert.ok(!now.global.some(t=>t.id===shared.id));
   await assert.rejects(catalog.update(admin,'inconnu',{action:'retire'}),{status:404});
   // Suppression par l'organisateur respectée.
   [items]=[(await personal.list(user)).items];await personal.remove(user,items[0].id);
   await catalog.remember(user,event({template_id:'gala',accent:'#6d32c4'}));
   assert.equal((await personal.list(user)).items.length,0);
  }finally{db.query=query;db.transaction=transaction}
  throw Object.assign(new Error('annulation'),{rollback:true});
 }).catch(error=>{if(!error.rollback)throw error});
});
