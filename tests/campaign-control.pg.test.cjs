// PARTNER_TEST_PGHOST=<loopback> PARTNER_TEST_PGDATABASE=<base *_test> node --test tests/campaign-control.pg.test.cjs
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {skip,db,rows,one,seed,put,script,local,user,campaign,vote,stamp}=require('./support/localDatabase.cjs');
let control,funds,access,conversations,admin;
const choice={reason_code:'photos',message:'Merci de remplacer les photos.'};
const event=id=>one('SELECT status::text AS status,archived_at FROM events WHERE id=$1',[id]);
const act=(id,action,extra={})=>control.act(admin,id,{action,...extra});
const account=(id,action)=>control.actOnAccount(admin,id,{action,...choice});
const withdraw=(owner,amount,event_id=null)=>rows(`INSERT INTO withdrawals(id,organizer_id,event_id,processing_mode,amount_fcfa,method,destination_phone,destination_name,status,requested_at,created_at,updated_at)
 VALUES($1,$2,$3,'manual',$4,'mtn_momo','237690000001','Test','pending',now(),now(),now()) RETURNING id`,[randomUUID(),owner.id,event_id,amount]);

before(async()=>{
 if(skip)return;
 await local();await script('campaign-control.sql');await script('campaign-control.sql');
 require('../src/services/email').sendTransactionalEmail=async()=>{};
 control=require('../src/services/campaignControl');funds=require('../src/services/campaignFunds');access=require('../src/services/accountAccess');conversations=require('../src/services/conversations');
 admin=await user('admin');
});
after(async()=>{if(db)await db.close();});

test('désactiver retire la campagne, gèle son argent et prévient l’organisateur, qui peut répondre',{skip},async()=>{
 const owner=await user(),c=await campaign(owner);await vote(c,10000);
 await assert.rejects(act(c.id,'disable',{reason_code:'photos'}),{status:400});
 await assert.rejects(act(c.id,'disable',{reason_code:'toString',message:'abc'}),{status:400});
 const view=await act(c.id,'disable',choice);
 assert.equal(view.control.state,'disabled');assert.equal(view.control.funds,'frozen');assert.equal(view.money.remaining,8500);
 assert.equal((await event(c.id)).status,'paused');
 const state=await funds.positions(owner.id);
 assert.equal(state.campaigns[0].available,0);assert.equal(state.frozen_total,8500);assert.equal(state.global,0);
 await assert.rejects(funds.available(owner.id,c.id),{code:'CAMPAIGN_FUNDS_FROZEN'});
 await assert.rejects(withdraw(owner,100,c.id),/frozen/);
 const thread=await conversations.messages(owner,view.control.conversation,{},false);
 assert.match(thread.items[0].body,/remplacer les photos/);
 await conversations.reply(owner,view.control.conversation,{body:'Les photos sont remplacées.',request_id:'01JG0000000000000000000000'},false);
 assert.equal((await control.detail(c.id)).control.replied,true);
 await assert.rejects(rows("UPDATE events SET status='active' WHERE id=$1",[c.id]),/désactivée/);
 const back=await act(c.id,'enable');
 assert.equal(back.control.state,'online');assert.equal((await event(c.id)).status,'active');
 assert.equal(await funds.available(owner.id,c.id),8500);
 assert.deepEqual(back.history.map(row=>row.action),['CAMPAIGN_ENABLED','CAMPAIGN_DISABLED']);
});

test('les anciens gains restés dans le solde global sont gelés, pas ceux des autres campagnes',{skip},async()=>{
 const owner=await user(),a=await campaign(owner),b=await campaign(owner);
 await vote(a,10000,{isolated:false});await vote(b,2000,{isolated:false});await vote(b,4000);
 await act(a.id,'disable',choice);
 const state=await funds.positions(owner.id);
 assert.equal(state.global,1700);assert.equal(state.frozen_total,8500);
 await assert.rejects(withdraw(owner,1701),/frozen/);
 await withdraw(owner,1700);
 assert.deepEqual((({remaining,withdrawn,shared})=>({remaining,withdrawn,shared}))((await control.detail(a.id)).money),{remaining:8500,withdrawn:0,shared:8500});
 await act(a.id,'release');
 assert.equal((await funds.positions(owner.id)).frozen_total,0);
});

