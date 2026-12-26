// Niveaux d'accès d'un compte : active, blocked (lecture et messagerie), suspended (alerte de sécurité), deleted (clos, données conservées).
const db=require('../config/database');
const COLUMNS="CASE WHEN r.suspended THEN r.level ELSE 'active' END";
async function read(userId,transaction){
 const [row]=await db.query(`SELECT ${COLUMNS} AS access,r.reason_code,r.message,r.claim_id FROM user_restrictions r WHERE r.user_id=$1`,
  {bind:[userId],transaction,type:db.QueryTypes.SELECT,logging:false});
 return row||{access:'active',reason_code:null,message:null,claim_id:null};
}
const own=/^\/api\/(conversations|claims|auth)(\/|$)/;
// Un compte bloqué consulte son espace et répond à VoteNow, sans rien pouvoir créer, publier ni retirer.
const allows=(access,method,url)=>access==='active'||(access==='blocked'&&(['GET','HEAD'].includes(method)||own.test(url.split('?')[0])));
const sqlAccess=user=>`(SELECT ${COLUMNS} FROM user_restrictions r WHERE r.user_id=${user})`;
module.exports={read,allows,sqlAccess};
