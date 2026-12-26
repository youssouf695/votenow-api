-- Le grand livre des retraits retrouve ses trois cas : campagne, solde commun et règlement manuel.
-- La migration partenaires avait redéfini cette fonction sans la campagne : un retrait n'aurait pas diminué l'argent de sa campagne.
CREATE OR REPLACE FUNCTION vn_book_withdrawal() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item withdrawals%ROWTYPE; op kpay_operations%ROWTYPE; selection jsonb; holder text; reserved text; available numeric;
BEGIN
 SELECT * INTO STRICT item FROM withdrawals WHERE id=NEW.withdrawal_id;
 -- Les écritures des partenaires sont passées par leur propre déclencheur.
 IF item.partner_id IS NOT NULL THEN RETURN NULL; END IF;
 reserved:='organizer_reserved:'||item.id;
 IF NEW.source='admin_manual_settlement' THEN
  PERFORM vn_book_post('withdrawal_manual_settlement',item.id,NULL,NULL,NULL,item.amount_fcfa,
   jsonb_build_object(reserved,item.amount_fcfa,'manual_settlement_outflow',-item.amount_fcfa));
  RETURN NULL;
 END IF;
 IF NEW.operation_id IS NOT NULL THEN SELECT * INTO op FROM kpay_operations WHERE id=NEW.operation_id; END IF;
 selection:=coalesce(op.pricing_snapshot->'provider_selection',item.pricing_snapshot->'provider_selection');
 holder:='organizer_available:'||item.organizer_id;
 IF NEW.kind='reserve' THEN
  PERFORM 1 FROM users WHERE id=item.organizer_id FOR UPDATE;
  IF item.event_id IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM events WHERE id=item.event_id AND organizer_id=item.organizer_id) THEN
    RAISE EXCEPTION 'Campaign withdrawal owner mismatch' USING ERRCODE='23514';
   END IF;
   holder:='organizer_campaign_available:'||item.event_id;
   SELECT -coalesce(sum((line->>'amount')::numeric),0) INTO available
    FROM financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line WHERE line->>'account'=holder;
   IF available<item.amount_fcfa THEN
    RAISE EXCEPTION 'Campaign funds unavailable' USING ERRCODE='23514',CONSTRAINT='campaign_withdrawal_funds';
   END IF;
  ELSE
   -- Le montant vient d'être retiré du solde : ce qui reste doit couvrir l'argent réservé aux campagnes.
   SELECT u.balance_fcfa-coalesce((SELECT sum(-(line->>'amount')::numeric) FROM events e
     JOIN financial_book b ON true CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
     WHERE e.organizer_id=u.id AND line->>'account'='organizer_campaign_available:'||e.id::text),0) INTO available FROM users u WHERE u.id=item.organizer_id;
   IF available<0 THEN
    RAISE EXCEPTION 'Global funds overlap campaign allocations' USING ERRCODE='23514',CONSTRAINT='global_withdrawal_funds';
   END IF;
  END IF;
 ELSE
  -- L'argent revient au compte qui l'avait donné, même pour une demande antérieure à cette version.
  SELECT line->>'account' INTO holder FROM financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
   WHERE b.kind='withdrawal_reserve' AND b.source_id=item.id AND line->>'account'<>reserved;
  holder:=coalesce(holder,'organizer_available:'||item.organizer_id);
 END IF;
 PERFORM vn_book_post('withdrawal_'||NEW.kind,item.id,op.id,
  coalesce(selection->>'provider_code',CASE WHEN op.id IS NOT NULL THEN 'kpay' END),(selection->>'account_id')::uuid,0,
  CASE NEW.kind WHEN 'reserve' THEN jsonb_build_object(holder,item.amount_fcfa,reserved,-item.amount_fcfa)
   WHEN 'release' THEN jsonb_build_object(reserved,item.amount_fcfa,holder,-item.amount_fcfa)
   ELSE jsonb_build_object(reserved,item.amount_fcfa,'provider_outflow',-item.amount_fcfa) END);
 RETURN NULL;
END $$;