test('une demande réservée avant la désactivation ne part pas avec l’argent gelé',{skip},async()=>{
 const owner=await user(),a=await campaign(owner);await vote(a,10000,{isolated:false});
 const [{id}]=await withdraw(owner,8000);
 await seed('UPDATE users SET balance_fcfa=balance_fcfa-8000 WHERE id=$1',[owner.id]);
 await act(a.id,'disable',choice);
 await assert.rejects(require('../src/services/withdrawalProcessing').processWithdrawal(id,'approve',admin),{code:'CAMPAIGN_FUNDS_FROZEN'});
 for(const status of ['processing','done'])await assert.rejects(rows('UPDATE withdrawals SET status=$2 WHERE id=$1',[id,status]),/frozen/);
 await act(a.id,'enable');await rows("UPDATE withdrawals SET status='processing' WHERE id=$1",[id]);
});

test('supprimer puis restaurer : invisible, conservée, elle revient désactivée',{skip},async()=>{
 const owner=await user(),c=await campaign(owner);await vote(c,1000);
 await act(c.id,'delete',choice);
 assert.ok((await event(c.id)).archived_at);
 assert.equal((await one('SELECT count(*)::int AS n FROM payments WHERE event_id=$1',[c.id])).n,1);
 assert.equal((await funds.positions(owner.id)).campaigns.length,0);assert.equal((await funds.positions(owner.id)).frozen_total,850);
 await assert.rejects(rows('UPDATE events SET archived_at=NULL,status=\'active\' WHERE id=$1',[c.id]),/désactivée/);
 const blocked={statusCode:200,status(n){this.statusCode=n;return this;},json(){return this;}};
 await control.hideDeleted({user:owner},blocked,()=>assert.fail('visible'),c.id);assert.equal(blocked.statusCode,404);
 const back=await act(c.id,'restore');
 assert.equal(back.control.state,'disabled');assert.equal((await event(c.id)).archived_at,null);
 await act(c.id,'enable');assert.equal((await event(c.id)).status,'active');
});

test('un brouillon supprimé redevient un brouillon, une campagne clôturée redevient clôturée',{skip},async()=>{
 const owner=await user(),draft=await campaign(owner,{status:'draft'}),closed=await campaign(owner,{status:'closed'}),old=await campaign(owner,{status:'closed',archived_at:new Date()});
 for(const c of [draft,closed,old])await act(c.id,'delete',choice);
 for(const c of [draft,closed,old])await act(c.id,'restore');
 assert.equal((await event(draft.id)).status,'draft');
 assert.ok((await event(old.id)).archived_at);assert.equal((await event(old.id)).status,'closed');
 await act(closed.id,'enable');assert.equal((await event(closed.id)).status,'closed');
});

test('l’organisateur supprime ce qui n’a pas d’activité ; ensuite il demande l’arrêt',{skip},async()=>{
 const owner=await user(),other=await user(),empty=await campaign(owner),busy=await campaign(owner),voted=await campaign(owner);
 await put('payments',{id:randomUUID(),event_id:busy.id,candidate_id:busy.candidate,amount_fcfa:100,votes_count:1,commission_amount:15,net_to_organizer:85,method:'mtn_momo',status:'pending',...stamp()});
 await vote(voted,1000);
 assert.deepEqual([...await control.deletable([empty.id,busy.id,voted.id])],[empty.id]);
 await assert.rejects(control.remove(other,empty.id),{status:404});
 await assert.rejects(control.remove(owner,busy.id),{code:'CAMPAIGN_PAYMENT_PENDING'});
 await assert.rejects(control.remove(owner,voted.id),{code:'CAMPAIGN_HAS_VOTES'});
 await assert.rejects(control.assertArchivable(voted.id),{code:'CAMPAIGN_HAS_VOTES'});
 await control.remove(owner,empty.id);
 await assert.rejects(control.assertArchivable(empty.id),{status:409});
 const at=days=>new Date(Date.now()+days*864e5),dated={id:voted.id,starts_at:at(-5),ends_at:at(30)};
 for(const change of [{ends_at:'2020-01-01'},{ends_at:at(.001)},{starts_at:at(3)}])
  await assert.rejects(control.assertSchedule(dated,change),{code:'CAMPAIGN_HAS_VOTES'});
 for(const ends_at of ['demain',0,1,false,{}])await assert.rejects(control.assertSchedule(dated,{ends_at}),{status:400});
 const cleared={ends_at:''};await control.assertSchedule(dated,cleared);assert.equal(cleared.ends_at,null);
 for(const change of [{ends_at:at(3)},{ends_at:at(60)},{ends_at:null},{title:'Nouveau titre'},{starts_at:dated.starts_at,ends_at:dated.ends_at}])
  await control.assertSchedule(dated,change);
 assert.equal((await control.detail(empty.id)).control.by,'organizer');
 await control.requestStop(owner,voted.id,{message:'Je me suis trompée de date.'});
 await assert.rejects(control.requestStop(owner,voted.id,{message:'Encore.'}),{status:409});
 const view=await control.detail(voted.id);
 assert.ok(view.control.stop_requested_at);assert.equal(view.control.state,'online');
 assert.equal((await event(voted.id)).status,'active');
 await act(voted.id,'disable',{...choice,reason_code:'request'});
 assert.equal((await control.detail(voted.id)).control.conversation,view.control.conversation);
});

