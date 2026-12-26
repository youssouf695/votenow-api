// Santé du système : contrôles lus en base, sans appel aux prestataires, et journal des actions sensibles.
const {read,number,owed}=require('./votenowEarnings');
const {notPlatform}=require('./withdrawalScope');
const {permitted}=require('./platformEarnings');
const BLOCKED="('RECONCILIATION','AWAITING_DETAILS','UNKNOWN')";
const STALE_HOURS=72,STUCK_MINUTES=30;
const fail=(message,status=400)=>Object.assign(new Error(message),{status});

async function providers(){
 return read(`SELECT a.id,a.provider_code AS provider,b.total,b.observed_at,
   coalesce(b.observed_at<now()-make_interval(hours=>$1),true) AS stale,
   EXISTS(SELECT 1 FROM provider_capabilities c LEFT JOIN provider_runtime_health h ON h.capability_id=c.id
    WHERE c.account_id=a.id AND c.direction='deposit' AND c.enabled AND p.enabled AND coalesce(h.suspended_until<=now(),true)) AS answering,
   (SELECT max(o.updated_at) FROM kpay_operations o WHERE o.environment='production' AND o.status='COMPLETED'
     AND coalesce(o.pricing_snapshot#>>'{provider_selection,provider_code}','kpay')=a.provider_code) AS last_success
  FROM provider_accounts a JOIN payment_providers p ON p.code=a.provider_code
  LEFT JOIN provider_balance_observations b ON b.account_id=a.id
  WHERE a.environment='production' AND a.enabled ORDER BY a.provider_code`,[STALE_HOURS]);
}
// rouge : de l'argent manque ou aucun prestataire ne répond ; orange : un point à vérifier ; vert : normal.
async function status(){
 const [counts]=await read(`SELECT
   (SELECT count(*) FROM kpay_operations WHERE environment='production' AND kind IN ('DEPOSIT','WALLET_TOPUP') AND status IN ${BLOCKED}) AS blocked,
   (SELECT coalesce(sum(expected_amount),0) FROM kpay_operations WHERE environment='production' AND kind IN ('DEPOSIT','WALLET_TOPUP') AND status IN ${BLOCKED}) AS blocked_amount,
   (SELECT count(*) FROM withdrawals w WHERE ${stuck}) AS stuck,
   (SELECT coalesce(sum(amount_fcfa),0) FROM withdrawals w WHERE ${stuck}) AS stuck_amount,
   (SELECT count(*) FROM security_alerts WHERE status='pending') AS security,
   (SELECT extract(epoch FROM max(created_at))::bigint FROM kpay_operations WHERE environment='production' AND kind IN ('DEPOSIT','WALLET_TOPUP') AND status IN ${BLOCKED}) AS blocked_mark,
   (SELECT extract(epoch FROM max(created_at))::bigint FROM withdrawals w WHERE ${stuck}) AS stuck_mark,
   (SELECT sum(id*1000+occurrence_count)::bigint FROM security_alerts WHERE status='pending') AS security_mark`);
 const {blocked,blocked_amount,stuck:late,stuck_amount,security,blocked_mark,stuck_mark,security_mark}=number(counts);
 const accounts=await providers(),debts=await owed();
 const known=accounts.filter(row=>row.total!==null),held=known.reduce((sum,row)=>sum+Number(row.total),0);
 const complete=accounts.length>0&&known.length===accounts.length,gap=Math.max(0,debts.total-held);
 // mark change à chaque nouvel événement : une alerte déjà vue redevient alors nouvelle.
 const checks=[
  {code:'blocked_payments',tone:blocked?'warning':'success',count:blocked,amount:blocked_amount,mark:blocked_mark},
  {code:'coverage',tone:!gap?'success':complete?'danger':'warning',held,owed:debts.total,gap,complete,mark:Math.ceil(gap/10000)},
  {code:'stuck_withdrawals',tone:late?'warning':'success',count:late,amount:stuck_amount,mark:stuck_mark},
  {code:'security_alerts',tone:security?'warning':'success',count:security,mark:security_mark},
 ];
 if(!accounts.some(row=>row.answering))checks.push({code:'no_provider',tone:'danger'});
 for(const row of accounts){
  checks.push({code:'provider_answer',provider:row.provider,tone:row.answering?'success':'warning',at:row.last_success});
  if(row.stale)checks.push({code:'provider_balance',provider:row.provider,account_id:row.id,tone:'warning',at:row.observed_at});
 }
 const order={danger:0,warning:1,success:2};
 checks.sort((a,b)=>order[a.tone]-order[b.tone]);
 return {level:checks[0].tone,to_check:checks.filter(row=>row.tone!=='success').length,checks,
  accounts:accounts.map(row=>row.id),checked_at:new Date().toISOString()};
}
const stuck=`${notPlatform('w')} AND w.status='processing' AND coalesce(w.processing_attempted_at,w.updated_at)<now()-interval '${STUCK_MINUTES} minutes'`;

