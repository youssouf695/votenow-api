const db=require('../config/database');
const adjusted=require('./commissionAdjusted');
const fail=(code,status=409)=>Object.assign(new Error(code),{code,status});
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});

const FROZEN='L’argent de cette campagne est gelé le temps de la décision de VoteNow.';
async function ready(transaction){
 const [row]=await read(`SELECT to_regclass('financial_book') IS NOT NULL AND EXISTS(
   SELECT 1 FROM pg_trigger WHERE tgrelid='financial_book'::regclass AND tgname='financial_book_campaign_allocation' AND tgenabled IN ('O','A')
 ) AS ready`,[],transaction);
 return Boolean(row?.ready);
}
async function positions(organizerId,transaction){
 const [owner]=await read(`SELECT balance_fcfa FROM users WHERE id=$1 AND role='organizer' AND is_verified`,[organizerId],transaction);
 if(!owner)throw fail('CAMPAIGN_FUNDS_FORBIDDEN',403);
 const campaigns=await read(`WITH balances AS (
   SELECT right(line->>'account',36) AS event_id,-sum((line->>'amount')::numeric)::bigint AS available
   FROM financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
  WHERE split_part(line->>'account',':',1)='organizer_campaign_available' GROUP BY right(line->>'account',36)
 ) SELECT e.id,e.title,coalesce(b.available,0)::bigint AS available,coalesce(c.funds IN ('frozen','refunding'),false) AS frozen,c.state='deleted' AS deleted
   FROM events e LEFT JOIN balances b ON b.event_id=e.id::text LEFT JOIN campaign_controls c ON c.event_id=e.id
   WHERE e.organizer_id=$1 ORDER BY e.title,e.id`,[organizerId],transaction);
 if(campaigns.some(row=>Number(row.available)<0))throw fail('CAMPAIGN_FUNDS_INCONSISTENT',503);
 const allocated=campaigns.reduce((sum,row)=>sum+Number(row.available),0);
 const global=Number(owner.balance_fcfa)-allocated;
 if(global<0)throw fail('CAMPAIGN_FUNDS_INCONSISTENT',503);
 // L'argent d'une campagne désactivée reste compté dans le solde mais ne peut plus sortir.
 const [held]=await read('SELECT vn_frozen_unallocated($1) AS amount',[organizerId],transaction);
 const frozenGlobal=Math.min(global,Number(held.amount));
 const list=campaigns.map(({deleted,...row})=>({...row,available:row.frozen?0:Number(row.available),frozen_amount:row.frozen?Number(row.available):0,deleted:Boolean(deleted)}));
 const debt=await require('./organizerDebts').outstanding(organizerId,transaction);
 return {global:global-frozenGlobal,debt,frozen_total:frozenGlobal+list.reduce((sum,row)=>sum+row.frozen_amount,0),
  campaign_isolation_ready:await ready(transaction),
  campaigns:list.filter(row=>!row.deleted||row.available>0).map(({deleted,...row})=>row)};
}
async function available(organizerId,eventId,transaction){
 const state=await positions(organizerId,transaction);
 if(state.debt)throw Object.assign(fail('ORGANIZER_DEBT',409),{message:'Vos gains règlent d’abord le remboursement des votants d’une campagne.'});
 if(!eventId)return state.global;
 const campaign=state.campaigns.find(row=>row.id===eventId);
 if(!campaign)throw fail('CAMPAIGN_FUNDS_NOT_FOUND',404);
 if(campaign.frozen)throw Object.assign(fail('CAMPAIGN_FUNDS_FROZEN',409),{message:FROZEN});
 return campaign.available;
}
// Argent d'une campagne encore chez VoteNow. Les gains antérieurs à l'isolation sont dans le solde global :
// on ne compte que ce que ce solde peut réellement couvrir.
async function campaignMoney(eventId,transaction){
 const [row]=await read(`WITH paid AS (
   SELECT coalesce(sum(p.amount_fcfa),0)::bigint AS paid,coalesce(sum(p.commission_amount),0)::bigint AS commission,coalesce(sum(p.net_to_organizer),0)::bigint AS net,
    count(*)::int AS payments,coalesce(sum(p.net_to_organizer) FILTER(WHERE NOT EXISTS(
     SELECT 1 FROM financial_book b WHERE b.kind='campaign_allocation' AND b.source_id=p.id)
     AND NOT EXISTS(SELECT 1 FROM campaign_refund_items i WHERE i.payment_id=p.id)),0)::bigint AS unallocated
   FROM payments p WHERE p.event_id=$1 AND p.status='success'
  ), lines AS (
   SELECT line->>'account' AS account,-sum((line->>'amount')::numeric)::bigint AS available
   FROM financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
   WHERE line->>'account' IN (SELECT 'organizer_campaign_available:'||s.id FROM events s JOIN events e ON e.organizer_id=s.organizer_id WHERE e.id=$1) GROUP BY 1
  ) SELECT paid.*,${adjusted('$1')}::bigint AS adjusted,(SELECT coalesce(sum(d.amount_fcfa-d.paid_fcfa),0) FROM organizer_debts d WHERE d.event_id=$1 AND d.kind='commission')::bigint AS commission_due,(SELECT count(*)::int FROM payments WHERE event_id=$1 AND status='pending') AS pending,
   coalesce((SELECT available FROM lines WHERE account='organizer_campaign_available:'||$1::text),0) AS isolated,
   u.balance_fcfa-coalesce((SELECT sum(available) FROM lines),0) AS global
  FROM paid,events e JOIN users u ON u.id=e.organizer_id WHERE e.id=$1`,[eventId],transaction);
 const money=Object.fromEntries(Object.entries(row).map(([key,value])=>[key,Number(value)]));
 const shared=Math.max(0,Math.min(money.global,money.unallocated)),remaining=money.isolated+shared;
 const net=money.net-money.adjusted;
 return {paid:money.paid,commission:money.commission+money.adjusted,net,payments:money.payments,pending:money.pending,
  isolated:money.isolated,shared,remaining,withdrawn:Math.max(0,net+money.commission_due-remaining)};
}
module.exports={ready,positions,available,campaignMoney};
