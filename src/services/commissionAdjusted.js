// Commission déplacée après coup (positif : vers VoteNow), à ajouter aux sommes calculées vote par vote.
const all=event=>`(SELECT coalesce(sum(cc.adjustment_fcfa),0) FROM campaign_commission_changes cc WHERE cc.event_id=${event})`;
// Une campagne remboursée a déjà rendu sa correction avec ses votes : elle ne compte plus dans les sommes affichées.
const kept=alias=>`NOT EXISTS(SELECT 1 FROM campaign_refunds cr WHERE cr.event_id=${alias}.event_id)`;
module.exports=Object.assign(event=>`(SELECT coalesce(sum(cc.adjustment_fcfa),0) FROM campaign_commission_changes cc WHERE cc.event_id=${event} AND ${kept('cc')})`,{all,kept});