const CATEGORIES=['money','settings','accounts'];
const NAMES={person:id=>`(SELECT full_name FROM users WHERE id=${id})`,campaign:id=>`(SELECT title FROM events WHERE id=${id})`};
const holder=`coalesce((SELECT full_name FROM users WHERE id=w.organizer_id),'')`;
// Toutes les traces déjà tenues par VoteNow, réunies sans en recopier aucune.
const journalSql=`WITH entries AS (
 SELECT CASE WHEN a.action IN ('CAMPAIGN_FUNDS_RELEASED','CAMPAIGN_REFUND_STARTED','CAMPAIGN_REFUND_RETRIED','CAMPAIGN_REFUND_MARKED') OR a.entity_type IN ('vote','topup','withdrawal') THEN 'money'
   WHEN a.entity_type IN ('account','campaign') THEN 'accounts' ELSE 'settings' END AS category,
  a.action,a.actor_name AS actor,a.reason,a.created_at,
  jsonb_strip_nulls(jsonb_build_object('old_rate',a.details->'old_rate','new_rate',a.details->'new_rate','message',a.details->'message')) AS details,
  CASE WHEN a.entity_type IN ('account','organizer_commission') THEN ${NAMES.person('a.entity_id')}
   WHEN a.entity_type LIKE 'campaign%' THEN ${NAMES.campaign('a.entity_id')} END AS subject,NULL::bigint AS amount
  FROM transaction_admin_actions a WHERE a.action NOT LIKE '%NOOP'
 UNION ALL SELECT 'money','WITHDRAWAL_'||upper(d.decision),${NAMES.person('d.actor_id')},d.reason,d.decided_at,'{}',${holder},w.amount_fcfa
  FROM withdrawal_review_decisions d JOIN withdrawals w ON w.id=d.withdrawal_id WHERE d.actor_id IS NOT NULL AND ${notPlatform('w')}
 UNION ALL SELECT 'money','WITHDRAWAL_'||upper(d.action),${NAMES.person('d.actor_id')},d.reason,d.created_at,'{}',${holder},w.amount_fcfa
  FROM withdrawal_admin_audit d JOIN withdrawals w ON w.id=d.withdrawal_id WHERE ${notPlatform('w')}
 UNION ALL SELECT 'accounts','ALERT_'||upper(s.action),${NAMES.person('s.actor_id')},s.reason,s.created_at,'{}',${NAMES.person('l.user_id')},NULL
  FROM security_alert_events s JOIN security_alerts l ON l.id=s.alert_id
 UNION ALL SELECT 'accounts','PARTNER_'||upper(p.action),${NAMES.person('p.actor_id')},p.reason,p.created_at,'{}',
   (SELECT u.full_name FROM partners x JOIN users u ON u.id=x.user_id WHERE x.id=p.partner_id),NULL FROM partner_admin_events p
 UNION ALL SELECT 'accounts','CARD_'||upper(e.action),u.full_name,e.reason,e.created_at,'{}',(SELECT full_name FROM users WHERE id=z.user_id),NULL
  FROM wallet_card_events e JOIN users u ON u.id=e.actor_id AND u.role='admin' JOIN wallet_cards k ON k.id=e.card_id
  JOIN wallet_accounts z ON z.id=k.wallet_id AND z.user_id<>e.actor_id
 UNION ALL SELECT 'settings','SECURITY_POLICY_CHANGED',${NAMES.person('s.actor_id')},NULL,s.created_at,'{}',NULL,NULL FROM security_policy_events s
 UNION ALL SELECT 'settings','CARD_POLICY_CHANGED',${NAMES.person('s.actor_id')},NULL,s.created_at,'{}',NULL,NULL FROM wallet_card_policy_events s
 UNION ALL SELECT 'settings','CONTRACT_POLICY_CHANGED',${NAMES.person('s.actor_id')},NULL,s.created_at,'{}',NULL,NULL FROM organizer_contract_settings_audit s
 UNION ALL SELECT 'settings','PARTNER_PROGRAM_CHANGED',${NAMES.person('s.changed_by')},s.reason,s.created_at,'{}',NULL,NULL
  FROM partner_program_policy_versions s WHERE s.changed_by IS NOT NULL
 UNION ALL SELECT 'money','EARNINGS_'||upper(g.kind),${NAMES.person('g.actor_id')},g.reason,g.created_at,'{}',NULL,g.amount_fcfa
  FROM platform_earnings_entries g WHERE $1::boolean AND g.actor_id IS NOT NULL
)`;
async function journal(user,input={}){
 const category=input.category||null,page=Number(input.page||1),limit=20;
 if(category&&!CATEGORIES.includes(category))throw fail('Filtre invalide.');
 if(!Number.isInteger(page)||page<1||page>10000)throw fail('Page invalide.');
 const rows=await read(`${journalSql} SELECT * FROM entries WHERE $2::text IS NULL OR category=$2 ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
  [await permitted(user.id),category,limit+1,(page-1)*limit]);
 return {items:rows.slice(0,limit).map(row=>({...row,amount:row.amount===null?null:Number(row.amount)})),has_more:rows.length>limit,page};
}
module.exports={status,journal};
