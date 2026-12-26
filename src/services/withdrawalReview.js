const db=require('../config/database');
const {organizerSql,notPlatform}=require('./withdrawalScope');
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async (...args)=>(await read(...args))[0];
const fail=(message,status)=>Object.assign(new Error(message),{status});

const policy=transaction=>one(`SELECT automatic,threshold_fcfa,email_notifications,cumulative_enabled,cumulative_threshold_fcfa,cumulative_window_minutes FROM withdrawal_review_policy WHERE singleton${transaction?' FOR SHARE':''}`,[],transaction);
const mode=(settings,amount)=>!settings.automatic||(settings.threshold_fcfa!==null&&amount>=settings.threshold_fcfa)?'manual':'automatic';
async function cumulative(settings,amount,organizerId,transaction){
 if(mode(settings,amount)==='manual'||!settings.cumulative_enabled||settings.cumulative_threshold_fcfa===null)return {mode:mode(settings,amount),routing:null};
 const row=await one(`SELECT coalesce(sum(w.amount_fcfa),0)::bigint AS total FROM withdrawals w
  WHERE w.organizer_id=$1 AND ${organizerSql('w')}
   AND w.requested_at>=clock_timestamp()-($2::integer * interval '1 minute')`,
  [organizerId,settings.cumulative_window_minutes],transaction);
 const before=BigInt(row?.total||0),after=before+BigInt(amount),limit=BigInt(settings.cumulative_threshold_fcfa);
 return after>=limit?{mode:'manual',routing:{reason:'cumulative_limit',before:before.toString(),after:after.toString(),
  limit:limit.toString(),window_minutes:settings.cumulative_window_minutes}}:{mode:'automatic',routing:null};
}
function route(settings,amount,organizerId,transaction){
 if(!transaction)throw new Error('Transaction de retrait requise pour le calcul cumulatif');
 return cumulative(settings,amount,organizerId,transaction);
}
const preview=(settings,amount,organizerId)=>cumulative(settings,amount,organizerId,null);
const recordRouting=(withdrawalId,routing,transaction)=>routing?read(`INSERT INTO withdrawal_review_routing
 (withdrawal_id,reason,cumulative_before_fcfa,cumulative_after_fcfa,limit_fcfa,window_minutes)
 VALUES($1,$2,$3,$4,$5,$6)`,[withdrawalId,routing.reason,routing.before,routing.after,routing.limit,routing.window_minutes],transaction):null;
async function routing(ids){
 if(!ids.length)return new Map();
 const rows=await read('SELECT * FROM withdrawal_review_routing WHERE withdrawal_id=ANY($1::uuid[])',[ids]);
 return new Map(rows.map(row=>[row.withdrawal_id,row]));
}
async function configure(input){
 const current=await policy();
 const {automatic,threshold_fcfa,email_notifications,cumulative_enabled,cumulative_threshold_fcfa,cumulative_window_minutes}={...current,...input};
 if(typeof automatic!=='boolean'||typeof email_notifications!=='boolean'||
    typeof cumulative_enabled!=='boolean'||
    (threshold_fcfa!==null&&(!Number.isInteger(threshold_fcfa)||threshold_fcfa<1||threshold_fcfa>2147483647))||
    (cumulative_threshold_fcfa!==null&&(!Number.isInteger(cumulative_threshold_fcfa)||cumulative_threshold_fcfa<1||cumulative_threshold_fcfa>2147483647))||
    !Number.isInteger(cumulative_window_minutes)||cumulative_window_minutes<1||cumulative_window_minutes>43200||
    (cumulative_enabled&&cumulative_threshold_fcfa===null))
  throw fail('Paramètres de validation invalides.',400);
 return one(`UPDATE withdrawal_review_policy SET automatic=$1,threshold_fcfa=$2,email_notifications=$3,
  cumulative_enabled=$4,cumulative_threshold_fcfa=$5,cumulative_window_minutes=$6 WHERE singleton
  RETURNING automatic,threshold_fcfa,email_notifications,cumulative_enabled,cumulative_threshold_fcfa,cumulative_window_minutes`,
  [automatic,threshold_fcfa,email_notifications,cumulative_enabled,cumulative_threshold_fcfa,cumulative_window_minutes]);
}
const record=(id,actor,action,reason,transaction)=>read(`INSERT INTO withdrawal_review_decisions(withdrawal_id,actor_id,decision,reason)
 VALUES($1,$2,$3,$4)`,[id,actor,action,reason||null],transaction);
