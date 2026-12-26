const {randomUUID} = require('node:crypto');
const sponsored = require('./sponsoredPayout');
const db = require('../config/database');
const {isPlatform} = require('./withdrawalScope');
const {FinancialJournalEntry, FinancialJournalLine} = require('../models/FinancialJournal');

async function accountId(organizerId, kind, transaction) {
  const replacements = {id: randomUUID(), organizerId, kind};
  // Account definitions are immutable. A concurrent insert can only create the same account.
  await db.query(`
    INSERT INTO financial_accounts(id, organizer_id, kind, currency, book)
    VALUES (:id, :organizerId, :kind, 'XAF', 'organizer_current')
    ON CONFLICT (organizer_id, kind, currency, book) DO NOTHING
  `, {replacements, transaction});
  const [[account]] = await db.query(`
    SELECT id FROM financial_accounts WHERE organizer_id = :organizerId
      AND kind = :kind AND currency = 'XAF' AND book = 'organizer_current'
  `, {replacements, transaction});
  return account.id;
}

async function postWithdrawal(withdrawal, kind, source, transaction, operationId = null, feeKindOverride = null) {
  if (!transaction) throw new Error('Transaction financière requise');
  const {id, organizer_id: organizerId, amount_fcfa: amount} = withdrawal;
  const meta=await db.query(`SELECT to_jsonb(w)->>'partner_id' AS partner_id FROM withdrawals w WHERE w.id=:id`,{replacements:{id},transaction,type:db.QueryTypes.SELECT,logging:false});
  const partnerId=withdrawal.partner_id||meta[0]?.partner_id;
  if (partnerId) {
    const db=require('../config/database');
    const {PartnerCommissionEntry}=require('../models');
    if(kind==='reserve'){
      await db.query('SELECT id FROM partners WHERE id=:id FOR UPDATE',{replacements:{id:partnerId},transaction});
      const balance=await require('./partnerBalance').balance(partnerId,transaction);
      if(BigInt(balance.available)<BigInt(amount))throw Object.assign(new Error('Solde partenaire disponible insuffisant.'),{status:409,code:'PARTNER_BALANCE_INSUFFICIENT'});
    }
    await PartnerCommissionEntry.create({partner_id:partnerId,kind,payment_id:null,withdrawal_id:id,
      amount_fcfa:amount,operation_id:operationId,provider_code:kind==='settle'&&source!=='admin_manual_settlement'?withdrawal.pricing_snapshot?.provider_selection?.provider_code:null,
      provider_account_id:kind==='settle'&&source!=='admin_manual_settlement'?withdrawal.pricing_snapshot?.provider_selection?.account_id:null},{transaction});
    if(withdrawal.fee_policy===sponsored.POLICY)await sponsored.postFee(withdrawal,feeKindOverride||kind,transaction,operationId);
    return null;
  }
  if (await isPlatform(id,transaction)) {
    await require('./platformEarnings').postEntry(withdrawal,kind,transaction,operationId);
    await sponsored.postFee(withdrawal,feeKindOverride||kind,transaction,operationId);
    return null;
  }
  const isReservation = kind === 'reserve';
  let debit = 'available';
  let credit = 'reserved';
  if (!isReservation) {
    const reservation = await FinancialJournalEntry.findOne({
      attributes: ['id'], where: {withdrawal_id: id, kind: 'reserve'}, transaction
    });
    // PostgreSQL checks the persisted coverage date before accepting this counterpart.
    debit = reservation ? 'reserved' : 'pre_coverage';
    credit = kind === 'release' ? 'available' : 'provider_clearing';
  }

  let newBalance;
  if (kind !== 'settle') {
    const delta = isReservation ? -amount : amount;
    const [[updated]] = await db.query(`
      WITH updated AS (
        UPDATE users SET balance_fcfa = balance_fcfa + :delta, updated_at = now()
        WHERE id = :organizerId AND balance_fcfa IS NOT NULL
          AND (:delta > 0 OR balance_fcfa >= :amount)
        RETURNING balance_fcfa
      ) SELECT balance_fcfa FROM updated
    `, {replacements: {delta, organizerId, amount}, transaction});
    if (!updated) throw Object.assign(new Error('Solde organisateur indisponible.'), {status: 409});
    newBalance = updated.balance_fcfa;
  }

  // Stable order for account creation across withdrawals of the same organizer.
  const accounts = {};
  for (const side of [debit, credit].sort()) accounts[side] = await accountId(organizerId, side, transaction);
  const entryId = randomUUID();
  await FinancialJournalEntry.create({
    id: entryId, withdrawal_id: id, kind, source, operation_id: operationId, idempotency_key: `${id}:${kind}`
  }, {transaction});
  await FinancialJournalLine.bulkCreate([
    {entry_id: entryId, side: 'debit', account_id: accounts[debit], amount_fcfa: amount},
    {entry_id: entryId, side: 'credit', account_id: accounts[credit], amount_fcfa: amount}
  ], {transaction});
  if (withdrawal.fee_policy === sponsored.POLICY) await sponsored.postFee(withdrawal, feeKindOverride||kind, transaction, operationId);
  return newBalance;
}

module.exports = {postWithdrawal};
