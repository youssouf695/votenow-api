const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function fixture(){
  let policy = { automatic: true, threshold_fcfa: 800, email_notifications: false,
    cumulative_enabled: true, cumulative_threshold_fcfa: 1000, cumulative_window_minutes: 1440 };
  const audit = [];
  let cumulativeSql;
  const db = { QueryTypes: { SELECT: 'SELECT' }, query: async (sql, { bind }) => {
    if (sql.startsWith('SELECT automatic')) return [policy];
    if (sql.includes('sum(w.amount_fcfa)')) { cumulativeSql = sql; return [{ total: '700' }]; }
    if (sql.startsWith('INSERT INTO withdrawal_review_routing')) { audit.push(bind); return []; }
    if (sql.startsWith('UPDATE withdrawal_review_policy')) {
      const [automatic, threshold_fcfa, email_notifications, cumulative_enabled,
        cumulative_threshold_fcfa, cumulative_window_minutes] = bind;
      policy = { automatic, threshold_fcfa, email_notifications, cumulative_enabled,
        cumulative_threshold_fcfa, cumulative_window_minutes };
      return [policy];
    }
    throw new Error(`Unexpected query: ${sql}`);
  } };
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/withdrawalReview.js'), 'utf8');
  vm.runInNewContext(source, { module, exports: module.exports, require: name => {
    if (name === '../config/database') return db;
    if (name === './withdrawalScope') return require('../src/services/withdrawalScope');
    throw new Error(`Unexpected dependency: ${name}`);
  } });
  return { review: module.exports, transaction: {}, audit, getSql: () => cumulativeSql, getPolicy: () => policy };
}

test('inclusive cumulative limit routes to manual review and records the reason', async () => {
  const f = fixture();
  const below = await f.review.route(f.getPolicy(), 299, 'organizer', f.transaction);
  assert.equal(below.mode, 'automatic');
  const atLimit = await f.review.route(f.getPolicy(), 300, 'organizer', f.transaction);
  assert.equal(atLimit.mode, 'manual');
  assert.equal(atLimit.routing.reason, 'cumulative_limit');
  assert.equal(atLimit.routing.after, '1000');
  assert.match(f.getSql(), /w\.organizer_id=\$1/);
  assert.match(f.getSql(), /requested_at>=clock_timestamp\(\)/);
  assert.doesNotMatch(f.getSql(), /w\.status/);
  await f.review.recordRouting('withdrawal', atLimit.routing, f.transaction);
  assert.equal(f.audit.length, 1);
  assert.equal(f.audit[0][0], 'withdrawal');
  assert.equal(f.audit[0][4], '1000');
});

test('disabled protection and individual threshold keep their existing modes', async () => {
  const f = fixture();
  assert.equal((await f.review.route({ ...f.getPolicy(), cumulative_enabled: false }, 300, 'organizer', f.transaction)).mode, 'automatic');
  assert.equal((await f.review.route(f.getPolicy(), 800, 'organizer', f.transaction)).mode, 'manual');
  assert.throws(() => f.review.route(f.getPolicy(), 300, 'organizer'), /Transaction de retrait requise/);
});

test('configuration requires a limit before activation and preserves the 24-hour default', async () => {
  const f = fixture();
  await assert.rejects(() => f.review.configure({ cumulative_enabled: true, cumulative_threshold_fcfa: null }), error => error.status === 400);
  assert.equal(f.getPolicy().cumulative_threshold_fcfa, 1000);
  const updated = await f.review.configure({ cumulative_enabled: false, cumulative_window_minutes: 1440 });
  assert.equal(updated.cumulative_enabled, false);
  assert.equal(updated.cumulative_window_minutes, 1440);
});
