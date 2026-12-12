const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

async function migrate(transaction){
 await db.query("SET LOCAL lock_timeout='5s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82115502)',{transaction,logging:false});
 const [state]=await db.query(`SELECT to_regclass('public.financial_claim_files') IS NOT NULL AS files,
   to_regclass('public.financial_claim_message_files') IS NOT NULL AS links,
   (SELECT max((regexp_match(pg_get_constraintdef(oid),'(?:<=|AND)\\s*([0-9]+)'))[1]::bigint)
    FROM pg_constraint WHERE conrelid=to_regclass('public.financial_claim_files') AND contype='c'
      AND pg_get_constraintdef(oid) ILIKE '%octet_length(content)%') AS max_bytes`,
  {transaction,type:db.QueryTypes.SELECT,logging:false});
 if(!state.files||!state.links)throw new Error('Conversations migration 55.1 is required before attachment migration.');
 if(Number(state.max_bytes)>=5242880)return;
 await db.query(readFileSync(join(__dirname,'conversation-attachments.sql'),'utf8'),{transaction,logging:false});
}
if(!process.argv.includes('--apply'))console.log('Migration préparée. Après déploiement de l’API compatible, utilisez --apply pour porter la limite BYTEA à 5 Mo; aucune pièce existante ne sera modifiée.');
else db.transaction(migrate).then(()=>console.log('Limite de stockage des pièces jointes portée à 5 Mo.'))
 .catch(error=>{console.error(error.original?.code||error.message);process.exitCode=1}).finally(()=>db.close());
