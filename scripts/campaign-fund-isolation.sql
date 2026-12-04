-- Campaign balances start at zero: no historical income is attributed here.
ALTER TABLE wallet_internal_transfers
  ADD COLUMN IF NOT EXISTS event_id uuid REFERENCES events(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION vn_book_campaign_allocation() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE payment_row payments%ROWTYPE; owner uuid; provider text; provider_account uuid;
BEGIN
  IF NEW.kind NOT IN ('mobile_vote','card_vote') THEN RETURN NULL; END IF;
  SELECT * INTO STRICT payment_row FROM payments WHERE id=NEW.source_id AND status='success';
  IF payment_row.net_to_organizer<=0 THEN RETURN NULL; END IF;
  SELECT organizer_id INTO STRICT owner FROM events WHERE id=payment_row.event_id;
  PERFORM 1 FROM users WHERE id=owner FOR UPDATE;
  provider:=NEW.provider_code; provider_account:=NEW.provider_account_id;
  PERFORM vn_book_post('campaign_allocation',payment_row.id,NEW.operation_id,provider,provider_account,0,
    jsonb_build_object('organizer_available:'||owner,payment_row.net_to_organizer,
      'organizer_campaign_available:'||payment_row.event_id,-payment_row.net_to_organizer));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS financial_book_campaign_allocation ON financial_book;
CREATE TRIGGER financial_book_campaign_allocation AFTER INSERT ON financial_book
  FOR EACH ROW EXECUTE FUNCTION vn_book_campaign_allocation();

CREATE OR REPLACE FUNCTION vn_book_withdrawal() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item withdrawals%ROWTYPE; op kpay_operations%ROWTYPE; selection jsonb; campaign_available numeric; campaign_scoped boolean; global_available numeric;
BEGIN
  SELECT * INTO STRICT item FROM withdrawals WHERE id=NEW.withdrawal_id;
  SELECT * INTO op FROM kpay_operations WHERE id=NEW.operation_id;
  selection := coalesce(op.pricing_snapshot->'provider_selection',item.pricing_snapshot->'provider_selection');
  IF item.event_id IS NOT NULL THEN
    PERFORM 1 FROM users WHERE id=item.organizer_id FOR UPDATE;
    IF NOT EXISTS(SELECT 1 FROM events WHERE id=item.event_id AND organizer_id=item.organizer_id) THEN
      RAISE EXCEPTION 'Campaign withdrawal owner mismatch' USING ERRCODE='23514';
    END IF;
    SELECT EXISTS(SELECT 1 FROM financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
      WHERE b.kind='withdrawal_reserve' AND b.source_id=item.id
        AND line->>'account'='organizer_campaign_available:'||item.event_id::text) INTO campaign_scoped;
    IF NEW.kind='reserve' THEN
      campaign_scoped:=true;
      SELECT -coalesce(sum((line->>'amount')::numeric),0) INTO campaign_available
      FROM financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
      WHERE line->>'account'='organizer_campaign_available:'||item.event_id::text;
      IF campaign_available<item.amount_fcfa THEN
        RAISE EXCEPTION 'Campaign funds unavailable' USING ERRCODE='23514',CONSTRAINT='campaign_withdrawal_funds';
      END IF;
    END IF;
    IF campaign_scoped THEN
    PERFORM vn_book_post('withdrawal_'||NEW.kind,item.id,op.id,
      coalesce(selection->>'provider_code',CASE WHEN op.id IS NOT NULL THEN 'kpay' END),
      (selection->>'account_id')::uuid,0,
      CASE NEW.kind
        WHEN 'reserve' THEN jsonb_build_object('organizer_campaign_available:'||item.event_id,item.amount_fcfa,
          'organizer_reserved:'||item.id,-item.amount_fcfa)
        WHEN 'release' THEN jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,
          'organizer_campaign_available:'||item.event_id,-item.amount_fcfa)
        ELSE jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,'provider_outflow',-item.amount_fcfa)
      END);
    ELSE
    PERFORM vn_book_post('withdrawal_'||NEW.kind,item.id,op.id,
      coalesce(selection->>'provider_code',CASE WHEN op.id IS NOT NULL THEN 'kpay' END),
      (selection->>'account_id')::uuid,0,
      CASE NEW.kind
        WHEN 'reserve' THEN jsonb_build_object('organizer_available:'||item.organizer_id,item.amount_fcfa,
          'organizer_reserved:'||item.id,-item.amount_fcfa)
        WHEN 'release' THEN jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,
          'organizer_available:'||item.organizer_id,-item.amount_fcfa)
        ELSE jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,'provider_outflow',-item.amount_fcfa)
      END);
    END IF;
  ELSE
    IF NEW.kind='reserve' THEN
      SELECT balance_fcfa INTO global_available FROM users WHERE id=item.organizer_id FOR UPDATE;
      SELECT coalesce(sum(-((line->>'amount')::numeric)),0) INTO campaign_available
        FROM events e CROSS JOIN financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
        WHERE e.organizer_id=item.organizer_id
          AND line->>'account'='organizer_campaign_available:'||e.id::text;
      IF global_available<campaign_available THEN
        RAISE EXCEPTION 'Global funds overlap campaign allocations' USING ERRCODE='23514',CONSTRAINT='global_withdrawal_funds';
      END IF;
    END IF;
    PERFORM vn_book_post('withdrawal_'||NEW.kind,item.id,op.id,
      coalesce(selection->>'provider_code',CASE WHEN op.id IS NOT NULL THEN 'kpay' END),
      (selection->>'account_id')::uuid,0,
      CASE NEW.kind
        WHEN 'reserve' THEN jsonb_build_object('organizer_available:'||item.organizer_id,item.amount_fcfa,
          'organizer_reserved:'||item.id,-item.amount_fcfa)
        WHEN 'release' THEN jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,
          'organizer_available:'||item.organizer_id,-item.amount_fcfa)
        ELSE jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,'provider_outflow',-item.amount_fcfa)
      END);
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION vn_book_card_transfer() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item wallet_internal_transfers%ROWTYPE; campaign_available numeric; global_available numeric;
BEGIN
 SELECT t.* INTO STRICT item FROM wallet_internal_transfers t JOIN wallet_accounts w ON w.id=t.wallet_id
 WHERE t.id=NEW.source_id AND t.wallet_id=NEW.wallet_id AND t.organizer_id=w.user_id AND t.amount=NEW.amount_delta;
 UPDATE users SET balance_fcfa=balance_fcfa-item.amount
 WHERE id=item.organizer_id AND role='organizer' AND is_verified AND balance_fcfa>=item.amount
 RETURNING balance_fcfa INTO global_available;
 IF NOT FOUND THEN RAISE EXCEPTION 'Insufficient organizer balance' USING ERRCODE='23514'; END IF;
 IF item.event_id IS NOT NULL THEN
   PERFORM 1 FROM users WHERE id=item.organizer_id FOR UPDATE;
   SELECT -coalesce(sum((line->>'amount')::numeric),0) INTO campaign_available
     FROM financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
     WHERE line->>'account'='organizer_campaign_available:'||item.event_id::text;
   IF NOT EXISTS(SELECT 1 FROM events WHERE id=item.event_id AND organizer_id=item.organizer_id)
      OR campaign_available<item.amount THEN RAISE EXCEPTION 'Campaign funds unavailable' USING ERRCODE='23514',CONSTRAINT='campaign_card_transfer_funds'; END IF;
   PERFORM vn_book_post('card_internal_transfer',item.id,NULL,NULL,NULL,0,
     jsonb_build_object('organizer_campaign_available:'||item.event_id,item.amount,'card:'||item.wallet_id,-item.amount));
 ELSE
   SELECT global_available-coalesce(sum(-((line->>'amount')::numeric)),0) INTO campaign_available
     FROM events e CROSS JOIN financial_book b CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
     WHERE e.organizer_id=item.organizer_id
       AND line->>'account'='organizer_campaign_available:'||e.id::text;
   IF campaign_available<0 THEN RAISE EXCEPTION 'Campaign funds unavailable' USING ERRCODE='23514',CONSTRAINT='global_card_transfer_funds'; END IF;
   PERFORM vn_book_post('card_internal_transfer',item.id,NULL,NULL,NULL,0,
     jsonb_build_object('organizer_available:'||item.organizer_id,item.amount,'card:'||item.wallet_id,-item.amount));
 END IF;
 RETURN NEW;
END $$;
