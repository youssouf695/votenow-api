const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function fixture({ balance = 10000, verified = true } = {}) {
  const withdrawals = new Map();
  const challenges = new Set();
  let challengeSequence = 0;
  let available = balance;
  let reserved = 0;
  const user = { id: 'organizer', email: 'test@example.invalid', is_verified: true,
    get balance_fcfa() { return available; } };
  const beneficiary = { id: 'beneficiary', user_id: user.id, method: 'mtn_momo',
    phone: '237699000000', full_name: 'Test recipient', deleted_at: null,
    verified_at: verified ? new Date('2026-01-01T00:00:00Z') : null };
  const quote = amount => ({ policy: 'recipient_pays_v2', fee: 100, net: amount - 100 });
  const fail = (message, status = 409) => Object.assign(new Error(message), { status });
  const db = { transaction: async callback => callback({ LOCK: { UPDATE: 'UPDATE' } }) };
  const deps = {
    '../models': {
      User: { findByPk: async () => user },
      WithdrawalBeneficiary: { findOne: async ({ where }) => where.id === beneficiary.id ? beneficiary : null },
      Withdrawal: {
        findOne: async ({ where }) => withdrawals.get(where.request_key) || null,
        create: async data => {
          const row = { ...data, id: `withdrawal-${withdrawals.size + 1}`,
            toJSON() { const { toJSON, ...value } = this; return value; } };
          withdrawals.set(data.request_key, row);
          return row;
        },
      },
      Event: {}, KpayOperation: {},
    },
    '../config/database': db,
    'express-validator': { validationResult: () => ({ isEmpty: () => true }) },
    'sequelize': { Op: { in: Symbol('in') } },
    '../services/withdrawalReview': { policy: async () => ({ automatic: true, threshold_fcfa: 6000, email_notifications: false }),
      mode: (settings, amount) => settings.automatic && amount < settings.threshold_fcfa ? 'automatic' : 'manual',
      route: async (settings, amount) => ({ mode: settings.automatic && amount < settings.threshold_fcfa ? 'automatic' : 'manual', routing: null }),
      preview: async (settings, amount) => ({ mode: settings.automatic && amount < settings.threshold_fcfa ? 'automatic' : 'manual', routing: null }),
      recordRouting: async () => {} },
    '../services/sponsoredPayout': { POLICY: 'votenow_pays_v1', quote: async amount => quote(amount),
      limits: async () => ({ minimum: 500, maximum: 100000 }) },
    '../services/withdrawalJournal': { postWithdrawal: async (row, kind) => {
      if (kind === 'reserve') {
        if (available < row.amount_fcfa) throw fail('Solde insuffisant');
        available -= row.amount_fcfa;
        reserved += row.amount_fcfa;
      }
      return available;
    } },
    '../services/withdrawalAuthorization': {
      issue: async () => { const id = `otp-${++challengeSequence}`; challenges.add(id); return { id, code: '123456' }; },
      attempt: async () => true, sendChallenge: async () => {}, discard: async () => {},
      consume: async id => { if (!challenges.delete(id)) throw fail('OTP invalide', 400); },
    },
    '../services/campaignFunds': { available: async () => available, ready: async () => true },
    '../templates/transactionalEmail': { emailLanguage: () => 'fr' },
    '../services/kpayAmounts': { integer: Number, normalizePhone: value => value },
    '../services/withdrawalScope': require('../src/services/withdrawalScope'),
    '../services/securityMonitoring': { record: async () => {} },
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/controllers/withdrawalController.js'), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, console, Date, Number,
    require: name => Object.hasOwn(deps, name) ? deps[name] : require(name) });
  const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; },
    set() { return this; }, json(body) { this.body = body; return this; } });
  const request = (amount, authorization_id) => ({ user: { id: user.id }, body: {
    amount, beneficiary_id: beneficiary.id, authorization_id,
    expected_fee: 100, expected_net: amount - 100, expected_policy: 'recipient_pays_v2', otp_code: '123456',
  } });
  return { controller: module.exports, request, response, state: () => ({ available, reserved, withdrawals }), beneficiary };
}

test('two independent withdrawals reserve gross amounts and keep their own references', async () => {
  const f = fixture();
  const firstOtp = f.response();
  await f.controller.requestWithdrawalOtp(f.request(4000), firstOtp);
  assert.equal(firstOtp.statusCode, 200);
  const first = f.response();
  await f.controller.requestWithdrawal(f.request(4000, firstOtp.body.authorization_id), first);
  assert.equal(first.statusCode, 201);
  assert.equal(first.body.withdrawal.processing_mode, 'automatic');
  const secondOtp = f.response();
  await f.controller.requestWithdrawalOtp(f.request(5000), secondOtp);
  assert.equal(secondOtp.statusCode, 200);
  const second = f.response();
  await f.controller.requestWithdrawal(f.request(5000, secondOtp.body.authorization_id), second);
  assert.equal(second.statusCode, 201);
  assert.notEqual(first.body.withdrawal.id, second.body.withdrawal.id);
  assert.equal(f.state().available, 1000);
  assert.equal(f.state().reserved, 9000);
  const replay = f.response();
  await f.controller.requestWithdrawal(f.request(5000, secondOtp.body.authorization_id), replay);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.withdrawal.id, second.body.withdrawal.id);
  assert.equal(f.state().reserved, 9000);
});

test('remaining balance, verified beneficiary, OTP and review threshold still gate each request', async () => {
  const f = fixture({ balance: 7000 });
  const otp = f.response();
  await f.controller.requestWithdrawalOtp(f.request(6000), otp);
  const invalid = f.response();
  await f.controller.requestWithdrawal(f.request(6000, 'unknown-otp'), invalid);
  assert.equal(invalid.statusCode, 400);
  const first = f.response();
  await f.controller.requestWithdrawal(f.request(6000, otp.body.authorization_id), first);
  assert.equal(first.statusCode, 201);
  assert.equal(first.body.withdrawal.processing_mode, 'manual');
  const insufficient = f.response();
  await f.controller.requestWithdrawalOtp(f.request(2000), insufficient);
  assert.equal(insufficient.statusCode, 409);
  assert.equal(f.state().available, 1000);
  const unverified = fixture({ verified: false });
  const refused = unverified.response();
  await unverified.controller.requestWithdrawalOtp(unverified.request(2000), refused);
  assert.equal(refused.statusCode, 400);
});
