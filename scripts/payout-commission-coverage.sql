CREATE TABLE IF NOT EXISTS payout_fee_commission_allocations (
  withdrawal_id uuid PRIMARY KEY REFERENCES withdrawals(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES provider_accounts(id) ON DELETE RESTRICT,
  amount_fcfa bigint NOT NULL CHECK (amount_fcfa > 0),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS payout_fee_commission_allocations_account
  ON payout_fee_commission_allocations(account_id,recorded_at DESC);
DROP TRIGGER IF EXISTS payout_fee_commission_allocations_immutable ON payout_fee_commission_allocations;
CREATE TRIGGER payout_fee_commission_allocations_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON payout_fee_commission_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION vn_financial_immutable();

CREATE OR REPLACE FUNCTION vn_book_check_funding_projection() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.account_id <> NEW.account_id THEN
    RAISE EXCEPTION 'Funding account is immutable';
  END IF;
  IF NEW.funded_fcfa <> (
      SELECT coalesce(sum(e.amount_delta),0) FROM financial_funding_evidence e WHERE e.account_id=NEW.account_id
    ) + (
      SELECT coalesce(sum(a.amount_fcfa),0) FROM payout_fee_commission_allocations a WHERE a.account_id=NEW.account_id
    ) AND NOT (TG_OP='INSERT' AND NEW.funded_fcfa=0) THEN
    RAISE EXCEPTION 'Funding requires audited evidence or reconciled commissions';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION vn_book_commission_allocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE provider text; available bigint; withdrawal_policy text;
BEGIN
  SELECT provider_code INTO STRICT provider FROM provider_accounts
    WHERE id=NEW.account_id AND environment='production' FOR UPDATE;
  SELECT fee_policy INTO STRICT withdrawal_policy FROM withdrawals WHERE id=NEW.withdrawal_id;
  IF withdrawal_policy IS DISTINCT FROM 'votenow_pays_v1' THEN
    RAISE EXCEPTION 'Commission allocation requires a sponsored withdrawal';
  END IF;
  SELECT greatest(0,
      coalesce(-sum(v.amount) FILTER (WHERE v.account='commercial_commission'),0)
      - coalesce((SELECT sum(a.amount_fcfa) FROM payout_fee_commission_allocations a
          WHERE a.account_id=NEW.account_id AND a.withdrawal_id<>NEW.withdrawal_id),0))
    INTO available
  FROM financial_book b
  CROSS JOIN LATERAL jsonb_to_recordset(b.lines) v(account text,amount numeric)
  WHERE b.kind='mobile_vote' AND b.provider_account_id=NEW.account_id
    AND EXISTS (
      SELECT 1 FROM financial_book s WHERE s.kind='collection_settlement'
        AND s.provider_account_id=NEW.account_id AND s.operation_id=b.operation_id
        AND coalesce((SELECT sum((line->>'amount')::numeric)
          FROM jsonb_array_elements(s.lines) line WHERE line->>'account'='reconciliation_difference'),0)=0
    );
  IF NEW.amount_fcfa > coalesce(available,0) THEN
    RAISE EXCEPTION 'Insufficient unallocated, reconciled commercial commission';
  END IF;
  INSERT INTO payout_fee_funding(account_id,funded_fcfa) VALUES(NEW.account_id,0) ON CONFLICT DO NOTHING;
  UPDATE payout_fee_funding SET funded_fcfa=funded_fcfa+NEW.amount_fcfa WHERE account_id=NEW.account_id;
  PERFORM vn_book_post('payout_commission_allocation',NEW.withdrawal_id,NULL,provider,NEW.account_id,0,
    jsonb_build_object('payout_funds',NEW.amount_fcfa,'provider_funds',-NEW.amount_fcfa));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS payout_fee_commission_allocation_book ON payout_fee_commission_allocations;
CREATE TRIGGER payout_fee_commission_allocation_book
  AFTER INSERT ON payout_fee_commission_allocations
  FOR EACH ROW EXECUTE FUNCTION vn_book_commission_allocation();

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='votenow_app') THEN
    EXECUTE 'REVOKE ALL ON payout_fee_commission_allocations FROM PUBLIC,anon,authenticated,service_role';
    EXECUTE 'GRANT SELECT,INSERT ON payout_fee_commission_allocations TO votenow_app';
  END IF;
END $$;

-- Reconcile the operational envelope with all evidence types after installation.
DO $$
DECLARE item record; expected bigint;
BEGIN
  FOR item IN SELECT account_id FROM payout_fee_funding LOOP
    SELECT coalesce((SELECT sum(amount_delta) FROM financial_funding_evidence WHERE account_id=item.account_id),0)
      + coalesce((SELECT sum(amount_fcfa) FROM payout_fee_commission_allocations WHERE account_id=item.account_id),0)
      INTO expected;
    UPDATE payout_fee_funding SET funded_fcfa=expected WHERE account_id=item.account_id;
  END LOOP;
END $$;
