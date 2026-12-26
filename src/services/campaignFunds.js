const db=require('../config/database');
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
 return {global:global-frozenGlobal,frozen_total:frozenGlobal+list.reduce((sum,row)=>sum+row.frozen_amount,0),
  campaign_isolation_ready:await ready(transaction),
  campaigns:list.filter(row=>!row.deleted||row.available>0).map(({deleted,...row})=>row)};
}
async function available(organizerId,eventId,transaction){
 const state=await positions(organizerId,transaction);
 if(!eventId)return state.global;
 const campaign=state.campaigns.find(row=>row.id===eventId);
 if(!campaign)throw fail('CAMPAIGN_FUNDS_NOT_FOUND',404);
 if(campaign.frozen)throw Object.assign(fail('CAMPAIGN_FUNDS_FROZEN',409),{message:FROZEN});
 return campaign.available;
}
module.exports={ready,positions,available};
