const db=require('../src/config/database');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const one=async(sql,transaction)=>(await db.query(sql,{transaction,type:db.QueryTypes.SELECT,logging:false}))[0];
// Empreinte des bénéficiaires (hors nouvelle colonne) et de leurs liens avec les retraits.
const fingerprint=transaction=>one(`SELECT
 (SELECT count(*)::integer FROM withdrawal_beneficiaries) AS beneficiaries,
 (SELECT md5(coalesce(string_agg((to_jsonb(b)-'public_id')::text,'|' ORDER BY b.id),'')) FROM withdrawal_beneficiaries b) AS rows,
 (SELECT md5(coalesce(string_agg(w.id::text||coalesce(w.beneficiary_id::text,''),'|' ORDER BY w.id),'')) FROM withdrawals w) AS links`,transaction);
async function migrate(transaction){
 await db.query("SET LOCAL lock_timeout='5s'",{transaction,logging:false});
 await db.query('LOCK TABLE withdrawal_beneficiaries IN ACCESS EXCLUSIVE MODE',{transaction,logging:false});
 const before=await fingerprint(transaction);
 await db.query(readFileSync(join(__dirname,'withdrawal-beneficiary-public-id.sql'),'utf8'),{transaction,logging:false});
 const after=await fingerprint(transaction);
 if(JSON.stringify(before)!==JSON.stringify(after))throw new Error('Bénéficiaires ou retraits modifiés : migration annulée.');
 const check=await one(`SELECT count(*)::integer AS total,count(DISTINCT public_id)::integer AS uniques,
  count(*) FILTER(WHERE public_id ~ '^[0-7][0-9A-HJKMNP-TV-Z]{25}$')::integer AS valides FROM withdrawal_beneficiaries`,transaction);
 if(check.total!==check.uniques||check.total!==check.valides)throw new Error('Références publiques invalides : migration annulée.');
 return check;
}
if(!process.argv.includes('--apply'))console.log('Plan : ajouter withdrawal_beneficiaries.public_id (ULID unique, valeur par défaut), renseigner les lignes existantes. Relancer avec --apply.');
else db.transaction(migrate).then(check=>console.log('Références publiques installées.',check))
 .catch(error=>{console.error(error.original?.code||'',error.message);process.exitCode=1}).finally(()=>db.close());
