DO $$ BEGIN
 IF to_regclass('public.partner_referrals') IS NULL OR to_regclass('public.partner_agreements') IS NULL
    OR to_regclass('public.financial_book') IS NULL OR to_regprocedure('public.vn_book_post(text,uuid,uuid,text,uuid,bigint,jsonb)') IS NULL THEN
  RAISE EXCEPTION 'Partner finance requires migrations 53.1 and 29.4';
 END IF;
END $$;

ALTER TABLE partner_agreements ADD COLUMN IF NOT EXISTS policy_version integer;
ALTER TABLE partner_agreements ADD COLUMN IF NOT EXISTS reward_share_bps integer CHECK(reward_share_bps BETWEEN 0 AND 10000);
ALTER TABLE partner_agreements ADD COLUMN IF NOT EXISTS scope_type text CHECK(scope_type IN ('first_campaign','first_n_campaigns','duration'));
ALTER TABLE partner_agreements ADD COLUMN IF NOT EXISTS campaign_limit integer CHECK(campaign_limit BETWEEN 1 AND 10000);
ALTER TABLE partner_agreements ADD COLUMN IF NOT EXISTS duration_days integer;
ALTER TABLE partner_agreements ADD COLUMN IF NOT EXISTS duration_unlimited boolean;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='partner_agreement_financial_terms_valid' AND conrelid='public.partner_agreements'::regclass) THEN
  ALTER TABLE partner_agreements ADD CONSTRAINT partner_agreement_financial_terms_valid CHECK (
 (scope_type IS NULL AND reward_share_bps IS NULL) OR
 (scope_type='first_campaign' AND reward_share_bps IS NOT NULL AND campaign_limit=1 AND duration_days IS NULL AND duration_unlimited=false) OR
 (scope_type='first_n_campaigns' AND reward_share_bps IS NOT NULL AND campaign_limit BETWEEN 1 AND 10000 AND duration_days IS NULL AND duration_unlimited=false) OR
 (scope_type='duration' AND reward_share_bps IS NOT NULL AND campaign_limit=1 AND
   ((duration_unlimited=true AND duration_days IS NULL) OR (duration_unlimited=false AND duration_days BETWEEN 1 AND 36500)))
  );
 END IF;
END $$;
-- Existing signed agreements remain untouched; only newly generated agreements carry earning terms.

ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS partner_id varchar(26) REFERENCES partners(id) ON DELETE RESTRICT;
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS public_id varchar(26);
CREATE UNIQUE INDEX IF NOT EXISTS withdrawals_partner_public_id_unique ON withdrawals(public_id) WHERE public_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS withdrawals_partner_active_idx ON withdrawals(partner_id,status,requested_at DESC) WHERE partner_id IS NOT NULL;
CREATE OR REPLACE FUNCTION vn_partner_withdrawal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.partner_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM partners p JOIN partner_agreements a ON a.id=p.agreement_id
    WHERE p.id=NEW.partner_id AND p.user_id=NEW.organizer_id AND p.status='active' AND a.status='signed') THEN
  RAISE EXCEPTION 'Partner withdrawal requires its active signed owner';
 END IF;
 IF TG_OP='UPDATE' AND ROW(OLD.partner_id,OLD.organizer_id,OLD.amount_fcfa,OLD.beneficiary_id,OLD.request_key)
    IS DISTINCT FROM ROW(NEW.partner_id,NEW.organizer_id,NEW.amount_fcfa,NEW.beneficiary_id,NEW.request_key) THEN
  RAISE EXCEPTION 'Withdrawal ownership and amount are immutable';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS partner_withdrawal_guard ON withdrawals;
CREATE TRIGGER partner_withdrawal_guard BEFORE INSERT OR UPDATE ON withdrawals
 FOR EACH ROW EXECUTE FUNCTION vn_partner_withdrawal_guard();

ALTER TABLE withdrawal_authorizations DROP CONSTRAINT IF EXISTS withdrawal_authorizations_actor_kind_check;
ALTER TABLE withdrawal_authorizations ADD CONSTRAINT withdrawal_authorizations_actor_kind_check
 CHECK(actor_kind IN ('organizer','admin','partner'));

