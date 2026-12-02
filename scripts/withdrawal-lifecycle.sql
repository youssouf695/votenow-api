ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS initiated_by uuid REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS initiated_reason text;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS technical_block_code varchar(64);

CREATE TABLE IF NOT EXISTS withdrawal_authorizations (
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 actor_kind text NOT NULL CHECK(actor_kind IN ('organizer','admin')),
 organizer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 request_digest char(64) NOT NULL,
 binding jsonb NOT NULL,
 otp_digest char(64) NOT NULL,
 attempts smallint NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS withdrawal_authorizations_expiry ON withdrawal_authorizations(expires_at);

CREATE TABLE IF NOT EXISTS admin_withdrawal_permissions (
 admin_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 can_initiate boolean NOT NULL DEFAULT false,
 can_manual_settle boolean NOT NULL DEFAULT false,
 granted_by uuid REFERENCES users(id) ON DELETE RESTRICT,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO admin_withdrawal_permissions(admin_id,can_initiate,can_manual_settle)
 SELECT id,true,true FROM users WHERE role='admin' ON CONFLICT(admin_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS withdrawal_manual_settlements (
 id uuid PRIMARY KEY,
 withdrawal_id uuid NOT NULL REFERENCES withdrawals(id) ON DELETE RESTRICT,
 amount_fcfa integer NOT NULL CHECK(amount_fcfa>0),
 method text NOT NULL CHECK(method IN ('cash','bank_transfer','external_mobile_money')),
 external_reference text NOT NULL CHECK(char_length(trim(external_reference)) BETWEEN 4 AND 200),
 evidence_ref text NOT NULL CHECK(char_length(trim(evidence_ref)) BETWEEN 4 AND 500),
 reason text NOT NULL CHECK(char_length(trim(reason)) BETWEEN 10 AND 500),
 proposed_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 confirmed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','settled','rejected')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 confirmed_at timestamptz,
 CHECK(confirmed_by IS NULL OR confirmed_by<>proposed_by)
);
ALTER TABLE withdrawal_manual_settlements DROP CONSTRAINT IF EXISTS withdrawal_manual_settlements_withdrawal_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS withdrawal_manual_one_pending ON withdrawal_manual_settlements(withdrawal_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS withdrawal_admin_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 withdrawal_id uuid NOT NULL REFERENCES withdrawals(id) ON DELETE RESTRICT,
 actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 action text NOT NULL CHECK(action IN ('admin_initiated','manual_settlement_proposed','manual_settlement_confirmed','manual_settlement_rejected')),
 reason text,
 metadata jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS payout_fee_commission_releases (
 withdrawal_id uuid PRIMARY KEY REFERENCES withdrawals(id) ON DELETE RESTRICT,
 account_id uuid NOT NULL REFERENCES provider_accounts(id) ON DELETE RESTRICT,
 amount_fcfa bigint NOT NULL CHECK(amount_fcfa>0),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DROP TRIGGER IF EXISTS payout_fee_commission_releases_immutable ON payout_fee_commission_releases;
CREATE TRIGGER payout_fee_commission_releases_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON payout_fee_commission_releases FOR EACH STATEMENT EXECUTE FUNCTION vn_financial_immutable();
CREATE OR REPLACE FUNCTION vn_book_check_funding_projection() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.account_id<>NEW.account_id THEN RAISE EXCEPTION 'Funding account is immutable'; END IF;
 IF NEW.funded_fcfa<>(SELECT coalesce(sum(amount_delta),0) FROM financial_funding_evidence WHERE account_id=NEW.account_id)
  +(SELECT coalesce(sum(a.amount_fcfa),0)-coalesce((SELECT sum(r.amount_fcfa) FROM payout_fee_commission_releases r WHERE r.account_id=NEW.account_id),0)
    FROM payout_fee_commission_allocations a WHERE a.account_id=NEW.account_id)
  AND NOT(TG_OP='INSERT' AND NEW.funded_fcfa=0) THEN RAISE EXCEPTION 'Funding requires audited evidence or reconciled commissions'; END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION vn_book_commission_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE provider text; available bigint; withdrawal_policy text;
BEGIN
 SELECT provider_code INTO STRICT provider FROM provider_accounts WHERE id=NEW.account_id AND environment='production' FOR UPDATE;
 SELECT fee_policy INTO STRICT withdrawal_policy FROM withdrawals WHERE id=NEW.withdrawal_id;
 IF withdrawal_policy IS DISTINCT FROM 'votenow_pays_v1' THEN RAISE EXCEPTION 'Commission allocation requires a sponsored withdrawal'; END IF;
 SELECT greatest(0,coalesce(-sum(v.amount) FILTER(WHERE v.account='commercial_commission'),0)-
  coalesce((SELECT sum(a.amount_fcfa)-coalesce((SELECT sum(r.amount_fcfa) FROM payout_fee_commission_releases r WHERE r.account_id=NEW.account_id),0)
   FROM payout_fee_commission_allocations a WHERE a.account_id=NEW.account_id AND a.withdrawal_id<>NEW.withdrawal_id),0)) INTO available
 FROM financial_book b CROSS JOIN LATERAL jsonb_to_recordset(b.lines) v(account text,amount numeric)
 WHERE b.kind='mobile_vote' AND b.provider_account_id=NEW.account_id AND EXISTS(
  SELECT 1 FROM financial_book s WHERE s.kind='collection_settlement' AND s.provider_account_id=NEW.account_id AND s.operation_id=b.operation_id
   AND coalesce((SELECT sum((line->>'amount')::numeric) FROM jsonb_array_elements(s.lines) line WHERE line->>'account'='reconciliation_difference'),0)=0);
 IF NEW.amount_fcfa>coalesce(available,0) THEN RAISE EXCEPTION 'Insufficient unallocated, reconciled commercial commission'; END IF;
 INSERT INTO payout_fee_funding(account_id,funded_fcfa) VALUES(NEW.account_id,0) ON CONFLICT DO NOTHING;
 UPDATE payout_fee_funding SET funded_fcfa=funded_fcfa+NEW.amount_fcfa WHERE account_id=NEW.account_id;
 PERFORM vn_book_post('payout_commission_allocation',NEW.withdrawal_id,NULL,provider,NEW.account_id,0,jsonb_build_object('payout_funds',NEW.amount_fcfa,'provider_funds',-NEW.amount_fcfa));
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION vn_release_payout_commission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.state='reserved' AND NEW.state='released' THEN
  INSERT INTO payout_fee_commission_releases(withdrawal_id,account_id,amount_fcfa)
   SELECT a.withdrawal_id,a.account_id,a.amount_fcfa FROM payout_fee_commission_allocations a WHERE a.withdrawal_id=NEW.withdrawal_id
   ON CONFLICT(withdrawal_id) DO NOTHING;
 END IF; RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION vn_book_commission_release() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE provider text;
BEGIN
 SELECT provider_code INTO STRICT provider FROM provider_accounts WHERE id=NEW.account_id FOR UPDATE;
 UPDATE payout_fee_funding SET funded_fcfa=funded_fcfa-NEW.amount_fcfa WHERE account_id=NEW.account_id AND funded_fcfa>=NEW.amount_fcfa;
 IF NOT FOUND THEN RAISE EXCEPTION 'Commission release exceeds payout funding'; END IF;
 PERFORM vn_book_post('payout_commission_release',NEW.withdrawal_id,NULL,provider,NEW.account_id,0,jsonb_build_object('payout_funds',-NEW.amount_fcfa,'provider_funds',NEW.amount_fcfa));
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS payout_fee_commission_release ON payout_fee_reservations;
CREATE TRIGGER payout_fee_commission_release AFTER UPDATE ON payout_fee_reservations FOR EACH ROW EXECUTE FUNCTION vn_release_payout_commission();
DROP TRIGGER IF EXISTS payout_fee_commission_release_book ON payout_fee_commission_releases;
CREATE TRIGGER payout_fee_commission_release_book AFTER INSERT ON payout_fee_commission_releases FOR EACH ROW EXECUTE FUNCTION vn_book_commission_release();
DO $$ DECLARE item record; BEGIN
 FOR item IN SELECT conname FROM pg_constraint WHERE conrelid='public.financial_journal_entries'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) ILIKE '%source%' LOOP
  EXECUTE format('ALTER TABLE public.financial_journal_entries DROP CONSTRAINT %I',item.conname);
 END LOOP;
END $$;
ALTER TABLE financial_journal_entries DROP CONSTRAINT IF EXISTS financial_journal_source_allowed;
ALTER TABLE financial_journal_entries ADD CONSTRAINT financial_journal_source_allowed CHECK(
 (kind='reserve' AND source='request' AND operation_id IS NULL) OR
 (kind='release' AND source='organizer_cancel') OR
 (kind='release' AND source='admin_reject' AND operation_id IS NULL) OR
 (kind='release' AND source='provider_failure' AND operation_id IS NOT NULL) OR
 (kind='settle' AND source='provider_success' AND operation_id IS NOT NULL) OR
 (kind='settle' AND source='admin_manual_settlement' AND operation_id IS NULL));

CREATE OR REPLACE FUNCTION vn_financial_check_withdrawal() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item withdrawals%ROWTYPE; debit_kind text; credit_kind text; source_account text; matched integer;
BEGIN
 SELECT * INTO STRICT item FROM withdrawals WHERE id=NEW.withdrawal_id;
 IF NEW.operation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM kpay_operations WHERE id=NEW.operation_id AND kind='PAYOUT' AND domain_id=item.id) THEN
  RAISE EXCEPTION 'Opération source incohérente' USING ERRCODE='23514';
 END IF;
 IF NEW.kind='reserve' THEN
  IF item.status<>'pending' OR EXISTS(SELECT 1 FROM financial_journal_entries WHERE withdrawal_id=item.id AND kind IN('release','settle')) THEN
   RAISE EXCEPTION 'Statut incompatible avec la réservation' USING ERRCODE='23514';
  END IF;
  debit_kind:='available';credit_kind:='reserved';
 ELSE
  IF item.status::text IS DISTINCT FROM (CASE NEW.source WHEN 'organizer_cancel' THEN 'cancelled' WHEN 'provider_success' THEN 'done' WHEN 'admin_manual_settlement' THEN 'done' ELSE 'rejected' END)::text THEN
   RAISE EXCEPTION 'Statut incompatible avec la clôture' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM financial_journal_entries WHERE withdrawal_id=item.id AND kind='reserve') THEN source_account:='reserved';
  ELSIF item.created_at<vn_financial_coverage_start() THEN source_account:='pre_coverage';
  ELSE RAISE EXCEPTION 'Réservation comptable absente' USING ERRCODE='23514'; END IF;
  debit_kind:=source_account;credit_kind:=CASE WHEN NEW.kind='release' THEN 'available' ELSE 'provider_clearing' END;
 END IF;
 SELECT count(*) INTO matched FROM financial_journal_lines l JOIN financial_accounts a ON a.id=l.account_id
  WHERE l.entry_id=NEW.id AND l.amount_fcfa=item.amount_fcfa AND a.organizer_id=item.organizer_id AND a.currency='XAF' AND a.book='organizer_current'
  AND a.kind=CASE l.side WHEN 'debit' THEN debit_kind ELSE credit_kind END;
 IF matched<>2 THEN RAISE EXCEPTION 'Écriture financière incomplète ou déséquilibrée' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION vn_manual_settlement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Les preuves de règlement sont conservées'; END IF;
 IF ROW(OLD.id,OLD.withdrawal_id,OLD.amount_fcfa,OLD.method,OLD.external_reference,OLD.evidence_ref,OLD.reason,OLD.proposed_by,OLD.created_at)
   IS DISTINCT FROM ROW(NEW.id,NEW.withdrawal_id,NEW.amount_fcfa,NEW.method,NEW.external_reference,NEW.evidence_ref,NEW.reason,NEW.proposed_by,NEW.created_at)
   OR OLD.status<>'pending' OR NEW.status NOT IN('settled','rejected') OR NEW.confirmed_by=OLD.proposed_by OR NEW.confirmed_at IS NULL THEN
  RAISE EXCEPTION 'Transition de règlement manuel invalide';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS withdrawal_manual_settlement_guard ON withdrawal_manual_settlements;
CREATE TRIGGER withdrawal_manual_settlement_guard BEFORE UPDATE OR DELETE ON withdrawal_manual_settlements FOR EACH ROW EXECUTE FUNCTION vn_manual_settlement_guard();
DROP TRIGGER IF EXISTS withdrawal_admin_audit_immutable ON withdrawal_admin_audit;
CREATE TRIGGER withdrawal_admin_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON withdrawal_admin_audit FOR EACH STATEMENT EXECUTE FUNCTION vn_financial_immutable();
REVOKE ALL ON withdrawal_authorizations,admin_withdrawal_permissions,withdrawal_manual_settlements,withdrawal_admin_audit FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON withdrawal_authorizations TO votenow_app;
GRANT SELECT ON admin_withdrawal_permissions TO votenow_app;
GRANT SELECT,INSERT ON withdrawal_manual_settlements,withdrawal_admin_audit TO votenow_app;
GRANT SELECT,INSERT ON payout_fee_commission_releases TO votenow_app;
GRANT UPDATE(status,confirmed_by,confirmed_at) ON withdrawal_manual_settlements TO votenow_app;
GRANT USAGE,SELECT ON SEQUENCE withdrawal_admin_audit_id_seq TO votenow_app;

CREATE OR REPLACE FUNCTION vn_book_withdrawal() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item withdrawals%ROWTYPE; op kpay_operations%ROWTYPE; selection jsonb; lines jsonb;
BEGIN
  SELECT * INTO STRICT item FROM withdrawals WHERE id=NEW.withdrawal_id;
  IF NEW.operation_id IS NOT NULL THEN SELECT * INTO op FROM kpay_operations WHERE id=NEW.operation_id; END IF;
  selection := coalesce(op.pricing_snapshot->'provider_selection',item.pricing_snapshot->'provider_selection');
  IF NEW.source='admin_manual_settlement' THEN
    lines:=jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,'manual_settlement_outflow',-item.amount_fcfa);
    PERFORM vn_book_post('withdrawal_manual_settlement',item.id,NULL,NULL,NULL,item.amount_fcfa,lines);
  ELSE
    PERFORM vn_book_post('withdrawal_'||NEW.kind,item.id,op.id,
      coalesce(selection->>'provider_code',CASE WHEN op.id IS NOT NULL THEN 'kpay' END),
      (selection->>'account_id')::uuid,0,
      CASE NEW.kind
        WHEN 'reserve' THEN jsonb_build_object('organizer_available:'||item.organizer_id,item.amount_fcfa,'organizer_reserved:'||item.id,-item.amount_fcfa)
        WHEN 'release' THEN jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,'organizer_available:'||item.organizer_id,-item.amount_fcfa)
        ELSE jsonb_build_object('organizer_reserved:'||item.id,item.amount_fcfa,'provider_outflow',-item.amount_fcfa)
      END);
  END IF;
  RETURN NULL;
END $$;
