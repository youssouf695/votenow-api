// Commission déplacée après coup (positif : vers VoteNow), à ajouter aux sommes calculées vote par vote.
module.exports=event=>`(SELECT coalesce(sum(cc.adjustment_fcfa),0) FROM campaign_commission_changes cc WHERE cc.event_id=${event})`;
