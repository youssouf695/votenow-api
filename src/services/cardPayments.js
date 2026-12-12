const db = require('../config/database');
const card = require('./walletCard');
const secrets = require('./cardSecrets');
const wallet = require('./wallet');
const campaignFunds = require('./campaignFunds');
const {WalletEntry} = require('../models/Wallet');
const {isIP} = require('node:net');
const security=require('./securityMonitoring');

const failure = (code,status=400) => Object.assign(new Error(code),{code,status});
const read = (sql,bind=[],transaction) => db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const one = async (...args) => (await read(...args))[0];
let dummyHash;

async function authorize(input,user,ip) {
  await card.requireReady();
  if (typeof input.pin!=='string'||!/^\d{4}$/.test(input.pin)) throw failure('CARD_PIN_INVALID');
  const number = typeof input.card_number==='string' && input.card_number.length<=24
    ? input.card_number.replace(/ /g,'') : '';
  const lookup = /^\d{16}$/.test(number) ? secrets.lookup(number) : null;
  const match = await one(`SELECT c.id,c.pin_hash,c.pin_length,c.version,c.status,u.id AS user_id,(u.is_verified AND NOT coalesce(r.suspended,false)) AS is_verified
    FROM wallet_cards c JOIN wallet_accounts w ON w.id=c.wallet_id JOIN users u ON u.id=w.user_id
    LEFT JOIN user_restrictions r ON r.user_id=u.id
    WHERE ($1::uuid IS NOT NULL AND u.id=$1) OR ($1::uuid IS NULL AND c.number_lookup=$2)`,[user?.id||null,lookup]);
  const settings = await card.policy();
  const limited = match && await card.count(match.user_id,'pin',settings.pin_window_seconds)>settings.pin_attempts;
  const hash = match && !limited ? match.pin_hash : await (dummyHash ||= secrets.hashPin('000000'));
  if (!await secrets.verifyPin(hash,input.pin) || limited || !match?.is_verified || match.status!=='active' || match.pin_length!==4) {
    security.record('pin_failure',{userId:match?.user_id||user?.id||null,ip,route:'vote/card'}).catch(()=>{});
    throw failure('CARD_AUTH_FAILED',400);
  }
  return match;
}

async function vote(input,ip,user) {
  const match = await authorize(input,user,ip);
  return wallet.spend(user||{id:match.user_id,is_verified:true},input,isIP(ip)?ip:null,match);
}

async function transferState(user) {
  const owner = await one(`SELECT u.balance_fcfa,w.balance_fcfa AS card_balance
    FROM users u JOIN wallet_accounts w ON w.user_id=u.id
    WHERE u.id=$1 AND u.role='organizer' AND u.is_verified`,[user.id]);
  if (!owner) throw failure('CARD_TRANSFER_FORBIDDEN',403);
  const settings = await card.policy();
  const isolation=await campaignFunds.ready();
  const funds=await campaignFunds.positions(user.id);
  const history = isolation
    ? await read(`SELECT t.amount,t.event_id,e.title AS campaign_title,t.created_at FROM wallet_internal_transfers t
      LEFT JOIN events e ON e.id=t.event_id WHERE t.organizer_id=$1 ORDER BY t.created_at DESC LIMIT 20`,[user.id])
    : await read(`SELECT amount,NULL::uuid AS event_id,NULL::text AS campaign_title,created_at
      FROM wallet_internal_transfers WHERE organizer_id=$1 ORDER BY created_at DESC LIMIT 20`,[user.id]);
  return {available:funds.global,card_balance:owner.card_balance,campaigns:funds.campaigns,min:settings.transfer_min,max:settings.transfer_max,history};
}

async function transfer(user,input) {
  const reference = wallet.uuid(input.request_id);
  const amount = input.amount;
  const eventId=input.event_id==null||input.event_id===''?null:wallet.uuid(input.event_id);
  if (!Number.isSafeInteger(amount)||amount<1||input.confirmed!==true) throw failure('CARD_TRANSFER_INVALID');
  return db.transaction(async transaction => {
    const account = await wallet.account(user,transaction);
    const owner = await one("SELECT balance_fcfa FROM users WHERE id=$1 AND role='organizer' AND is_verified FOR UPDATE",[user.id],transaction);
    if (!owner) throw failure('CARD_TRANSFER_FORBIDDEN',403);
    const isolation=await campaignFunds.ready(transaction);
    if(eventId&&!isolation)throw failure('CAMPAIGN_FUNDS_UNAVAILABLE',503);
    const prior = isolation
      ? await one('SELECT organizer_id,amount,event_id,created_at FROM wallet_internal_transfers WHERE id=$1',[reference],transaction)
      : await one('SELECT organizer_id,amount,NULL::uuid AS event_id,created_at FROM wallet_internal_transfers WHERE id=$1',[reference],transaction);
    if (prior) {
      if (prior.organizer_id!==user.id || prior.amount!==amount || (prior.event_id||null)!==eventId) throw failure('CARD_TRANSFER_CONFLICT',409);
      return {amount,created_at:prior.created_at};
    }
    const [settings,book] = await Promise.all([
      card.policy(transaction),
      one(`SELECT EXISTS (SELECT FROM pg_trigger
        WHERE tgrelid='wallet_entries'::regclass AND tgname='financial_book_card_transfer'
          AND tgenabled IN ('O','A')) AS ready`,[],transaction)
    ]);
    if (!book.ready) throw failure('CARD_UNAVAILABLE',503);
    const available=await campaignFunds.available(user.id,eventId,transaction);
    if (amount<settings.transfer_min || amount>settings.transfer_max || amount>available || Number(account.balance_fcfa)+amount>2147483647)
      throw failure('CARD_TRANSFER_INVALID',422);
    const receipt = eventId
      ? await one(`INSERT INTO wallet_internal_transfers(id,organizer_id,wallet_id,amount,event_id)
        VALUES($1,$2,$3,$4,$5) RETURNING amount,event_id,created_at`,[reference,user.id,account.id,amount,eventId],transaction)
      : await one(`INSERT INTO wallet_internal_transfers(id,organizer_id,wallet_id,amount)
        VALUES($1,$2,$3,$4) RETURNING amount,created_at`,[reference,user.id,account.id,amount],transaction);
    await WalletEntry.create({wallet_id:account.id,amount_delta:amount,balance_after:0,
      source_kind:'internal_transfer',source_id:reference},{transaction});
    return receipt;
  });
}

module.exports = {vote,transfer,transferState};
