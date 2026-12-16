const db=require('../config/database');

// Source unique du solde partenaire : affichage, devis et contrôle final de réservation.
// Le montant d'un retrait quitte le disponible à la réservation. Le règlement solde
// cette réservation : il ne doit donc jamais être déduit une seconde fois.
function positions(totals){
 const sum=kind=>Number(totals[kind]||0);
 return {
  available:sum('accrual')-sum('reserve')+sum('release'),
  earned:sum('accrual'),
  reserved:Math.max(0,sum('reserve')-sum('release')-sum('settle')),
  paid:sum('settle')
 };
}
async function balance(partnerId,transaction){
 const rows=await db.query(`SELECT kind,sum(amount_fcfa)::bigint AS total FROM partner_commission_entries
  WHERE partner_id=$1 GROUP BY kind`,{bind:[partnerId],transaction,type:db.QueryTypes.SELECT,logging:false});
 return positions(Object.fromEntries(rows.map(row=>[row.kind,row.total])));
}
module.exports={positions,balance};