const enqueue=(id,transaction)=>read(`INSERT INTO withdrawal_review_notifications(withdrawal_id,recipient_id)
 SELECT $1,u.id FROM users u LEFT JOIN user_restrictions r ON r.user_id=u.id
 WHERE u.role='admin' AND NOT coalesce(r.suspended,false)
  AND EXISTS(SELECT 1 FROM withdrawals w WHERE w.id=$1 AND ${notPlatform('w')}) ON CONFLICT DO NOTHING`,[id],transaction);
async function decisions(ids,admin=false){
 if(!ids.length)return new Map();
 const rows=await read(`SELECT d.withdrawal_id,d.decision,d.reason,d.decided_at,
  CASE WHEN $2 THEN u.full_name END AS actor_name FROM withdrawal_review_decisions d
  JOIN users u ON u.id=d.actor_id WHERE d.withdrawal_id=ANY($1::uuid[]) ORDER BY d.decided_at,d.decision`,[ids,admin]);
 const result=new Map();
 for(const {withdrawal_id,...decision} of rows){
  result.set(withdrawal_id,{...decision,history:[...(result.get(withdrawal_id)?.history||[]),decision]});
 }
 return result;
}
async function notify(){
 const jobs=await read(`WITH picked AS (
   SELECT withdrawal_id,recipient_id FROM withdrawal_review_notifications WHERE status='pending'
   ORDER BY withdrawal_id,recipient_id LIMIT 20 FOR UPDATE SKIP LOCKED
  ), claimed AS (
   UPDATE withdrawal_review_notifications n SET status='claimed' FROM picked p
   WHERE n.withdrawal_id=p.withdrawal_id AND n.recipient_id=p.recipient_id RETURNING n.*
  )
  SELECT c.withdrawal_id,c.recipient_id,u.email,w.amount_fcfa,
    (w.status='processing' AND w.technical_block_code IN ('PAYOUT_TREASURY_INSUFFICIENT','PAYOUT_FEE_COVERAGE_INSUFFICIENT')) AS technical_block,
    (w.status='pending' OR
    (w.status='processing' AND EXISTS(SELECT 1 FROM kpay_operations o WHERE o.kind='PAYOUT' AND o.domain_id=w.id
       AND o.status='CREATED' AND o.error_code IN ('PAYOUT_TREASURY_INSUFFICIENT','PAYOUT_FEE_COVERAGE_INSUFFICIENT')))) AND u.role='admin'
    AND NOT coalesce(r.suspended,false) AS eligible
  FROM claimed c JOIN users u ON u.id=c.recipient_id JOIN withdrawals w ON w.id=c.withdrawal_id
  LEFT JOIN user_restrictions r ON r.user_id=u.id`);
 for(const job of jobs){
  let status='skipped';
  if(job.eligible){
   const amount=Number(job.amount_fcfa).toLocaleString('fr-FR');
   try{
    await require('./email').sendTransactionalEmail(job.email,job.technical_block?{
     subject:'VoteNow — retrait en attente de financement / Withdrawal awaiting funding',
     textContent:`Un retrait automatique de ${amount} FCFA est réservé, mais attend une trésorerie prestataire ou une couverture de frais suffisante. Aucun transfert n’a été lancé. Consultez Administration > Retraits pour le motif et reprenez-le lorsque les conditions sont réunies.\n\nAn automatic ${amount} FCFA withdrawal is reserved but awaits provider liquidity or sufficient fee coverage. No transfer has been sent. Review Administration > Withdrawals and resume it when conditions are met.\n\nVoteNow`
    }:{subject:'VoteNow — retrait à valider / Withdrawal awaiting approval',
     textContent:`Une demande de ${amount} FCFA attend votre décision dans Administration > Retraits.\n\nA ${amount} FCFA withdrawal awaits your decision in Administration > Withdrawals.\n\nVoteNow`});
    status='sent';
   }catch{status='failed';}
  }
  await read('UPDATE withdrawal_review_notifications SET status=$3 WHERE withdrawal_id=$1 AND recipient_id=$2',
   [job.withdrawal_id,job.recipient_id,status]);
 }
}
module.exports={policy,mode,route,preview,recordRouting,routing,configure,record,enqueue,decisions,notify};
