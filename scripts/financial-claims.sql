CREATE TABLE IF NOT EXISTS financial_claims (
 id varchar(26) PRIMARY KEY, organizer_id uuid NOT NULL REFERENCES users(id),
 event_id uuid REFERENCES events(id), operation_id uuid REFERENCES kpay_operations(id),
 reference text, subject text NOT NULL,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','working','documents','provider','resolved','closed')),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS financial_claims_owner ON financial_claims(organizer_id,id DESC);
CREATE TABLE IF NOT EXISTS financial_claim_messages (
 id varchar(26) PRIMARY KEY, claim_id varchar(26) NOT NULL REFERENCES financial_claims(id),
 actor_id uuid NOT NULL REFERENCES users(id), admin boolean NOT NULL, body text NOT NULL,
 status text, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS financial_claim_messages_thread ON financial_claim_messages(claim_id,id);
CREATE TABLE IF NOT EXISTS financial_claim_files (
 id varchar(26) PRIMARY KEY, claim_id varchar(26) NOT NULL REFERENCES financial_claims(id),
 actor_id uuid NOT NULL REFERENCES users(id), name text NOT NULL, mime text NOT NULL,
 content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 1048576),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS financial_claim_checks (
 id varchar(26) PRIMARY KEY, claim_id varchar(26) NOT NULL REFERENCES financial_claims(id),
 operation_id uuid NOT NULL REFERENCES kpay_operations(id), actor_id uuid NOT NULL REFERENCES users(id),
 provider text NOT NULL, evidence jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS financial_claim_mail (
 event_id varchar(26) NOT NULL, claim_id varchar(26) NOT NULL REFERENCES financial_claims(id),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','sent','failed')),
 PRIMARY KEY(event_id,user_id)
);
CREATE INDEX IF NOT EXISTS financial_claim_mail_pending ON financial_claim_mail(event_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS financial_claim_refunds (
 operation_id uuid PRIMARY KEY REFERENCES kpay_operations(id),
 id varchar(26) UNIQUE NOT NULL, claim_id varchar(26) NOT NULL REFERENCES financial_claims(id),
 actor_id uuid NOT NULL REFERENCES users(id), check_id varchar(26) NOT NULL REFERENCES financial_claim_checks(id),
 amount integer NOT NULL CHECK(amount>0), method text NOT NULL CHECK(method IN ('native','manual')),
 status text NOT NULL CHECK(status IN ('reserved','uncertain','pending','completed','failed')),
 reason text NOT NULL, category text NOT NULL,
 provider_ref text UNIQUE, external_proof text UNIQUE, funding_file varchar(26) REFERENCES financial_claim_files(id),
 proof_file varchar(26) REFERENCES financial_claim_files(id), decided_by uuid REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION vn_claim_credit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE operation uuid;
BEGIN
 IF TG_TABLE_NAME='payments' THEN
  IF NEW.status::text<>'success' THEN RETURN NEW; END IF;
  SELECT id INTO operation FROM kpay_operations WHERE kind='DEPOSIT' AND domain_id=NEW.id FOR UPDATE;
 ELSE
  IF NEW.source_kind<>'topup' THEN RETURN NEW; END IF;
  SELECT id INTO operation FROM kpay_operations WHERE kind='WALLET_TOPUP' AND domain_id=NEW.source_id FOR UPDATE;
 END IF;
 IF EXISTS (SELECT 1 FROM financial_claim_refunds WHERE operation_id=operation AND status<>'failed') THEN
  RAISE EXCEPTION 'Refund already reserved' USING ERRCODE='23514',CONSTRAINT='financial_claim_credit_guard';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS financial_claim_vote_guard ON payments;
CREATE TRIGGER financial_claim_vote_guard BEFORE UPDATE OF status ON payments FOR EACH ROW EXECUTE FUNCTION vn_claim_credit_guard();
DROP TRIGGER IF EXISTS financial_claim_topup_guard ON wallet_entries;
CREATE TRIGGER financial_claim_topup_guard BEFORE INSERT ON wallet_entries FOR EACH ROW EXECUTE FUNCTION vn_claim_credit_guard();
REVOKE ALL ON financial_claims,financial_claim_messages,financial_claim_files,financial_claim_checks,financial_claim_refunds,financial_claim_mail FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON financial_claims,financial_claim_refunds,financial_claim_mail TO votenow_app;
GRANT SELECT,INSERT ON financial_claim_messages,financial_claim_files,financial_claim_checks TO votenow_app;
ALTER TABLE financial_claim_files ADD COLUMN IF NOT EXISTS internal boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS financial_claim_refunds_funding_unique ON financial_claim_refunds(funding_file) WHERE funding_file IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS financial_claim_internal_evidence_unique
 ON financial_claim_files ((sha256(content))) WHERE internal;
