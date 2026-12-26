const db=require('../config/database');

// Un retrait appartient à un organisateur, à un partenaire ou à VoteNow lui-même.
// to_jsonb tolère une base où la migration d'un des deux derniers cas n'est pas encore passée.
const platformSql=alias=>`coalesce((to_jsonb(${alias})->>'platform')::boolean,false)`;
const notPlatform=alias=>`NOT ${platformSql(alias)}`;
const organizerSql=alias=>`(coalesce(to_jsonb(${alias})->>'partner_id','')='' AND ${notPlatform(alias)})`;

async function isPlatform(id,transaction){
 const [row]=await db.query(`SELECT ${platformSql('w')} AS platform FROM withdrawals w WHERE w.id=$1`,
  {bind:[id],transaction,type:db.QueryTypes.SELECT,logging:false});
 return Boolean(row?.platform);
}
module.exports={notPlatform,isPlatform,
 ownedByOrganizer:()=>db.literal(organizerSql('"Withdrawal"')),organizerSql,
 excludePlatform:()=>db.literal(notPlatform('"Withdrawal"'))};
