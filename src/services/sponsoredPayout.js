const db = require('../config/database');

const POLICY = 'votenow_pays_v1';
const enabled = () => process.env.WITHDRAWAL_VOTENOW_PAYS_ENABLED === 'true';
const unavailable = () => Object.assign(new Error('Les retraits sans frais sont temporairement indisponibles.'), { status: 503 });
const changed = () => Object.assign(new Error('Les conditions de transfert ont changé. Aucun transfert lancé.'), { status: 409 });

async function requireAccounting() {
  const [[row]] = await db.query(`
    SELECT to_regclass('financial_accounts') IS NOT NULL
      AND to_regclass('financial_journal_entries') IS NOT NULL
      AND to_regclass('financial_journal_lines') IS NOT NULL
      AND to_regprocedure('vn_financial_coverage_start()') IS NOT NULL
      AND to_regclass('payout_fee_funding') IS NOT NULL
      AND to_regclass('payout_fee_reservations') IS NOT NULL
      AND to_regclass('financial_book') IS NOT NULL
      AND to_regclass('financial_funding_evidence') IS NOT NULL AS ready
  `);
  if (!row?.ready) throw unavailable();
}

async function quote(amount, rail, capabilityId, phone) {
  if (!enabled()) throw unavailable();
  await requireAccounting();
  const manager=require('./paymentProviders/manager');
  const route = await manager.select({
    environment: require('./paymentProviders/runtime').environment(),direction:'payout',amount,rail,capabilityId,
    phone,exactNet:true,accept:async (choice)=>{
      try{
        if(!capabilityId)await checkFunding({...choice,provider_fee:choice.fee});
        await checkTreasury(choice);
        return true;
      }catch(error){if(error.status===503)return false;throw error;}
    }
  });
  const result = { ...route, amount, net: amount, fee: 0, provider_fee: route.fee,
    ...(route.net_contract==='merchant_pays_fee_v1'?{cash_required:route.cash_required}:{}), policy: POLICY };
  return result;
}

function matches(withdrawal, quote) {
  const original = withdrawal.pricing_snapshot;
  return original?.policy === POLICY && quote?.policy === POLICY &&
    withdrawal.fee_fcfa === 0 && withdrawal.net_fcfa === withdrawal.amount_fcfa &&
    quote.amount === withdrawal.amount_fcfa && quote.net === withdrawal.net_fcfa && quote.fee === 0 &&
    ['gross_less_fee_v1','merchant_pays_fee_v1'].includes(quote.net_contract) && Boolean(quote.network && quote.provider_selection?.account_id) &&
    Number.isSafeInteger(quote.provider_fee) && quote.provider_fee >= 0 &&
    (quote.net_contract==='merchant_pays_fee_v1'
      ? quote.gross===quote.net&&quote.cash_required===quote.net+quote.provider_fee&&quote.payout_amount_mode==='recipient_net'&&quote.provider_fee_estimate===true
      : quote.gross === quote.net + quote.provider_fee) &&
    ['amount', 'net', 'fee', 'gross', 'cash_required', 'provider_fee', 'provider_fee_estimate', 'network', 'environment', 'net_contract','payout_amount_mode']
      .every(key => quote[key] === original[key]) &&
    ['provider_code', 'account_id', 'account_key', 'capability_id', 'tariff_id', 'rail', 'direction', 'amount']
      .every(key => quote.provider_selection?.[key] === original.provider_selection?.[key]) &&
    ['source', 'rate_units', 'fixed_fee', 'min_fee', 'max_fee', 'rounding']
      .every(key => quote.tariff_terms?.[key] === original.tariff_terms?.[key]);
}

async function revalidate(withdrawal) {
  const frozen = withdrawal.pricing_snapshot;
  const capability = frozen?.provider_selection?.capability_id;
  if (!capability || !matches(withdrawal, frozen)) throw changed();
  const current = await quote(withdrawal.amount_fcfa, withdrawal.method, capability, withdrawal.destination_phone);
  if (!matches(withdrawal, current)) throw changed();
  return frozen;
}