CREATE TABLE IF NOT EXISTS partner_commission_entries (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 partner_id varchar(26) NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('accrual','reserve','release','settle')),
 payment_id uuid REFERENCES payments(id) ON DELETE RESTRICT,
 withdrawal_id uuid REFERENCES withdrawals(id) ON DELETE RESTRICT,
 policy_version integer,
 commission_base_fcfa integer,
 nominal_base_fcfa integer,
 share_bps integer,
 amount_fcfa bigint NOT NULL CHECK(amount_fcfa>0),
 operation_id uuid REFERENCES kpay_operations(id) ON DELETE RESTRICT,
 provider_code text,
 provider_account_id uuid REFERENCES provider_accounts(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((kind='accrual' AND payment_id IS NOT NULL AND withdrawal_id IS NULL AND commission_base_fcfa>0 AND share_bps BETWEEN 1 AND 10000)
   OR (kind<>'accrual' AND payment_id IS NULL AND withdrawal_id IS NOT NULL AND commission_base_fcfa IS NULL AND share_bps IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS partner_commission_accrual_once ON partner_commission_entries(payment_id) WHERE kind='accrual';
CREATE UNIQUE INDEX IF NOT EXISTS partner_withdrawal_entry_once ON partner_commission_entries(withdrawal_id,kind) WHERE withdrawal_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS partner_withdrawal_terminal_once ON partner_commission_entries(withdrawal_id) WHERE kind IN('release','settle');
CREATE INDEX IF NOT EXISTS partner_commission_balance_idx ON partner_commission_entries(partner_id,created_at DESC);
DROP TRIGGER IF EXISTS partner_commission_entries_immutable ON partner_commission_entries;
CREATE TRIGGER partner_commission_entries_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON partner_commission_entries
 FOR EACH STATEMENT EXECUTE FUNCTION vn_financial_immutable();

CREATE OR REPLACE FUNCTION vn_book_partner_commission_entry() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
 partner_key text; source uuid; kind text; provider text; account_id uuid; operation uuid; amount bigint; lines jsonb;
BEGIN
 partner_key:=NEW.partner_id;amount:=NEW.amount_fcfa;operation:=NEW.operation_id;
 IF NEW.kind='accrual' THEN
  IF NEW.payment_id IS NULL OR NEW.commission_base_fcfa<=0 OR NEW.share_bps NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Invalid partner earning'; END IF;
  source:=NEW.payment_id;kind:='partner_commission_accrual';
  lines:=jsonb_build_object('commercial_commission',amount,'partner_payable:'||partner_key,-amount);
 ELSIF NEW.kind='reserve' THEN
  source:=NEW.withdrawal_id;kind:='withdrawal_reserve';
  SELECT coalesce(pricing_snapshot#>>'{provider_selection,provider_code}','kpay'),
    (pricing_snapshot#>>'{provider_selection,account_id}')::uuid INTO provider,account_id FROM withdrawals WHERE id=source AND partner_id=partner_key;
  lines:=jsonb_build_object('partner_payable:'||partner_key,amount,'partner_payout_reserved:'||partner_key,-amount);
 ELSIF NEW.kind='release' THEN
  source:=NEW.withdrawal_id;kind:='withdrawal_release';
  SELECT coalesce(pricing_snapshot#>>'{provider_selection,provider_code}','kpay'),
    (pricing_snapshot#>>'{provider_selection,account_id}')::uuid INTO provider,account_id FROM withdrawals WHERE id=source AND partner_id=partner_key;
  lines:=jsonb_build_object('partner_payout_reserved:'||partner_key,amount,'partner_payable:'||partner_key,-amount);
 ELSIF NEW.kind='settle' AND NEW.operation_id IS NULL THEN
  source:=NEW.withdrawal_id;kind:='withdrawal_manual_settlement';
  lines:=jsonb_build_object('partner_payout_reserved:'||partner_key,amount,'manual_settlement_outflow',-amount);
 ELSE
  source:=NEW.withdrawal_id;kind:='withdrawal_settle';operation:=NEW.operation_id;provider:=NEW.provider_code;account_id:=NEW.provider_account_id;
  lines:=jsonb_build_object('partner_payout_reserved:'||partner_key,amount,'provider_outflow',-amount);
 END IF;
 PERFORM vn_book_post(kind,source,operation,provider,account_id,amount,lines);
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS partner_commission_book ON partner_commission_entries;
CREATE TRIGGER partner_commission_book AFTER INSERT ON partner_commission_entries
 FOR EACH ROW EXECUTE FUNCTION vn_book_partner_commission_entry();

CREATE OR REPLACE FUNCTION vn_partner_commission_entry_guard() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item withdrawals%ROWTYPE;
BEGIN
 IF NEW.kind='accrual' THEN
  IF pg_trigger_depth()<2 OR NOT EXISTS(SELECT 1 FROM payments p WHERE p.id=NEW.payment_id AND p.status::text='success'
     AND p.commission_amount=NEW.commission_base_fcfa
     AND (NEW.nominal_base_fcfa IS NULL OR p.amount_fcfa=NEW.nominal_base_fcfa)) THEN RAISE EXCEPTION 'Partner accrual requires a confirmed vote'; END IF;
 ELSE
  SELECT * INTO STRICT item FROM withdrawals WHERE id=NEW.withdrawal_id AND partner_id=NEW.partner_id FOR UPDATE;
  IF item.amount_fcfa<>NEW.amount_fcfa OR (NEW.kind='reserve' AND item.status<>'pending') THEN
   RAISE EXCEPTION 'Partner withdrawal ledger entry does not match its request';
  END IF;
  IF NEW.kind IN('release','settle') AND NOT EXISTS(SELECT 1 FROM partner_commission_entries e
       WHERE e.withdrawal_id=item.id AND e.partner_id=item.partner_id AND e.kind='reserve') THEN
   RAISE EXCEPTION 'Partner withdrawal reservation is missing';
  END IF;
  IF NEW.kind='settle' AND ((NEW.operation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM kpay_operations o
       WHERE o.id=NEW.operation_id AND o.kind='PAYOUT' AND o.domain_id=item.id)) OR
       (NEW.operation_id IS NULL AND NOT EXISTS(SELECT 1 FROM withdrawal_manual_settlements m WHERE m.withdrawal_id=item.id
         AND m.status='pending' AND m.amount_fcfa=item.net_fcfa))) THEN
   RAISE EXCEPTION 'Partner payout requires a matched provider operation or verified manual settlement';
  END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS partner_commission_entry_guard ON partner_commission_entries;
CREATE TRIGGER partner_commission_entry_guard BEFORE INSERT ON partner_commission_entries
 FOR EACH ROW EXECUTE FUNCTION vn_partner_commission_entry_guard();

CREATE OR REPLACE FUNCTION vn_partner_commission_on_vote() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE p record; eligible boolean; reward bigint;
BEGIN
 IF NEW.status::text<>'success' OR (TG_OP='UPDATE' AND OLD.status::text='success') OR NEW.commission_amount<=0 THEN RETURN NULL; END IF;
 SELECT r.partner_id,a.policy_version,a.reward_share_bps,a.scope_type,a.campaign_limit,a.duration_days,a.duration_unlimited,
   a.signed_at,a.signed_pdf_digest,e.organizer_id,e.created_at AS campaign_created,
   (SELECT count(*) FROM events firstn WHERE firstn.organizer_id=e.organizer_id
     AND (firstn.created_at,firstn.id)<=(e.created_at,e.id))::integer AS campaign_rank
 INTO p
 FROM partner_referrals r JOIN partners x ON x.id=r.partner_id AND x.status='active'
 JOIN partner_agreements a ON a.id=x.agreement_id AND a.status='signed'
 JOIN events e ON e.id=NEW.event_id AND e.organizer_id=r.organizer_id AND r.created_at<=e.created_at AND e.created_at>=a.signed_at
 WHERE r.organizer_id=e.organizer_id AND NEW.created_at>=a.signed_at
   AND a.reward_share_bps IS NOT NULL AND a.scope_type IS NOT NULL AND a.signed_pdf_digest IS NOT NULL
   AND a.policy_version IS NOT NULL;
 IF NOT FOUND THEN RETURN NULL; END IF;
 eligible:=CASE p.scope_type
   WHEN 'first_campaign' THEN p.campaign_rank=1
   WHEN 'first_n_campaigns' THEN p.campaign_rank<=p.campaign_limit
   WHEN 'duration' THEN p.duration_unlimited OR NEW.created_at<p.signed_at+(p.duration_days||' days')::interval
   ELSE false END;
 IF NOT eligible THEN RETURN NULL; END IF;
 reward:=(NEW.amount_fcfa::bigint*p.reward_share_bps)/10000;
 IF reward<=0 THEN RETURN NULL; END IF;
 reward:=least(reward,NEW.commission_amount::bigint);
 INSERT INTO partner_commission_entries(partner_id,kind,payment_id,policy_version,commission_base_fcfa,nominal_base_fcfa,share_bps,amount_fcfa)
 VALUES(p.partner_id,'accrual',NEW.id,p.policy_version,NEW.commission_amount,NEW.amount_fcfa,p.reward_share_bps,reward)
 ON CONFLICT DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM partner_commission_entries WHERE payment_id=NEW.id AND partner_id=p.partner_id
   AND kind='accrual' AND amount_fcfa=reward AND policy_version=p.policy_version AND share_bps=p.reward_share_bps
   AND commission_base_fcfa=NEW.commission_amount AND nominal_base_fcfa=NEW.amount_fcfa) THEN RAISE EXCEPTION 'Partner commission replay mismatch'; END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS partner_commission_on_vote ON payments;
CREATE TRIGGER partner_commission_on_vote AFTER INSERT OR UPDATE OF status ON payments
 FOR EACH ROW EXECUTE FUNCTION vn_partner_commission_on_vote();

-- Existing organizer withdrawal book trigger is extended, not bypassed: partner
-- rows use their own payable/reserved liability accounts and never organizer funds.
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

REVOKE ALL ON partner_commission_entries FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON partner_commission_entries TO votenow_app;
GRANT USAGE,SELECT ON SEQUENCE partner_commission_entries_id_seq TO votenow_app;
GRANT SELECT,INSERT,UPDATE ON withdrawals TO votenow_app;

