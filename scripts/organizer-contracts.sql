CREATE TABLE IF NOT EXISTS organizer_contract_templates (
 id varchar(26) PRIMARY KEY, title text NOT NULL, body text NOT NULL, archived_at timestamptz
);
CREATE TABLE IF NOT EXISTS organizer_contract_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 required boolean NOT NULL DEFAULT false,
 default_template varchar(26) REFERENCES organizer_contract_templates(id),
 platform jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO organizer_contract_settings DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS organizer_contracts (
 id varchar(26) PRIMARY KEY,
 event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
 organizer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 version integer NOT NULL CHECK(version>0),
 title text NOT NULL, body text NOT NULL, variables jsonb NOT NULL,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending','accepted','refused','cancelled','archived')),
 created_at timestamptz NOT NULL DEFAULT now(),
 sent_at timestamptz, rendered text, digest char(64), commission_rate numeric(5,2),
 UNIQUE(event_id,version),
 CHECK(sent_at IS NULL OR (rendered IS NOT NULL AND digest IS NOT NULL AND commission_rate IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS organizer_contracts_owner_idx ON organizer_contracts (organizer_id, id DESC);
CREATE TABLE IF NOT EXISTS organizer_contract_events (
 id varchar(26) PRIMARY KEY, contract_id varchar(26) NOT NULL REFERENCES organizer_contracts(id),
 action text NOT NULL, actor_id uuid NOT NULL REFERENCES users(id), document_digest char(64),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS organizer_contract_events_history_idx ON organizer_contract_events (contract_id,id);
CREATE OR REPLACE FUNCTION vn_contract_sealed() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Contract history is retained'; END IF;
 IF OLD.sent_at IS NOT NULL AND (to_jsonb(OLD)-'status') IS DISTINCT FROM (to_jsonb(NEW)-'status') THEN
  RAISE EXCEPTION 'Sent contract is immutable';
 END IF;
 IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
  (OLD.status='draft' AND NEW.status IN ('pending','cancelled','archived')) OR
  (OLD.status='pending' AND NEW.status IN ('accepted','refused','cancelled')) OR
  (OLD.status IN ('accepted','refused','cancelled') AND NEW.status='archived')
 ) THEN RAISE EXCEPTION 'Invalid contract transition'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS organizer_contract_sealed ON organizer_contracts;
CREATE TRIGGER organizer_contract_sealed BEFORE UPDATE OR DELETE ON organizer_contracts
 FOR EACH ROW EXECUTE FUNCTION vn_contract_sealed();
CREATE OR REPLACE FUNCTION vn_contract_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Contract history is immutable'; END $$;
DROP TRIGGER IF EXISTS organizer_contract_history_immutable ON organizer_contract_events;
CREATE TRIGGER organizer_contract_history_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON organizer_contract_events
 FOR EACH STATEMENT EXECUTE FUNCTION vn_contract_history_immutable();
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='events'::regclass
   AND attname='contract_publication_recorded' AND NOT attisdropped) THEN
  ALTER TABLE events ADD COLUMN contract_publication_recorded boolean NOT NULL DEFAULT false;
  UPDATE events SET contract_publication_recorded=true WHERE status IN ('active','paused','closed');
 END IF;
END $$;
CREATE OR REPLACE FUNCTION vn_contract_before_publish() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE mandatory boolean; applicable organizer_contracts%ROWTYPE;
BEGIN
 NEW.contract_publication_recorded := TG_OP='UPDATE' AND OLD.contract_publication_recorded;
 IF NEW.contract_publication_recorded OR NEW.archived_at IS NOT NULL OR NEW.status NOT IN ('active','closed') THEN
  RETURN NEW;
 END IF;
 SELECT required INTO mandatory FROM organizer_contract_settings WHERE singleton FOR SHARE;
 IF mandatory THEN
  SELECT * INTO applicable FROM organizer_contracts WHERE event_id=NEW.id AND sent_at IS NOT NULL
  ORDER BY version DESC LIMIT 1;
  IF applicable.status IS DISTINCT FROM 'accepted' OR applicable.organizer_id IS DISTINCT FROM NEW.organizer_id
     OR applicable.commission_rate IS DISTINCT FROM NEW.commission_rate THEN
   RAISE EXCEPTION 'CONTRACT_REQUIRED' USING ERRCODE='23514',CONSTRAINT='organizer_contract_before_publish';
  END IF;
 END IF;
 NEW.contract_publication_recorded := true;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS organizer_contract_before_publish ON events;
CREATE TRIGGER organizer_contract_before_publish BEFORE INSERT OR UPDATE OF status,archived_at,contract_publication_recorded ON events
 FOR EACH ROW EXECUTE FUNCTION vn_contract_before_publish();
REVOKE ALL ON organizer_contract_templates,organizer_contract_settings,organizer_contracts,organizer_contract_events
 FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON organizer_contract_templates,organizer_contracts TO votenow_app;
GRANT SELECT,UPDATE ON organizer_contract_settings TO votenow_app;
GRANT SELECT,INSERT ON organizer_contract_events TO votenow_app;
