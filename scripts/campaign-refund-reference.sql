-- La référence d'un transfert fait à la main ne justifie qu'un seul remboursement.
CREATE UNIQUE INDEX IF NOT EXISTS campaign_refund_transfers_reference ON campaign_refund_transfers(lower(reference)) WHERE reference IS NOT NULL;
