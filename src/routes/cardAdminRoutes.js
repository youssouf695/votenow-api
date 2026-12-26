const router = require('express').Router();
const db = require('../config/database');
const card = require('../services/walletCard');
const {uuid} = require('../services/wallet');
const {run} = require('./walletCardRoutes');
const read = (sql,bind=[],transaction) => db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const page = value => Math.min(100000,Math.max(1,parseInt(value,10)||1));
const invalid = () => Object.assign(new Error('CARD_INVALID_POLICY'),{code:'CARD_INVALID_POLICY',status:400});
const fields = ['pin_attempts','pin_window_seconds','otp_attempts','transfer_min','transfer_max'];

router.get('/',run(async req => {
  const term = String(req.query.q||'').trim().slice(0,150);
  const status = ['active','holder_blocked','admin_blocked'].includes(req.query.status)?req.query.status:null;
  const current = page(req.query.page);
  const rows = await read(`SELECT c.public_ref,c.number_suffix AS last_four,c.status,u.full_name,u.email,w.balance_fcfa
    FROM wallet_cards c JOIN wallet_accounts w ON w.id=c.wallet_id JOIN users u ON u.id=w.user_id
    WHERE ($1='' OR strpos(lower(concat_ws(' ',u.full_name,u.email,c.number_suffix)),lower($1))>0)
      AND ($2::text IS NULL OR c.status=$2)
    ORDER BY c.created_at DESC,c.public_ref LIMIT 21 OFFSET $3`,[term,status,(current-1)*20]);
  const [summary] = await read(`SELECT count(*)::int AS cards,count(*) FILTER(WHERE c.status<>'active')::int AS blocked,
    coalesce(sum(w.balance_fcfa),0)::text AS balance_fcfa FROM wallet_cards c JOIN wallet_accounts w ON w.id=c.wallet_id`,[]);
  return {cards:rows.slice(0,20),has_more:rows.length>20,summary,policy:await card.policy()};
}));

router.patch('/policy',run(async req => {
  const values = fields.map(field=>req.body?.[field]);
  const [pin,window,otp,min,max] = values;
  if (!values.every(Number.isSafeInteger)||pin<1||pin>50||window<60||window>86400||
    otp<1||otp>50||min<1||max<min||max>2147483647) throw invalid();
  return db.transaction(async transaction=>{
    const [previous] = await read(`SELECT ${fields.join(',')} FROM wallet_card_policy WHERE singleton FOR UPDATE`,[],transaction);
    const [next] = await read(`UPDATE wallet_card_policy SET ${fields.map((field,i)=>field+'=$'+(i+1)).join(',')}
      WHERE singleton RETURNING ${fields.join(',')}`,values,transaction);
    await read('INSERT INTO wallet_card_policy_events(actor_id,previous,next) VALUES($1,$2,$3)',[req.user.id,JSON.stringify(previous),JSON.stringify(next)],transaction);
    return next;
  });
}));

router.get('/:reference/history',run(async req => {
  const ref = uuid(req.params.reference);
  const offset = (page(req.query.page)-1)*20;
  const [entries,actions] = await Promise.all([
    read(`SELECT e.source_kind,e.amount_delta,e.balance_after,e.created_at FROM wallet_entries e
      JOIN wallet_cards c ON c.wallet_id=e.wallet_id WHERE c.public_ref=$1
      ORDER BY e.created_at DESC,e.id DESC LIMIT 21 OFFSET $2`,[ref,offset]),
    read(`SELECT a.action,a.reason,a.created_at FROM wallet_card_events a JOIN wallet_cards c ON c.id=a.card_id
      WHERE c.public_ref=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT 21 OFFSET $2`,[ref,offset])
  ]);
  return {entries:entries.slice(0,20),actions:actions.slice(0,20),has_more:entries.length>20||actions.length>20};
}));

router.post('/:reference/status',run(async req => {
  const [holder] = await read(`SELECT w.user_id FROM wallet_cards c JOIN wallet_accounts w ON w.id=c.wallet_id
    WHERE c.public_ref=$1`,[uuid(req.params.reference)]);
  if (!holder) throw Object.assign(new Error('CARD_NOT_FOUND'),{code:'CARD_NOT_FOUND',status:404});
  return card.admin(req.user.id,holder.user_id,req.body?.action,req.body?.reason);
}));

module.exports = router;
