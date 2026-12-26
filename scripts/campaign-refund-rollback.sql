-- Refusé dès qu'un remboursement ou une dette existe : l'historique d'argent ne s'efface pas.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM campaign_refunds) OR EXISTS(SELECT 1 FROM organizer_debts) THEN
  RAISE EXCEPTION 'Des remboursements ou des dettes sont enregistrés : retour arrière refusé';
 END IF;
END $$;
DROP TRIGGER IF EXISTS withdrawals_organizer_debt ON withdrawals;
DROP TRIGGER IF EXISTS card_transfers_organizer_debt ON wallet_internal_transfers;
DROP TRIGGER IF EXISTS campaign_refund_final ON campaign_controls;
DROP FUNCTION IF EXISTS vn_guard_organizer_debt();
DROP FUNCTION IF EXISTS vn_guard_refunded_campaign();
CREATE OR REPLACE FUNCTION vn_frozen_unallocated(owner uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
 SELECT coalesce(sum(p.net_to_organizer),0)::bigint FROM campaign_controls c JOIN events e ON e.id=c.event_id
  JOIN payments p ON p.event_id=e.id AND p.status='success'
 WHERE e.organizer_id=owner AND c.funds IN ('frozen','refunding')
  AND NOT EXISTS(SELECT 1 FROM financial_book b WHERE b.kind='campaign_allocation' AND b.source_id=p.id)
$$;
DROP TABLE IF EXISTS campaign_refund_items,campaign_refund_transfers,campaign_refunds,organizer_debt_payments,organizer_debts;
