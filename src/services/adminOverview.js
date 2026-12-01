const db=require('../config/database');

const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;

async function overview({from,to}){
  if(!validDate(from)||!validDate(to)||from>to) throw Object.assign(new Error('Période invalide.'),{status:400});
  const bind=[from,to],options={bind,type:db.QueryTypes.SELECT,logging:false};
  const [operations,balances]=await Promise.all([
    db.query(`
      WITH period AS (SELECT $1::date::timestamp AT TIME ZONE 'UTC' AS start_at,
        ($2::date+1)::timestamp AT TIME ZONE 'UTC' AS end_at)
      SELECT
       (SELECT count(*) FROM users,period WHERE created_at>=start_at AND created_at<end_at) AS new_users,
       (SELECT count(*) FROM users,period WHERE role='organizer' AND created_at>=start_at AND created_at<end_at) AS new_organizers,
       (SELECT count(*) FROM events,period WHERE created_at>=start_at AND created_at<end_at) AS new_campaigns,
       (SELECT count(*) FROM users) AS users,
       (SELECT count(*) FROM users WHERE role='organizer') AS organizers,
       (SELECT count(*) FROM events WHERE status='active' AND archived_at IS NULL) AS active_campaigns,
       (SELECT count(*) FROM events WHERE status='closed') AS closed_campaigns,
       (SELECT coalesce(sum(quantity),0) FROM votes,period WHERE created_at>=start_at AND created_at<end_at) AS votes,
       (SELECT count(*) FROM withdrawals WHERE status='pending' AND processing_mode IS DISTINCT FROM 'automatic') AS pending_withdrawals,
       (SELECT coalesce(sum(amount_fcfa),0) FROM withdrawals WHERE status='pending' AND processing_mode IS DISTINCT FROM 'automatic') AS pending_amount,
       (SELECT count(*) FROM kpay_operations WHERE status IN ('RECONCILIATION','AWAITING_DETAILS','UNKNOWN')) AS review
    `,options),
    db.query(`
      WITH period_book AS (
        SELECT kind,nominal_fcfa,lines FROM financial_book
        WHERE recorded_at>=($1::date::timestamp AT TIME ZONE 'UTC')
          AND recorded_at<(($2::date+1)::timestamp AT TIME ZONE 'UTC')
      )
      SELECT coalesce(-sum(line.amount) FILTER(WHERE line.account='commercial_commission'),0) AS commission,
       coalesce(-sum(line.amount) FILTER(WHERE line.account='payment_fee'),0) AS fees,
       coalesce(sum(line.amount) FILTER(WHERE line.account='collection_cost'),0) AS collection_cost,
       coalesce(sum(line.amount) FILTER(WHERE line.account='payout_cost'),0) AS payout_cost,
       coalesce(-sum(line.amount) FILTER(WHERE b.kind IN ('mobile_vote','card_vote')
         AND line.account LIKE 'organizer_available:%'),0) AS organizer_net,
       (SELECT min(recorded_at) FROM financial_book) AS coverage_since,
       (SELECT coalesce(sum(nominal_fcfa),0) FROM period_book WHERE kind IN ('mobile_vote','card_vote')) AS collected
      FROM period_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) AS line(account text,amount numeric)
    `,options)
  ]);
  return {activity:{...operations[0],claims:await require('./financialClaims').interventionCount()},book:balances[0]};
}

module.exports={overview};