test('bloquer un compte : lecture et messagerie seulement, campagnes désactivées puis réactivées une à une',{skip},async()=>{
 const owner=await user(),a=await campaign(owner),b=await campaign(owner),draft=await campaign(owner,{status:'draft'});await vote(a,1000);
 const result=await account(owner.id,'block');
 assert.equal(result.user.access,'blocked');
 assert.ok(access.allows('blocked','GET','/api/events/my-events'));
 assert.ok(access.allows('blocked','POST','/api/conversations/x/messages?a=1'));
 for(const url of ['/api/events/setup','/api/withdrawals/request','/api/conversationsx'])assert.ok(!access.allows('blocked','POST',url));
 assert.ok(!access.allows('suspended','GET','/api/events/my-events')&&!access.allows('deleted','GET','/api/auth/me'));
 assert.equal((await event(a.id)).status,'paused');assert.equal((await event(b.id)).status,'paused');assert.equal((await event(draft.id)).status,'draft');
 await assert.rejects(act(a.id,'enable'),{status:409});await assert.rejects(act(a.id,'release'),{status:409});
 await assert.rejects(account(owner.id,'block'),{status:409});
 await account(owner.id,'unblock');
 assert.equal((await event(a.id)).status,'paused');
 await act(a.id,'enable');assert.equal((await event(a.id)).status,'active');assert.equal((await event(b.id)).status,'paused');
 await assert.rejects(account(admin.id,'block'),{status:403});
});

test('supprimer un compte n’efface rien et reste réversible',{skip},async()=>{
 const owner=await user(),c=await campaign(owner);await vote(c,1000);
 const result=await account(owner.id,'delete');
 assert.equal(result.user.access,'deleted');
 assert.equal((await one('SELECT balance_fcfa FROM users WHERE id=$1',[owner.id])).balance_fcfa,850);
 assert.equal((await one('SELECT count(*)::int AS n FROM votes WHERE event_id=$1',[c.id])).n,1);
 assert.equal((await control.detail(c.id)).control.state,'deleted');
 await assert.rejects(rows('DELETE FROM users WHERE id=$1',[owner.id]),/ne s'efface pas/);
 await account(owner.id,'restore');
 assert.equal((await access.read(owner.id)).access,'active');
});

test('campagne supprimée : introuvable sous toutes les écritures de son identifiant',{skip},async()=>{
 const owner=await user(),c=await campaign(owner),kept=await campaign(owner);
 await seed("INSERT INTO campaign_controls SELECT (jsonb_populate_record(NULL::campaign_controls,$1::jsonb)).*",[JSON.stringify({event_id:c.id,state:'deleted',funds:'free',actor_kind:'admin',updated_by:owner.id,updated_at:new Date()})]);
 const visit=id=>new Promise(done=>control.hideDeleted({user:{role:'organizer'}},{status:code=>({json:()=>done(code)})},()=>done('ok'),id));
 for(const id of [c.id,c.id.toUpperCase(),c.id.replaceAll('-',''),`{${c.id}}`,'x'])assert.equal(await visit(id),404,id);
 assert.equal(await visit(kept.id),'ok');
});
