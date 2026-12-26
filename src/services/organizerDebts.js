const {randomUUID}=require('node:crypto');
const db=require('../config/database');
const q=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one=async(...args)=>(await q(...args))[0];
// Dettes de remboursement : elles passent avant tout retrait et se règlent sur toutes les campagnes de l'organisateur.
const REFUND=['refund','refund_fee'];
const receivable=owner=>`organizer_debt:${owner}`;

const book=(kind,source,lines,transaction,{operation=null,provider=null,account=null}={})=>
 q('SELECT vn_book_post($1,$2,$3,$4,$5,0,$6::jsonb)',[kind,source,operation,provider,account,JSON.stringify(lines)],transaction);

const record=({organizer,event,kind,amount},transaction)=>one(`INSERT INTO organizer_debts(id,organizer_id,event_id,kind,amount_fcfa) VALUES($1,$2,$3,$4,$5)
 ON CONFLICT(event_id,kind) DO UPDATE SET amount_fcfa=organizer_debts.amount_fcfa+excluded.amount_fcfa,updated_at=clock_timestamp() RETURNING *`,
 [randomUUID(),organizer,event,kind,amount],transaction);

// Reste à payer pour des votants : tant qu'il existe, rien ne sort du solde.
async function outstanding(organizer,transaction){
 const row=await one('SELECT coalesce(sum(amount_fcfa-paid_fcfa),0)::bigint AS due FROM organizer_debts WHERE organizer_id=$1 AND kind=ANY($2) AND paid_fcfa<amount_fcfa',[organizer,REFUND],transaction);
 return Number(row.due);
}
const campaignsOf=(organizer,transaction)=>q(`SELECT e.id,coalesce(-sum((line->>'amount')::numeric),0)::bigint AS available,coalesce(max(c.funds),'free') AS funds
 FROM events e LEFT JOIN campaign_controls c ON c.event_id=e.id
 LEFT JOIN (financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line) ON line->>'account'='organizer_campaign_available:'||e.id::text
 WHERE e.organizer_id=$1 GROUP BY e.id ORDER BY e.id`,[organizer],transaction);

// Retire l'argent du solde et du compte qui le détient : la campagne, ou le solde commun si event est nul.
async function take(organizer,event,amount,transaction){
 if(!await one('UPDATE users SET balance_fcfa=balance_fcfa-$2,updated_at=now() WHERE id=$1 AND balance_fcfa>=$2 RETURNING id',[organizer,amount],transaction))
  throw Object.assign(new Error('Solde organisateur indisponible.'),{status:409});
 return event?`organizer_campaign_available:${event}`:`organizer_available:${organizer}`;
}

// Règle les dettes avec ce qui est disponible. Une dette de commission ne touche que sa propre campagne.
async function collect(organizer){
 return db.transaction(async transaction=>{
  const owner=await one('SELECT balance_fcfa FROM users WHERE id=$1 FOR UPDATE',[organizer],transaction);
  const debts=await q(`SELECT * FROM organizer_debts WHERE organizer_id=$1 AND paid_fcfa<amount_fcfa
   ORDER BY array_position(ARRAY['refund','refund_fee','commission'],kind),created_at FOR UPDATE`,[organizer],transaction);
  if(!owner||!debts.length)return 0;
  const campaigns=(await campaignsOf(organizer,transaction)).map(row=>({...row,available:Number(row.available)}));
  const [{free}]=await q('SELECT vn_unfrozen_global($1) AS free',[organizer],transaction);
  const common={id:null,available:Math.max(0,Number(free)),funds:'free'};
  const usable=row=>!['frozen','refunding'].includes(row.funds);
  let left=Number(owner.balance_fcfa),total=0;
  for(const debt of debts){
   const own=campaigns.find(row=>row.id===debt.event_id),refund=REFUND.includes(debt.kind);
   const sources=refund?[own,common,...campaigns.filter(row=>row!==own&&usable(row))]:usable(own)||own.funds==='refunding'?[own]:[]; // votants déjà servis : le reste règle la commission
   let due=Number(debt.amount_fcfa)-Number(debt.paid_fcfa);
   for(const source of sources){
    const amount=Math.min(due,left,Math.max(0,source.available));
    if(amount<=0)continue;
    const id=randomUUID(),from=await take(organizer,source.id,amount,transaction);
    await q('INSERT INTO organizer_debt_payments(id,debt_id,event_id,amount_fcfa) VALUES($1,$2,$3,$4)',[id,debt.id,source.id,amount],transaction);
    await q('UPDATE organizer_debts SET paid_fcfa=paid_fcfa+$2,updated_at=clock_timestamp() WHERE id=$1',[debt.id,amount],transaction);
    await book('organizer_debt_payment',id,{[from]:amount,[debt.kind==='refund_fee'?'refund_fee_recovery':receivable(organizer)]:-amount},transaction);
    source.available-=amount;left-=amount;due-=amount;total+=amount;
   }
  }
  return total;
 });
}
async function collectAll(){
 for(const {organizer_id} of await q('SELECT DISTINCT organizer_id FROM organizer_debts WHERE paid_fcfa<amount_fcfa'))
  await collect(organizer_id).catch(error=>console.warn('[organizer.debt]',error.code||error.message));
}
module.exports={record,outstanding,collect,collectAll,take,book,receivable,campaignsOf,q,one};
