const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/config/database');

async function migrate() {
  try {
    await db.transaction(async transaction => {
      await db.query('SELECT pg_advisory_xact_lock(82114745)', {transaction});
      await db.query(fs.readFileSync(path.join(__dirname,'payout-commission-coverage.sql'),'utf8'), {transaction});
    });
    console.log('Commission payout coverage migration applied.');
  } finally { await db.close(); }
}

if (require.main === module) migrate().catch(error => {
  console.error(error.original?.code || error.message); process.exitCode=1;
});

module.exports=migrate;
