ALTER TABLE events ADD COLUMN IF NOT EXISTS commercial_supplement_rate numeric(5,2) NOT NULL DEFAULT 0
  CHECK (commercial_supplement_rate BETWEEN 0 AND 999.99);
ALTER TABLE events ADD COLUMN IF NOT EXISTS commercial_supplement_card_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS commercial_supplement_amount integer NOT NULL DEFAULT 0
  CHECK (commercial_supplement_amount >= 0);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS commercial_supplement_rate_applied numeric(5,2) NOT NULL DEFAULT 0
  CHECK (commercial_supplement_rate_applied BETWEEN 0 AND 50);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS commercial_pricing_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;
REVOKE SELECT (commercial_supplement_rate,commercial_supplement_card_enabled) ON events FROM PUBLIC,anon,authenticated,service_role;
REVOKE SELECT (commercial_supplement_amount,commercial_supplement_rate_applied,commercial_pricing_snapshot) ON payments FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT (commercial_supplement_rate,commercial_supplement_card_enabled) ON events TO votenow_app;
GRANT UPDATE (commercial_supplement_rate,commercial_supplement_card_enabled) ON events TO votenow_app;
GRANT SELECT,INSERT (commercial_supplement_amount,commercial_supplement_rate_applied,commercial_pricing_snapshot) ON payments TO votenow_app;

CREATE OR REPLACE FUNCTION vn_guard_campaign_supplement_audit() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF ROW(OLD.commercial_supplement_rate,OLD.commercial_supplement_card_enabled)
     IS DISTINCT FROM ROW(NEW.commercial_supplement_rate,NEW.commercial_supplement_card_enabled)
     AND NOT EXISTS (SELECT 1 FROM transaction_admin_actions a WHERE a.entity_type='campaign_supplement'
       AND a.entity_id=NEW.id AND a.action='CAMPAIGN_SUPPLEMENT_CHANGED'
       AND (a.details->>'new_rate')::numeric=NEW.commercial_supplement_rate
       AND (a.details->>'old_rate')::numeric=OLD.commercial_supplement_rate
       AND (a.details->>'new_card_enabled')::boolean=NEW.commercial_supplement_card_enabled
       AND (a.details->>'old_card_enabled')::boolean=OLD.commercial_supplement_card_enabled)) THEN
    RAISE EXCEPTION 'Campaign supplement changes require an audit record';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS campaign_supplement_audit_guard ON events;
CREATE TRIGGER campaign_supplement_audit_guard BEFORE UPDATE OF commercial_supplement_rate,commercial_supplement_card_enabled
  ON events FOR EACH ROW EXECUTE FUNCTION vn_guard_campaign_supplement_audit();

CREATE OR REPLACE FUNCTION vn_commercial_pricing_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF ROW(OLD.commercial_supplement_amount,OLD.commercial_supplement_rate_applied,OLD.commercial_pricing_snapshot)
     IS DISTINCT FROM ROW(NEW.commercial_supplement_amount,NEW.commercial_supplement_rate_applied,NEW.commercial_pricing_snapshot) THEN
    RAISE EXCEPTION 'Applied commercial pricing is immutable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS commercial_pricing_immutable ON payments;
CREATE TRIGGER commercial_pricing_immutable BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION vn_commercial_pricing_immutable();

CREATE OR REPLACE FUNCTION vn_book_vote() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE op kpay_operations%ROWTYPE; owner uuid; wallet uuid; fee bigint; supplement bigint; debit text; legacy_fee bigint := 0;
BEGIN
  IF NEW.status::text <> 'success' THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' AND OLD.status::text='success' THEN RETURN NULL; END IF;
  SELECT organizer_id INTO STRICT owner FROM events WHERE id=NEW.event_id;
  supplement := NEW.commercial_supplement_amount;
  IF NEW.method='votenow_card' THEN
    SELECT id INTO STRICT wallet FROM wallet_accounts WHERE user_id=NEW.wallet_user_id;
    IF NOT EXISTS (SELECT 1 FROM wallet_entries WHERE wallet_id=wallet AND source_kind='vote'
      AND source_id=NEW.id AND amount_delta=-(NEW.amount_fcfa+supplement)) THEN
      RAISE EXCEPTION 'Card debit differs from the confirmed vote amount';
    END IF;
    debit := 'card:' || wallet; fee := 0;
  ELSE
    SELECT * INTO op FROM kpay_operations WHERE kind='DEPOSIT' AND domain_id=NEW.id;
    IF NOT FOUND OR op.environment <> 'production' THEN RETURN NULL; END IF;
    fee := (op.pricing_snapshot->>'votenow_payment_fee_fcfa')::bigint;
    IF fee IS NULL THEN
      legacy_fee := op.expected_amount-NEW.amount_fcfa-supplement;
      fee := 0;
    END IF;
    IF legacy_fee < 0 OR op.expected_amount <> NEW.amount_fcfa+fee+legacy_fee+supplement THEN
      RAISE EXCEPTION 'Confirmed collection differs from VoteNow snapshot';
    END IF;
    IF coalesce((op.pricing_snapshot->>'commercial_supplement_fcfa')::bigint,0)<>supplement THEN
      RAISE EXCEPTION 'Commercial supplement differs from payment snapshot';
    END IF;
    debit := 'collection_receivable';
  END IF;
  IF NEW.commercial_pricing_snapshot<>'{}'::jsonb AND (
     coalesce((NEW.commercial_pricing_snapshot->>'supplement_fcfa')::bigint,0)<>supplement
     OR (NEW.commercial_pricing_snapshot->>'nominal_fcfa')::bigint<>NEW.amount_fcfa
     OR (NEW.commercial_pricing_snapshot->>'commission_fcfa')::bigint<>NEW.commission_amount
     OR (NEW.commercial_pricing_snapshot->>'net_to_organizer')::bigint<>NEW.net_to_organizer) THEN
    RAISE EXCEPTION 'Commercial pricing snapshot is inconsistent';
  END IF;
  PERFORM vn_book_post(CASE WHEN wallet IS NULL THEN 'mobile_vote' ELSE 'card_vote' END,
    NEW.id,op.id,CASE WHEN op.id IS NOT NULL THEN coalesce(op.pricing_snapshot#>>'{provider_selection,provider_code}','kpay') END,
    (op.pricing_snapshot#>>'{provider_selection,account_id}')::uuid,NEW.amount_fcfa,jsonb_build_object(
    debit,NEW.amount_fcfa+fee+legacy_fee+supplement,'organizer_available:'||owner,-NEW.net_to_organizer,
    'commercial_commission',-NEW.commission_amount,'commercial_supplement',-supplement,
    'payment_fee',-fee,'reconciliation_difference',-legacy_fee));
  RETURN NULL;
END $$;
