-- Retrait des gains de VoteNow. Migration additive et rejouable : personne n'est autorisé par défaut.
DO $$ BEGIN
 IF to_regclass('public.partner_commission_entries') IS NULL OR to_regclass('public.admin_withdrawal_permissions') IS NULL
    OR to_regclass('public.payout_fee_reservations') IS NULL OR to_regprocedure('public.vn_financial_immutable()') IS NULL
    OR to_regprocedure('public.vn_book_post(text,uuid,uuid,text,uuid,bigint,jsonb)') IS NULL THEN
  RAISE EXCEPTION 'Platform earnings require the financial book, sponsored payouts and partner finance migrations';
 END IF;
END $$;

ALTER TABLE admin_withdrawal_permissions ADD COLUMN IF NOT EXISTS can_withdraw_platform boolean NOT NULL DEFAULT false;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS platform boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS withdrawals_platform_one_active ON withdrawals(platform) WHERE platform AND status IN ('pending','processing');

-- Numéros autorisés à recevoir les gains. Le numéro est figé tel qu'il a été vérifié et attend 24 heures.
CREATE TABLE IF NOT EXISTS platform_beneficiaries (
 id varchar(26) PRIMARY KEY CHECK(char_length(id)=26),
 beneficiary_id uuid NOT NULL REFERENCES withdrawal_beneficiaries(id) ON DELETE RESTRICT,
 admin_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 full_name text NOT NULL,
 phone text NOT NULL,
 method text NOT NULL CHECK(method IN ('mtn_momo','orange_money')),
 verified_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 available_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 deleted_at timestamptz,
 CHECK(available_at>=created_at+interval '24 hours')
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_beneficiaries_active ON platform_beneficiaries(beneficiary_id) WHERE deleted_at IS NULL;

-- Ouvertures de session courtes : seule l'empreinte du jeton est conservée.
CREATE TABLE IF NOT EXISTS platform_withdrawal_unlocks (
 id uuid PRIMARY KEY,
 admin_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 token_digest char(64) NOT NULL UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz,
 CHECK(expires_at<=created_at+interval '15 minutes')
);
CREATE INDEX IF NOT EXISTS platform_withdrawal_unlocks_admin ON platform_withdrawal_unlocks(admin_id,created_at DESC);

CREATE TABLE IF NOT EXISTS platform_earnings_entries (
 id uuid PRIMARY KEY,
 public_id varchar(26) NOT NULL UNIQUE CHECK(char_length(public_id)=26),
 kind text NOT NULL CHECK(kind IN ('reserve','release','settle','external','external_reversal')),
 withdrawal_id uuid REFERENCES withdrawals(id) ON DELETE RESTRICT,
 amount_fcfa bigint NOT NULL CHECK(amount_fcfa BETWEEN 1 AND 100000000),
 operation_id uuid REFERENCES kpay_operations(id) ON DELETE RESTRICT,
 provider_code text,
 provider_account_id uuid REFERENCES provider_accounts(id) ON DELETE RESTRICT,
 external_reference text CHECK(char_length(trim(external_reference)) BETWEEN 4 AND 200),
 occurred_on date,
 reason text CHECK(char_length(trim(reason)) BETWEEN 10 AND 500),
 reverses_id uuid REFERENCES platform_earnings_entries(id) ON DELETE RESTRICT,
 actor_id uuid REFERENCES users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(CASE kind
  WHEN 'external' THEN withdrawal_id IS NULL AND reverses_id IS NULL AND actor_id IS NOT NULL AND provider_code IS NOT NULL
   AND external_reference IS NOT NULL AND occurred_on IS NOT NULL AND reason IS NOT NULL
  WHEN 'external_reversal' THEN withdrawal_id IS NULL AND reverses_id IS NOT NULL AND actor_id IS NOT NULL AND reason IS NOT NULL
  WHEN 'settle' THEN withdrawal_id IS NOT NULL AND reverses_id IS NULL AND operation_id IS NOT NULL
  ELSE withdrawal_id IS NOT NULL AND reverses_id IS NULL END)
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_earnings_entry_once ON platform_earnings_entries(withdrawal_id,kind) WHERE withdrawal_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS platform_earnings_terminal_once ON platform_earnings_entries(withdrawal_id) WHERE kind IN ('release','settle');
CREATE UNIQUE INDEX IF NOT EXISTS platform_earnings_reversal_once ON platform_earnings_entries(reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS platform_earnings_recent ON platform_earnings_entries(created_at DESC);

DROP TRIGGER IF EXISTS platform_earnings_entries_immutable ON platform_earnings_entries;
CREATE TRIGGER platform_earnings_entries_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON platform_earnings_entries
 FOR EACH STATEMENT EXECUTE FUNCTION vn_financial_immutable();

-- La base refuse elle-même un retrait de gains sans autorisation ou vers un numéro trop récent.
CREATE OR REPLACE FUNCTION vn_platform_withdrawal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.platform IS DISTINCT FROM OLD.platform THEN RAISE EXCEPTION 'Withdrawal ownership is immutable'; END IF;
  IF OLD.platform AND ROW(OLD.organizer_id,OLD.amount_fcfa,OLD.net_fcfa,OLD.beneficiary_id,OLD.destination_phone,OLD.method)
     IS DISTINCT FROM ROW(NEW.organizer_id,NEW.amount_fcfa,NEW.net_fcfa,NEW.beneficiary_id,NEW.destination_phone,NEW.method) THEN
   RAISE EXCEPTION 'Platform withdrawal terms are immutable';
  END IF;
  RETURN NEW;
 END IF;
 IF NOT NEW.platform THEN RETURN NEW; END IF;
 IF NEW.partner_id IS NOT NULL OR NEW.event_id IS NOT NULL OR NEW.processing_mode IS DISTINCT FROM 'automatic' THEN
  RAISE EXCEPTION 'Invalid platform withdrawal';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM admin_withdrawal_permissions p JOIN users u ON u.id=p.admin_id
    WHERE p.admin_id=NEW.organizer_id AND p.can_withdraw_platform AND u.role='admin') THEN
  RAISE EXCEPTION 'Platform withdrawal requires an authorized administrator';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM platform_beneficiaries b WHERE b.beneficiary_id=NEW.beneficiary_id AND b.admin_id=NEW.organizer_id
    AND b.deleted_at IS NULL AND b.available_at<=now() AND b.phone=NEW.destination_phone AND b.method=NEW.method::text
    AND b.full_name=NEW.destination_name) THEN
  RAISE EXCEPTION 'Platform withdrawal requires a recipient registered for 24 hours';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS platform_withdrawal_guard ON withdrawals;
CREATE TRIGGER platform_withdrawal_guard BEFORE INSERT OR UPDATE ON withdrawals
 FOR EACH ROW EXECUTE FUNCTION vn_platform_withdrawal_guard();

CREATE OR REPLACE FUNCTION vn_platform_earnings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item withdrawals%ROWTYPE; original platform_earnings_entries%ROWTYPE;
BEGIN
 IF NEW.kind='external' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-external:'||NEW.provider_code||':'||NEW.external_reference,0));
  IF EXISTS(SELECT 1 FROM platform_earnings_entries e WHERE e.kind='external' AND e.provider_code=NEW.provider_code
     AND e.external_reference=NEW.external_reference
     AND NOT EXISTS(SELECT 1 FROM platform_earnings_entries r WHERE r.reverses_id=e.id)) THEN
   RAISE EXCEPTION 'External withdrawal already recorded' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.kind='external_reversal' THEN
  SELECT * INTO STRICT original FROM platform_earnings_entries WHERE id=NEW.reverses_id;
  IF original.kind<>'external' OR original.amount_fcfa<>NEW.amount_fcfa OR original.provider_code IS DISTINCT FROM NEW.provider_code THEN
   RAISE EXCEPTION 'Reversal does not match its external withdrawal';
  END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO STRICT item FROM withdrawals WHERE id=NEW.withdrawal_id AND platform FOR UPDATE;
 IF item.amount_fcfa<>NEW.amount_fcfa OR (NEW.kind='reserve' AND item.status<>'pending') THEN
  RAISE EXCEPTION 'Platform earnings entry does not match its withdrawal';
 END IF;
 IF NEW.kind<>'reserve' AND NOT EXISTS(SELECT 1 FROM platform_earnings_entries e WHERE e.withdrawal_id=item.id AND e.kind='reserve') THEN
  RAISE EXCEPTION 'Platform earnings reservation is missing';
 END IF;
 IF NEW.kind='settle' AND NOT EXISTS(SELECT 1 FROM kpay_operations o WHERE o.id=NEW.operation_id AND o.kind='PAYOUT' AND o.domain_id=item.id) THEN
  RAISE EXCEPTION 'Platform payout requires its provider operation';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS platform_earnings_guard ON platform_earnings_entries;
CREATE TRIGGER platform_earnings_guard BEFORE INSERT ON platform_earnings_entries
 FOR EACH ROW EXECUTE FUNCTION vn_platform_earnings_guard();

CREATE OR REPLACE FUNCTION vn_book_platform_earnings() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE reserved text:='votenow_payout_reserved:'||NEW.withdrawal_id; amount bigint:=NEW.amount_fcfa;
BEGIN
 CASE NEW.kind
  WHEN 'reserve' THEN PERFORM vn_book_post('withdrawal_reserve',NEW.withdrawal_id,NULL,NEW.provider_code,NEW.provider_account_id,0,
   jsonb_build_object('votenow_withdrawn',amount,reserved,-amount));
  WHEN 'release' THEN PERFORM vn_book_post('withdrawal_release',NEW.withdrawal_id,NEW.operation_id,NEW.provider_code,NEW.provider_account_id,0,
   jsonb_build_object(reserved,amount,'votenow_withdrawn',-amount));
  WHEN 'settle' THEN PERFORM vn_book_post('withdrawal_settle',NEW.withdrawal_id,NEW.operation_id,NEW.provider_code,NEW.provider_account_id,0,
   jsonb_build_object(reserved,amount,'provider_outflow',-amount));
  WHEN 'external' THEN PERFORM vn_book_post('platform_external_withdrawal',NEW.id,NULL,NEW.provider_code,NULL,0,
   jsonb_build_object('votenow_withdrawn',amount,'provider_outflow',-amount));
  ELSE PERFORM vn_book_post('platform_external_reversal',NEW.id,NULL,NEW.provider_code,NULL,0,
   jsonb_build_object('provider_outflow',amount,'votenow_withdrawn',-amount));
 END CASE;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS platform_earnings_book ON platform_earnings_entries;
CREATE TRIGGER platform_earnings_book AFTER INSERT ON platform_earnings_entries
 FOR EACH ROW EXECUTE FUNCTION vn_book_platform_earnings();

REVOKE ALL ON platform_beneficiaries,platform_withdrawal_unlocks,platform_earnings_entries FROM PUBLIC;
DO $$ DECLARE target text; BEGIN
 FOREACH target IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=target) THEN
   EXECUTE format('REVOKE ALL ON platform_beneficiaries,platform_withdrawal_unlocks,platform_earnings_entries FROM %I',target);
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='votenow_app') THEN
  GRANT SELECT,INSERT ON platform_beneficiaries,platform_withdrawal_unlocks TO votenow_app;
  GRANT UPDATE(deleted_at) ON platform_beneficiaries TO votenow_app;
  GRANT UPDATE(revoked_at) ON platform_withdrawal_unlocks TO votenow_app;
  GRANT SELECT,INSERT ON platform_earnings_entries TO votenow_app;
 END IF;
END $$;
