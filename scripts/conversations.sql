ALTER TABLE financial_claims ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'payment';
ALTER TABLE financial_claims ADD COLUMN IF NOT EXISTS priority smallint NOT NULL DEFAULT 2 CHECK(priority BETWEEN 1 AND 3);
ALTER TABLE financial_claims ADD COLUMN IF NOT EXISTS assigned_admin uuid REFERENCES users(id);
ALTER TABLE financial_claims ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE financial_claims ADD COLUMN IF NOT EXISTS last_activity_at timestamptz NOT NULL DEFAULT now();
UPDATE financial_claims SET last_activity_at=updated_at;
UPDATE financial_claims c SET category=CASE o.kind WHEN 'PAYOUT' THEN 'withdrawal' WHEN 'WALLET_TOPUP' THEN 'wallet_card' ELSE 'payment' END
 FROM kpay_operations o WHERE c.operation_id=o.id AND c.category='payment';
ALTER TABLE financial_claim_messages ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE financial_claim_messages ADD COLUMN IF NOT EXISTS author_role text CHECK(author_role IN ('user','admin','system'));
ALTER TABLE financial_claim_messages ADD COLUMN IF NOT EXISTS idempotency_key varchar(64);
ALTER TABLE financial_claim_messages ADD COLUMN IF NOT EXISTS system_event text;
ALTER TABLE financial_claim_mail ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
UPDATE financial_claim_messages SET author_role=CASE WHEN status IS NOT NULL AND admin THEN 'system' WHEN admin THEN 'admin' ELSE 'user' END,
 system_event=CASE WHEN status IS NOT NULL AND admin THEN 'state_change' ELSE system_event END WHERE author_role IS NULL;
ALTER TABLE financial_claim_messages ALTER COLUMN author_role SET NOT NULL;
DO $$ BEGIN ALTER TABLE financial_claim_messages ADD CONSTRAINT conversation_author_valid CHECK(author_role='system' OR actor_id IS NOT NULL); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE OR REPLACE FUNCTION vn_conversation_message_compat() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.author_role IS NULL THEN NEW.author_role:=CASE WHEN NEW.status IS NOT NULL AND NEW.admin THEN 'system' WHEN NEW.admin THEN 'admin' ELSE 'user' END; END IF;
 IF NEW.author_role='system' AND NEW.system_event IS NULL THEN NEW.system_event:='state_change'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS conversation_message_compat ON financial_claim_messages;
CREATE TRIGGER conversation_message_compat BEFORE INSERT ON financial_claim_messages FOR EACH ROW EXECUTE FUNCTION vn_conversation_message_compat();
CREATE OR REPLACE FUNCTION vn_conversation_activity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN UPDATE financial_claims SET last_activity_at=NEW.created_at,updated_at=NEW.created_at WHERE id=NEW.claim_id; RETURN NEW; END $$;
DROP TRIGGER IF EXISTS conversation_message_activity ON financial_claim_messages;
CREATE TRIGGER conversation_message_activity AFTER INSERT ON financial_claim_messages FOR EACH ROW EXECUTE FUNCTION vn_conversation_activity();
CREATE UNIQUE INDEX IF NOT EXISTS conversation_message_idempotency ON financial_claim_messages(claim_id,actor_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversation_activity_idx ON financial_claims(last_activity_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS conversation_category_status_idx ON financial_claims(category,status,priority,last_activity_at DESC);
DO $$ BEGIN ALTER TABLE financial_claims ADD CONSTRAINT conversation_category_valid CHECK(category IN ('account','campaign','vote','payment','withdrawal','wallet_card','partnership','technical','other')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS financial_claim_reads (
 claim_id varchar(26) NOT NULL REFERENCES financial_claims(id) ON DELETE CASCADE,
 reader_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 last_message_id varchar(26), read_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(claim_id,reader_id)
);
CREATE TABLE IF NOT EXISTS financial_claim_message_files (
 message_id varchar(26) NOT NULL REFERENCES financial_claim_messages(id) ON DELETE CASCADE,
 file_id varchar(26) NOT NULL REFERENCES financial_claim_files(id) ON DELETE RESTRICT,
 PRIMARY KEY(message_id,file_id),UNIQUE(file_id)
);
CREATE TABLE IF NOT EXISTS conversation_admin_audit (
 id bigserial PRIMARY KEY, conversation_id varchar(26) NOT NULL REFERENCES financial_claims(id),
 actor_id uuid NOT NULL REFERENCES users(id), action text NOT NULL, reason text,
 previous jsonb NOT NULL DEFAULT '{}', next jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversation_admin_audit_idx ON conversation_admin_audit(conversation_id,id DESC);
CREATE OR REPLACE FUNCTION vn_conversation_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Historique conversation immuable' USING ERRCODE='23514'; END $$;
DROP TRIGGER IF EXISTS conversation_admin_audit_immutable ON conversation_admin_audit;
CREATE TRIGGER conversation_admin_audit_immutable BEFORE UPDATE OR DELETE ON conversation_admin_audit FOR EACH ROW EXECUTE FUNCTION vn_conversation_audit_immutable();
REVOKE ALL ON financial_claim_reads,financial_claim_message_files,conversation_admin_audit FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON financial_claims,financial_claim_messages,financial_claim_mail,financial_claim_reads,financial_claim_message_files,conversation_admin_audit TO votenow_app;
GRANT USAGE,SELECT ON SEQUENCE conversation_admin_audit_id_seq TO votenow_app;
