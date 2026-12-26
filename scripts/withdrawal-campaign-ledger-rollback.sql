-- Rétablit la version installée par la migration partenaires.
CREATE OR REPLACE FUNCTION vn_book_withdrawal() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item withdrawals%ROWTYPE; op kpay_operations%ROWTYPE; selection jsonb; lines jsonb;
BEGIN
 SELECT * INTO STRICT item FROM withdrawals WHERE id=NEW.withdrawal_id;
 IF item.partner_id IS NULL THEN
  IF NEW.operation_id IS NOT NULL THEN SELECT * INTO op FROM kpay_operations WHERE id=NEW.operation_id; END IF;
  selection:=coalesce(op.pricing_snapshot->'provider_selection',item.pricing_snapshot->'provider_selection');
  PERFORM vn_book_post('withdrawal_'||NEW.kind,item.id,op.id,
   coalesce(selection->>'provider_code',CASE WHEN op.id IS NOT NULL THEN 'kpay' END),
   (selection->>'account_id')::uuid,0,
   CASE NEW.kind WHEN 'reserve' THEN jsonb_build_object('organizer_available:'||item.organizer_id,item.amount_fcfa,'organizer_reserved:'||item.id,-item.amount_fcfa)
    WHEN 'release' THEN jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,'organizer_available:'||item.organizer_id,-item.amount_fcfa)
    ELSE jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,'provider_outflow',-item.amount_fcfa) END);
  RETURN NULL;
 END IF;
 -- The operational partner ledger trigger posts its balanced book entry.
 RETURN NULL;
END $$;
