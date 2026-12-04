const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

async function migrate(transaction){
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 const [[state]]=await db.query(`SELECT to_regclass('financial_book') IS NOT NULL AS book,
   to_regclass('financial_journal_entries') IS NOT NULL AS withdrawals,
   to_regclass('wallet_internal_transfers') IS NOT NULL AS transfers,
   EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('payments') AND tgname='financial_book_vote' AND tgenabled IN ('O','A')) AS vote_trigger,
   EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('financial_journal_entries') AND tgname='financial_book_withdrawal' AND tgenabled IN ('O','A')) AS withdrawal_trigger,
   EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('wallet_entries') AND tgname='financial_book_card_transfer' AND tgenabled IN ('O','A')) AS card_trigger`,
   {transaction,type:db.QueryTypes.SELECT,logging:false});
 if(!state.book||!state.withdrawals||!state.transfers||!state.vote_trigger||!state.withdrawal_trigger||!state.card_trigger)
  throw new Error('Prerequis comptables ou Card manquants; migration interrompue sans changement.');
 await db.query(readFileSync(join(__dirname,'campaign-fund-isolation.sql'),'utf8'),{transaction,logging:false});
}
if(!process.argv.includes('--apply'))console.log('Utilisez --apply pour activer l’isolation des fonds par campagne.');
else db.transaction(migrate).then(()=>console.log('Isolation des fonds par campagne installée; soldes historiques laissés dans le disponible global.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1}).finally(()=>db.close());
