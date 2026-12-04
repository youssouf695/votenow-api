const db = require('../config/database');

const paymentColumns = new Set([
  'commercial_supplement_amount',
  'commercial_supplement_rate_applied',
  'commercial_pricing_snapshot'
]);

async function inspect(transaction) {
  const [row] = await db.query(`
    WITH present AS (
      SELECT count(*)::int AS column_count FROM pg_attribute
      WHERE attnum>0 AND NOT attisdropped AND (
        (attrelid=to_regclass('events') AND attname IN ('commercial_supplement_rate','commercial_supplement_card_enabled')) OR
        (attrelid=to_regclass('payments') AND attname IN ('commercial_supplement_amount','commercial_supplement_rate_applied','commercial_pricing_snapshot')))
    )
    SELECT present.column_count,
      present.column_count=5
      AND to_regprocedure('vn_guard_campaign_supplement_audit()') IS NOT NULL
      AND to_regprocedure('vn_commercial_pricing_immutable()') IS NOT NULL
      AND to_regprocedure('vn_book_vote()') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('events')
        AND tgname='campaign_supplement_audit_guard' AND tgenabled IN ('O','A'))
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('payments')
        AND tgname='commercial_pricing_immutable' AND tgenabled IN ('O','A'))
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('payments')
        AND tgname='financial_book_vote' AND tgenabled IN ('O','A'))
      AND has_column_privilege(current_user,'events','commercial_supplement_rate','SELECT')
      AND has_column_privilege(current_user,'events','commercial_supplement_card_enabled','UPDATE')
      AND has_column_privilege(current_user,'payments','commercial_supplement_amount','INSERT')
      AND has_column_privilege(current_user,'payments','commercial_supplement_rate_applied','INSERT')
      AND has_column_privilege(current_user,'payments','commercial_pricing_snapshot','INSERT') AS ready
    FROM present
  `, { transaction, type: db.QueryTypes.SELECT, logging: false });
  return { columnCount: Number(row?.column_count || 0), ready: row?.ready === true };
}

async function available(transaction) {
  return (await inspect(transaction)).ready;
}

function paymentFields(model, isAvailable) {
  return Object.keys(model.rawAttributes).filter(name => isAvailable || !paymentColumns.has(name));
}

function state(columnCount, ready) {
  if (columnCount === 0) return 'legacy';
  return columnCount === 5 && ready ? 'ready' : 'incomplete';
}

async function createPayment(model, values, options, isAvailable) {
  return model.create(values, { ...options, fields: paymentFields(model, isAvailable) });
}

function unavailable() {
  return Object.assign(new Error('La configuration du supplément commercial sera disponible après la migration.'), {
    status: 503,
    code: 'COMMERCIAL_SUPPLEMENT_SCHEMA_UNAVAILABLE'
  });
}

module.exports = { inspect, available, paymentFields, state, createPayment, unavailable };
