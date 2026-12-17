const db=require('../config/database');
const email=require('./email');
const env=require('../config/env');
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const write=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,logging:false});
const one=async(...args)=>(await read(...args))[0];
const withdrawalStatuses={pending:['en attente','pending'],processing:['en cours de versement','being paid out'],done:['versé','paid'],rejected:['refusé','declined'],cancelled:['annulé','cancelled']};
let running=false;

async function ready(){
 const row=await one(`SELECT to_regclass('partner_notification_email_outbox') IS NOT NULL AS outbox,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='partners' AND column_name='email_notifications_enabled') AS preference`);
 return Boolean(row?.outbox&&row?.preference);
}
const amount=value=>new Intl.NumberFormat('fr-FR',{maximumFractionDigits:0}).format(Number(value)||0)+' FCFA';

async function build(row){
 const target=await one(`SELECT p.id,p.email_notifications_enabled,u.email,u.full_name FROM partners p JOIN users u ON u.id=p.user_id WHERE p.id=$1`,[row.partner_id]);
 if(!target?.email||!target.email_notifications_enabled)return {skip:true};
 const payload=row.payload||{};let subject,textContent;
 if(row.kind==='new_referral'){
  const organizer=await one(`SELECT u.full_name FROM partner_referrals r JOIN users u ON u.id=r.organizer_id WHERE r.partner_id=$1 AND r.organizer_id=$2`,[row.partner_id,payload.organizer_id]);
  if(!organizer)return {skip:true};
  subject='VoteNow Partners — nouveau parrainage / new referral';
  textContent=`Bonjour ${target.full_name||''},\n\nUn nouvel organisateur a rejoint votre réseau : ${organizer.full_name}.\nA new organizer joined your referral network: ${organizer.full_name}.\n\n${env.clientUrl.replace(/\/$/,'')}/dashboard/partners`;
 }else if(row.kind==='campaign_published'){
  const campaign=await one(`SELECT e.title,e.slug FROM events e JOIN partner_referrals r ON r.organizer_id=e.organizer_id WHERE r.partner_id=$1 AND e.id=$2`,[row.partner_id,payload.event_id]);
  if(!campaign)return {skip:true};
  const url=new URL(`/events/${encodeURIComponent(campaign.slug)}`,env.clientUrl).toString();
  subject='VoteNow Partners — campagne publiée / campaign published';
  textContent=`Bonjour ${target.full_name||''},\n\n${campaign.title} est maintenant publique : ${url}\nA campaign in your network is now public: ${url}`;
 }else if(row.kind==='commission_available'){
  const balance=await require('./partnerFinance').balance(row.partner_id);
  if(balance.available<=0)return {skip:true};
  subject='VoteNow Partners — commissions disponibles / commission available';
  textContent=`Bonjour ${target.full_name||''},\n\nVotre solde partenaire disponible est de ${amount(balance.available)}. Les notifications de commission sont regroupées au plus une fois par jour.\nYour available partner balance is ${amount(balance.available)}. Commission notices are coalesced to at most one per day.\n\n${env.clientUrl.replace(/\/$/,'')}/dashboard/partners`;
 }else if(row.kind==='withdrawal_status'){
  const [statusFr,statusEn]=withdrawalStatuses[payload.status]||['mis à jour','updated'],publicId=payload.withdrawal_id||'';
  subject='VoteNow Partners — évolution du retrait / withdrawal update';
  textContent=`Bonjour ${target.full_name||''},\n\nVotre demande de retrait ${publicId} a changé de statut : ${statusFr}. Montant demandé : ${amount(payload.amount_fcfa)}.\nYour withdrawal request ${publicId} changed status: ${statusEn}. Requested amount: ${amount(payload.amount_fcfa)}.\n\n${env.clientUrl.replace(/\/$/,'')}/dashboard/partners`;
 }else return {skip:true};
 return {to:target.email,name:target.full_name,subject,textContent};
}

async function dispatch(){
 if(running||!await ready())return;
 running=true;
 try{
  const rows=await db.transaction(async transaction=>read(`WITH picked AS (
   SELECT id FROM partner_notification_email_outbox WHERE (status='pending' AND next_attempt_at<=clock_timestamp())
    OR (status='claimed' AND claimed_at<clock_timestamp()-interval '5 minutes')
   ORDER BY id LIMIT 20 FOR UPDATE SKIP LOCKED
  ) UPDATE partner_notification_email_outbox o SET status='claimed',claimed_at=clock_timestamp(),attempts=o.attempts+1
   FROM picked p WHERE o.id=p.id RETURNING o.id,o.partner_id,o.kind,o.payload,o.attempts`,[],transaction));
  for(const row of rows){
   try{
    const message=await build(row);
    if(message.skip){await write("UPDATE partner_notification_email_outbox SET status='skipped',claimed_at=NULL WHERE id=$1",[row.id]);continue;}
    await email.sendTransactionalEmail(message.to,{subject:message.subject,textContent:message.textContent},message.name);
    await write("UPDATE partner_notification_email_outbox SET status='sent',sent_at=clock_timestamp(),claimed_at=NULL,last_error_code=NULL WHERE id=$1",[row.id]);
   }catch(error){
    const terminal=Number(row.attempts)>=8;
    await write(`UPDATE partner_notification_email_outbox SET status=$2,claimed_at=NULL,last_error_code=$3,
      next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,30*(2^least(attempts,7))::integer)) WHERE id=$1`,
     [row.id,terminal?'failed':'pending',String(error.response?.status||error.code||'EMAIL_DELIVERY').slice(0,80)]);
    console.error('[partner.email]',{kind:row.kind,status:error.response?.status||null});
   }
  }
 }catch(error){console.error('[partner.email.queue]',{code:error.original?.code||error.code||null});}
 finally{running=false;}
}
const timer=setInterval(()=>dispatch().catch(()=>{}),20000);timer.unref?.();
setTimeout(()=>dispatch().catch(()=>{}),0).unref?.();
module.exports={dispatch,build,ready};