async function checkFunding(quote, transaction) {
  const account = quote.provider_selection.account_id;
  // Serialize all new reservations for this merchant account. The fee pool is
  // derived from reconciled ledger entries; it is never written as invented funding.
  if (transaction) await db.query('SELECT id FROM provider_accounts WHERE id=:account FOR UPDATE',
    {replacements:{account},transaction});
  const [position] = await fundingPositions(transaction,account);
  if (!position || BigInt(position.remaining) < BigInt(quote.provider_fee)) throw unavailable();
}

async function fundingPositions(transaction, accountId=null) {
  const [rows] = await db.query(`
    WITH accounts AS (
      SELECT a.id,a.provider_code,a.account_key,coalesce(f.funded_fcfa,0) AS funded
      FROM provider_accounts a LEFT JOIN payout_fee_funding f ON f.account_id=a.id
      WHERE a.environment='production' AND (:account IS NULL OR a.id=CAST(:account AS uuid))
    ), fee_entries AS (
      SELECT b.provider_account_id AS account_id,b.operation_id,
        coalesce(-sum(l.amount) FILTER(WHERE l.account='payment_fee'),0) AS collected
      FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) l(account text,amount numeric)
      WHERE b.kind IN ('mobile_vote','card_topup') AND b.provider_account_id IS NOT NULL
        AND (:account IS NULL OR b.provider_account_id=CAST(:account AS uuid))
      GROUP BY b.provider_account_id,b.operation_id
    ), collection_costs AS (
      SELECT b.provider_account_id AS account_id,b.operation_id,
        coalesce(sum(l.amount) FILTER(WHERE l.account='collection_cost'),0) AS cost
      FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) l(account text,amount numeric)
      WHERE b.kind='collection_settlement' AND b.provider_account_id IS NOT NULL
        AND (:account IS NULL OR b.provider_account_id=CAST(:account AS uuid))
      GROUP BY b.provider_account_id,b.operation_id
    ), settled_collections AS (
      SELECT f.account_id,sum(f.collected) AS collected_fees,sum(c.cost) AS collection_costs
      FROM fee_entries f JOIN collection_costs c USING(account_id,operation_id)
      GROUP BY f.account_id
    ), payout_costs AS (
      SELECT b.provider_account_id AS account_id,
        coalesce(sum(l.amount) FILTER(WHERE l.account='payout_cost'),0) AS actual_payout_costs
      FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) l(account text,amount numeric)
      WHERE b.kind='payout_cost' AND b.provider_account_id IS NOT NULL
        AND (:account IS NULL OR b.provider_account_id=CAST(:account AS uuid))
        AND EXISTS (SELECT 1 FROM jsonb_to_recordset(b.lines) x(account text,amount numeric)
          WHERE x.account='provider_outflow')
      GROUP BY b.provider_account_id
    ), allocations AS (
      SELECT r.account_id,
        coalesce(sum(r.fee_fcfa) FILTER(WHERE r.state='reserved'),0) AS reserved,
        coalesce(sum(r.fee_fcfa) FILTER(WHERE r.state='settled' AND NOT (
          (o.status='COMPLETED' AND o.provider_fee IS NOT NULL AND o.provider_net IS NOT NULL)
          OR EXISTS(SELECT 1 FROM financial_settlement_evidence e WHERE e.operation_id=r.operation_id)
          OR EXISTS(SELECT 1 FROM financial_book p WHERE p.kind='payout_cost' AND p.operation_id=r.operation_id
            AND p.provider_account_id=r.account_id))),0) AS unresolved_settled
      FROM payout_fee_reservations r LEFT JOIN kpay_operations o ON o.id=r.operation_id
      WHERE :account IS NULL OR r.account_id=CAST(:account AS uuid)
      GROUP BY r.account_id
    )
    SELECT a.id,a.provider_code,a.account_key,a.funded,
      coalesce(s.collected_fees,0) AS collected_fees,
      coalesce(s.collection_costs,0) AS collection_costs,
      coalesce(p.actual_payout_costs,0) AS payout_costs,
      coalesce(x.reserved,0) AS reserved,coalesce(x.unresolved_settled,0) AS unresolved_settled,
      floor(greatest(0,coalesce(s.collected_fees,0)-coalesce(s.collection_costs,0)-coalesce(p.actual_payout_costs,0))) AS fee_residual,
      greatest(0,a.funded+floor(greatest(0,coalesce(s.collected_fees,0)-coalesce(s.collection_costs,0)-coalesce(p.actual_payout_costs,0)))
        -coalesce(x.reserved,0)-coalesce(x.unresolved_settled,0)) AS remaining
    FROM accounts a LEFT JOIN settled_collections s ON s.account_id=a.id
    LEFT JOIN payout_costs p ON p.account_id=a.id LEFT JOIN allocations x ON x.account_id=a.id
    ORDER BY a.provider_code,a.account_key
  `,{replacements:{account:accountId},transaction,logging:false});
  return rows;
}

