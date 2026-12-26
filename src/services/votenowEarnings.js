const db=require('../config/database');
const {notPlatform}=require('./withdrawalScope');
const read=(sql,bind=[],transaction)=>db.query(sql,{bind,transaction,type:db.QueryTypes.SELECT,logging:false});
const number=row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,value===null?null:Number(value)]));

// Colonnes de la part de VoteNow, calculées sur les lignes du grand livre (débit positif, crédit négatif).
// La commission est brute : la part des partenaires, déjà débitée de ce compte au grand livre, est retirée une seule fois dans result().
const SHARE_COLUMNS=`
  coalesce(-sum(line.amount) FILTER(WHERE line.account='commercial_commission' AND b.kind<>'partner_commission_accrual'),0) AS commission,
  coalesce(-sum(line.amount) FILTER(WHERE line.account='commercial_supplement'),0) AS supplement,
  coalesce(-sum(line.amount) FILTER(WHERE line.account='payment_fee'),0) AS payment_fees,
  coalesce(sum(line.amount) FILTER(WHERE line.account='collection_cost'),0) AS collection_cost,
  coalesce(sum(line.amount) FILTER(WHERE line.account='payout_cost' AND EXISTS(
    SELECT 1 FROM jsonb_to_recordset(b.lines) AS other(account text,amount numeric)
    WHERE other.account='provider_outflow')),0)
   +coalesce(sum(line.amount) FILTER(WHERE line.account='refund_fee_recovery'),0) AS payout_cost`;
const LINES='financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) AS line(account text,amount numeric)';

// Ce qui reste à VoteNow après les frais des prestataires et la part des partenaires.
function result(share,partners){
  const gross=share.commission+share.supplement+share.payment_fees;
  const costs=share.collection_cost+share.payout_cost;
  return {...share,gross,costs,partners,net:gross-costs-partners};
}

// L'argent des autres : organisateurs, partenaires, porteurs de VoteNow Card et votants à rembourser.
async function owed(transaction){
  const [row]=await read(`SELECT
    (SELECT coalesce(sum(balance_fcfa),0) FROM users WHERE balance_fcfa>0) AS organizers,
    (SELECT coalesce(sum(amount_fcfa),0) FROM withdrawals w WHERE status IN ('pending','processing') AND ${notPlatform('w')}) AS withdrawals,
    (SELECT coalesce(sum(CASE kind WHEN 'accrual' THEN amount_fcfa WHEN 'release' THEN amount_fcfa WHEN 'reserve' THEN -amount_fcfa ELSE 0 END),0)
      FROM partner_commission_entries) AS partners,
    (SELECT coalesce(sum(balance_fcfa),0) FROM wallet_accounts) AS cards,
    (SELECT coalesce(sum(amount_fcfa),0) FROM campaign_refund_items WHERE returned_at IS NULL) AS refunds`,[],transaction);
  const amounts=number(row);
  return {...amounts,total:amounts.organizers+amounts.withdrawals+amounts.partners+amounts.cards+amounts.refunds};
}

module.exports={SHARE_COLUMNS,LINES,read,number,result,owed};
