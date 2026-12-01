const db = require('../src/config/database');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const migrateIdentity = require('./migrate-wallet-card');

async function migrate(transaction) {
  const query = async sql => (await db.query(sql,{transaction,logging:false}))[0];
  await query("SET LOCAL lock_timeout='4s'");
  await migrateIdentity(query);
  const [state] = await query(`SELECT to_regclass('wallet_card_policy') IS NOT NULL AS complete,
   EXISTS (SELECT FROM pg_trigger WHERE tgrelid='wallet_entries'::regclass
     AND tgname='financial_book_topup' AND tgenabled IN ('O','A')) AS book`);
  if (!state.book) throw new Error('Grand livre inactif');
  if (!state.complete) await query(readFileSync(join(__dirname,'card-completion.sql'),'utf8'));
}
if (!process.argv.includes('--apply')) console.log('Utilisez --apply pour installer les structures Card.');
else db.transaction(migrate).then(()=>console.log('Structures Card et déclencheurs installés'))
  .catch(error=>{console.error(error.original?.code || error.message);process.exitCode=1})
  .finally(()=>db.close());