async function checkTreasury(quote,operationId=null) {
  const selection=quote.provider_selection;
  let observed;
  try {observed=await require('./paymentProviders/manager').accountBalance(selection.account_id);}
  catch {throw unavailable();}
  const available=observed?.total;
  const [[pending]]=await db.query(`SELECT coalesce(sum(coalesce(nullif(pricing_snapshot->>'cash_required','')::numeric,expected_amount)),0) AS total FROM kpay_operations
    WHERE kind='PAYOUT' AND status IN ('CREATED','INITIATING','PENDING','UNKNOWN','AWAITING_DETAILS','RECONCILIATION')
      AND pricing_snapshot#>>'{provider_selection,account_id}'=:account
      AND (:exclude IS NULL OR id<>CAST(:exclude AS uuid))
      `,{
    replacements:{account:selection.account_id,exclude:operationId}
  });
  const required=quote.cash_required??quote.gross;
  if(available==null||Number(available)-Number(pending.total)<required)throw unavailable();
}

async function assertReserved(withdrawal, transaction) {
  const [[record]] = await db.query(`
    SELECT 1 FROM payout_fee_reservations
    WHERE withdrawal_id = :id AND account_id = :account AND fee_fcfa = :fee AND state = 'reserved'
  `, { replacements: {
    id: withdrawal.id, account: withdrawal.pricing_snapshot.provider_selection.account_id,
    fee: withdrawal.pricing_snapshot.provider_fee,
  }, transaction });
  if (!record) throw unavailable();
}

async function postFee(withdrawal, kind, transaction, operationId) {
  const quote = withdrawal.pricing_snapshot;
  if (!matches(withdrawal, quote)) throw changed();
  const replacements = { id: withdrawal.id, account: quote.provider_selection.account_id, fee: quote.provider_fee, operationId };
  if (kind === 'reserve') {
    await checkFunding(quote, transaction);
    await db.query(`INSERT INTO payout_fee_reservations(withdrawal_id,account_id,fee_fcfa,state)
      VALUES (:id,:account,:fee,'reserved')`, { replacements, transaction });
    return;
  }
  const [[closed]] = await db.query(`WITH closed AS (
    UPDATE payout_fee_reservations SET state = :state, operation_id = :operationId, closed_at = now()
    WHERE withdrawal_id = :id AND account_id = :account AND fee_fcfa = :fee AND state = 'reserved'
    RETURNING withdrawal_id
  ) SELECT * FROM closed`, {
    replacements: { ...replacements, state: kind === 'settle' ? 'settled' : 'released' }, transaction,
  });
  if (!closed) throw changed();
}

module.exports = { POLICY, enabled, quote, checkTreasury, matches, revalidate, checkFunding, fundingPositions, assertReserved, postFee, changed };
