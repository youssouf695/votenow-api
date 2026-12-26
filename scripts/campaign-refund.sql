-- Remboursement des votants d'une campagne et dettes d'organisateur. Additif : sans remboursement lancé, rien ne change.
DO $$ BEGIN
 IF to_regclass('campaign_controls') IS NULL OR to_regprocedure('vn_book_post(text,uuid,uuid,text,uuid,bigint,jsonb)') IS NULL THEN
  RAISE EXCEPTION 'Campaign refunds require the campaign control and financial book migrations';
 END IF;
END $$;

-- Ce qu'un organisateur doit encore, réglé par ses gains. refund bloque l'envoi aux votants, refund_fee non.
CREATE TABLE IF NOT EXISTS organizer_debts (
 id uuid PRIMARY KEY,
 organizer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('refund','refund_fee','commission')),
 amount_fcfa bigint NOT NULL CHECK(amount_fcfa>0),
 paid_fcfa bigint NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(paid_fcfa BETWEEN 0 AND amount_fcfa),
 UNIQUE(event_id,kind)
);
CREATE INDEX IF NOT EXISTS organizer_debts_open ON organizer_debts(organizer_id) WHERE paid_fcfa<amount_fcfa;
CREATE TABLE IF NOT EXISTS organizer_debt_payments (
 id uuid PRIMARY KEY,
 debt_id uuid NOT NULL REFERENCES organizer_debts(id) ON DELETE RESTRICT,
 event_id uuid REFERENCES events(id) ON DELETE RESTRICT,
 amount_fcfa bigint NOT NULL CHECK(amount_fcfa>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS organizer_debt_payments_debt ON organizer_debt_payments(debt_id);
DROP TRIGGER IF EXISTS organizer_debt_payments_immutable ON organizer_debt_payments;
CREATE TRIGGER organizer_debt_payments_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON organizer_debt_payments
 FOR EACH STATEMENT EXECUTE FUNCTION vn_financial_immutable();

CREATE TABLE IF NOT EXISTS campaign_refunds (
 event_id uuid PRIMARY KEY REFERENCES events(id) ON DELETE RESTRICT,
 id uuid NOT NULL UNIQUE,
 organizer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 started_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 status text NOT NULL DEFAULT 'collecting' CHECK(status IN ('collecting','sending','done')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 completed_at timestamptz
);
-- Un envoi rend en une fois tous les paiements faits par un même numéro.
CREATE TABLE IF NOT EXISTS campaign_refund_transfers (
 id uuid PRIMARY KEY,
 public_id varchar(26) NOT NULL UNIQUE CHECK(char_length(public_id)=26),
 event_id uuid NOT NULL REFERENCES campaign_refunds(event_id) ON DELETE RESTRICT,
 phone text NOT NULL,
 method text NOT NULL CHECK(method IN ('mtn_momo','orange_money')),
 amount_fcfa bigint NOT NULL CHECK(amount_fcfa>0),
 status text NOT NULL CHECK(status IN ('pending','manual','sending','failed','replaced','done')),
 error_code text,
 reference text CHECK(char_length(reference) BETWEEN 4 AND 100),
 closed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
 attempted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS campaign_refund_transfers_event ON campaign_refund_transfers(event_id,status);
CREATE INDEX IF NOT EXISTS campaign_refund_transfers_queue ON campaign_refund_transfers(attempted_at) WHERE status IN ('pending','sending');
-- Un paiement n'est rendu qu'une fois : la clé primaire le garantit.
CREATE TABLE IF NOT EXISTS campaign_refund_items (
 payment_id uuid PRIMARY KEY REFERENCES payments(id) ON DELETE RESTRICT,
 event_id uuid NOT NULL REFERENCES campaign_refunds(event_id) ON DELETE RESTRICT,
 amount_fcfa bigint NOT NULL CHECK(amount_fcfa>0),
 wallet_id uuid REFERENCES wallet_accounts(id) ON DELETE RESTRICT,
 phone text, method text,
 transfer_id uuid REFERENCES campaign_refund_transfers(id) ON DELETE RESTRICT,
 returned_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((wallet_id IS NULL)<>(phone IS NULL))
);
CREATE INDEX IF NOT EXISTS campaign_refund_items_event ON campaign_refund_items(event_id) WHERE returned_at IS NULL;
CREATE INDEX IF NOT EXISTS campaign_refund_items_transfer ON campaign_refund_items(transfer_id);

-- Un paiement pris en charge par un remboursement a déjà quitté le solde : il n'y est plus à geler.
CREATE OR REPLACE FUNCTION vn_frozen_unallocated(owner uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
 SELECT coalesce(sum(p.net_to_organizer),0)::bigint FROM campaign_controls c JOIN events e ON e.id=c.event_id
  JOIN payments p ON p.event_id=e.id AND p.status='success'
 WHERE e.organizer_id=owner AND c.funds IN ('frozen','refunding')
  AND NOT EXISTS(SELECT 1 FROM financial_book b WHERE b.kind='campaign_allocation' AND b.source_id=p.id)
  AND NOT EXISTS(SELECT 1 FROM campaign_refund_items i WHERE i.payment_id=p.id)
$$;

-- Tant que des votants attendent leur argent, rien ne sort du solde de l'organisateur.
CREATE OR REPLACE FUNCTION vn_guard_organizer_debt() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item jsonb:=to_jsonb(NEW);
BEGIN
 IF item->>'partner_id' IS NOT NULL OR coalesce((item->>'platform')::boolean,false) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NOT (OLD.status::text='pending' AND NEW.status::text IN ('processing','done')) THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM organizer_debts d WHERE d.organizer_id=NEW.organizer_id AND d.kind IN ('refund','refund_fee') AND d.paid_fcfa<d.amount_fcfa) THEN
  RAISE EXCEPTION 'Organizer debt outstanding' USING ERRCODE='23514',CONSTRAINT='organizer_debt_outstanding';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS withdrawals_organizer_debt ON withdrawals;
CREATE TRIGGER withdrawals_organizer_debt BEFORE INSERT OR UPDATE OF status ON withdrawals
 FOR EACH ROW EXECUTE FUNCTION vn_guard_organizer_debt();
DROP TRIGGER IF EXISTS card_transfers_organizer_debt ON wallet_internal_transfers;
CREATE TRIGGER card_transfers_organizer_debt BEFORE INSERT ON wallet_internal_transfers
 FOR EACH ROW EXECUTE FUNCTION vn_guard_organizer_debt();

-- Une campagne dont les votants sont remboursés ne revient jamais en ligne.
CREATE OR REPLACE FUNCTION vn_guard_refunded_campaign() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF OLD.funds='refunding' AND NEW.funds<>'refunding' THEN
  RAISE EXCEPTION 'Campaign refund started' USING ERRCODE='23514',CONSTRAINT='campaign_refund_final';
 END IF;
 IF NEW.funds='refunding' AND NEW.state='online' THEN
  RAISE EXCEPTION 'Campaign refund started' USING ERRCODE='23514',CONSTRAINT='campaign_refund_final';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS campaign_refund_final ON campaign_controls;
CREATE TRIGGER campaign_refund_final BEFORE UPDATE ON campaign_controls FOR EACH ROW EXECUTE FUNCTION vn_guard_refunded_campaign();

DO $$ DECLARE target text; item text; BEGIN
 FOREACH item IN ARRAY ARRAY['organizer_debts','organizer_debt_payments','campaign_refunds','campaign_refund_transfers','campaign_refund_items'] LOOP
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',item);
  FOREACH target IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=target) THEN EXECUTE format('REVOKE ALL ON %I FROM %I',item,target); END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='votenow_app') THEN
   EXECUTE format('GRANT SELECT,INSERT%s ON %I TO votenow_app',CASE WHEN item='organizer_debt_payments' THEN '' ELSE ',UPDATE' END,item);
  END IF;
 END LOOP;
END $$;
