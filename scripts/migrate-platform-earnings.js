const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const args=process.argv.slice(2);
const email=name=>args.find(arg=>arg.startsWith(`--${name}=`))?.split('=')[1]?.trim().toLowerCase();
const grant=email('grant'),revoke=email('revoke'),rollback=args.includes('--rollback');

if(!args.includes('--apply')){
 console.log(rollback?'Retour arrière : retire les tables du retrait des gains si aucun gain n’a encore été retiré.'
  :'Migration additive : tables du retrait des gains de VoteNow. Aucun administrateur n’est autorisé par défaut.');
 if(grant)console.log(`Autorisation prévue pour l’administrateur ${grant}.`);
 if(revoke)console.log(`Autorisation à retirer pour l’administrateur ${revoke}.`);
 console.log('Ajoutez --apply pour l’appliquer.');
 process.exit(0);
}
const db=require('../src/config/database');
const script=name=>readFileSync(join(__dirname,name),'utf8');
async function permission(address,allowed,transaction){
 const [[admin]]=await db.query("SELECT id FROM users WHERE lower(email)=$1 AND role='admin'",{bind:[address],transaction,logging:false});
 if(!admin)throw new Error('Aucun administrateur ne correspond à cette adresse.');
 await db.query(`INSERT INTO admin_withdrawal_permissions(admin_id,can_withdraw_platform) VALUES($1,$2)
  ON CONFLICT(admin_id) DO UPDATE SET can_withdraw_platform=excluded.can_withdraw_platform,updated_at=clock_timestamp()`,
  {bind:[admin.id,allowed],transaction,logging:false});
 if(!allowed)await db.query('UPDATE platform_withdrawal_unlocks SET revoked_at=now() WHERE admin_id=$1 AND revoked_at IS NULL',{bind:[admin.id],transaction,logging:false});
}
db.transaction(async transaction=>{
 await db.query("SET LOCAL lock_timeout='4s'",{transaction,logging:false});
 await db.query('SELECT pg_advisory_xact_lock(82114779)',{transaction,logging:false});
 if(rollback)return db.query(script('platform-earnings-rollback.sql'),{transaction,logging:false});
 // Une fois installé, autoriser ou retirer un accès ne touche plus à la table des retraits.
 const [[installed]]=await db.query("SELECT to_regclass('public.platform_earnings_entries') IS NOT NULL AS ready",{transaction,logging:false});
 if(!installed.ready||!(grant||revoke))await db.query(script('platform-earnings.sql'),{transaction,logging:false});
 if(grant)await permission(grant,true,transaction);
 if(revoke)await permission(revoke,false,transaction);
}).then(()=>console.log(rollback?'Retour arrière effectué.':grant?'Retrait des gains installé et autorisé.':revoke?'Autorisation retirée.':'Retrait des gains installé, désactivé pour tous.'))
 .catch(error=>{console.error(error.original?.message||error.message);process.exitCode=1})
 .finally(()=>db.close());
