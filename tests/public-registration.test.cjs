const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const jwt = require('jsonwebtoken');
const source = fs.readFileSync(require.resolve('../src/controllers/registrationController'), 'utf8');

for (const [name, extra, referral] of [
  ['sans rôle', {}, null],
  ['ancien votant', { account_type: 'voter', referral_code_from_link: 'ABC' }, 'link'],
  ['ancien organisateur', { account_type: 'organizer', referral_code_explicit: 'ABC' }, 'code'],
  ['rôle manipulé', { role: 'admin', account_type: 'admin' }, null],
  ['accord WhatsApp décoché', { allow_whatsapp_contact: false }, null],
]) test('inscription publique avec OTP : ' + name, async () => {
  let pending, sent, created, attached, validated, consent;
  const secret = 'test'.repeat(10);
  const dependencies = {
    'node:crypto': require('node:crypto'), sequelize: require('sequelize'), jsonwebtoken: jwt,
    bcryptjs: { hash: async () => 'hashed' },
    '../config/env': { jwt: { secret, expire: '1h' } },
    '../config/database': { query: async () => {}, transaction: run => run({ LOCK: { UPDATE: true } }) },
    '../models': { User: { findOne: async () => null, create: async data => (created = { id: 1, ...data }) } },
    '../models/Wallet': { PendingRegistration: {
      upsert: async data => { pending = { ...data, increment() { this.attempts++; }, destroy() { pending = null; } }; },
      findOne: async () => pending,
    } },
    '../services/email': { sendVerificationEmail: async (_, code) => { sent = code; } },
    '../templates/transactionalEmail': { emailLanguage: () => 'fr' },
    '../services/partnerProgram': {
      cleanCode: value => value, validateRegistrationCode: value => { validated = value; },
      attachReferral: (id, code, source) => { attached = [id, code, source]; },
    },
    '../services/adminUserOutreach': { saveRegistrationPreference(id, allowed) { consent = allowed; }, recordSignup() {} },
  };
  const controller = {};
  vm.runInNewContext(source, { exports: controller, require: key => dependencies[key], Buffer });
  const res = { status(value) { this.code = value; return this; }, json(value) { this.body = value; } };
  const email = 'test@example.org';
  await controller.send({ body: { email, full_name: 'Test User', phone: '123456789', password: 'test-only', ...extra } }, res);
  assert.equal(pending.data.role, 'organizer');
  assert.match(sent, /^\d{6}$/);
  assert.equal(validated, referral ? 'ABC' : undefined);
  await controller.verify({ body: { email, code: '000000' } }, res);
  assert.equal(res.code, 400);
  assert.equal(pending.attempts, 1);
  assert.equal(created, undefined);
  if (extra.account_type) pending.data.role = extra.account_type;
  await controller.verify({ body: { email, code: sent, role: 'admin' } }, res);
  assert.equal(res.code, 201);
  assert.equal(created.role, 'organizer');
  assert.equal(res.body.user.role, 'organizer');
  assert.equal(jwt.verify(res.body.token, secret).role, 'organizer');
  assert.deepEqual(attached, referral ? [1, 'ABC', referral] : undefined);
  assert.equal(pending, null);
  assert.equal(consent, extra.allow_whatsapp_contact ?? true);
});
