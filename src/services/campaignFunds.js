const db=require('../config/database');
const fail=(code,status=409)=>Object.assign(new Error(code),{code,status});
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});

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
 ) SELECT e.id,e.title,coalesce(b.available,0)::bigint AS available
   FROM events e LEFT JOIN balances b ON b.event_id=e.id::text
   WHERE e.organizer_id=$1 ORDER BY e.title,e.id`,[organizerId],transaction);
 if(campaigns.some(row=>Number(row.available)<0))throw fail('CAMPAIGN_FUNDS_INCONSISTENT',503);
 const allocated=campaigns.reduce((sum,row)=>sum+Number(row.available),0);
 const global=Number(owner.balance_fcfa)-allocated;
 if(global<0)throw fail('CAMPAIGN_FUNDS_INCONSISTENT',503);
 return {global,campaign_isolation_ready:await ready(transaction),campaigns:campaigns.map(row=>({...row,available:Number(row.available)}))};
}
async function available(organizerId,eventId,transaction){
 const state=await positions(organizerId,transaction);
 if(!eventId)return state.global;
 const campaign=state.campaigns.find(row=>row.id===eventId);
 if(!campaign)throw fail('CAMPAIGN_FUNDS_NOT_FOUND',404);
 return campaign.available;
}
module.exports={ready,positions,available};
