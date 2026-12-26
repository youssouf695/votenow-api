// Argent qui sort : retrait d'un gain ou remboursement d'un votant. Le reste encaisse.
const outgoing=kind=>kind==='PAYOUT'||kind==='VOTE_REFUND';
module.exports={outgoing};
