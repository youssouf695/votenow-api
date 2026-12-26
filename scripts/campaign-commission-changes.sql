-- Avenants de commission : une proposition ou un changement appliqué, avec l'argent déplacé. Les votes et contrats d'origine ne changent pas.
CREATE TABLE IF NOT EXISTS campaign_commission_changes (
 id varchar(26) PRIMARY KEY CHECK(char_length(id)=26),
 entry_id uuid NOT NULL UNIQUE,
 event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
 organizer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 contract_id varchar(26) REFERENCES organizer_contracts(id) ON DELETE RESTRICT,
 old_rate numeric(5,2) NOT NULL CHECK(old_rate BETWEEN 0 AND 50),
 new_rate numeric(5,2) NOT NULL CHECK(new_rate BETWEEN 0 AND 50),
 scope text NOT NULL CHECK(scope IN ('next','all')),
 status text NOT NULL CHECK(status IN ('pending','applied','refused','cancelled')),
 agreement_required boolean NOT NULL,
 proposed_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 decided_by uuid REFERENCES users(id) ON DELETE RESTRICT,
 decided_at timestamptz,
 -- Votes payés concernés, puis commission déplacée : positif vers VoteNow, négatif vers l'organisateur.
 base_fcfa bigint NOT NULL DEFAULT 0 CHECK(base_fcfa>=0),
 adjustment_fcfa bigint NOT NULL DEFAULT 0,
 document text, digest char(64),
 claim_id varchar(26) REFERENCES financial_claims(id) ON DELETE RESTRICT,
 CHECK((status='pending')=(decided_at IS NULL)),
 CHECK(status='applied' OR (adjustment_fcfa=0 AND document IS NULL)),
 CHECK(status<>'applied' OR (document IS NOT NULL AND digest IS NOT NULL)),
 CHECK(scope='all' OR adjustment_fcfa=0)
);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_commission_changes_pending ON campaign_commission_changes(event_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS campaign_commission_changes_event ON campaign_commission_changes(event_id,id DESC);

CREATE OR REPLACE FUNCTION vn_guard_commission_change() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Commission history is retained'; END IF;
 IF OLD.status<>'pending' OR ROW(NEW.id,NEW.entry_id,NEW.event_id,NEW.organizer_id,NEW.old_rate,NEW.new_rate,NEW.scope,NEW.agreement_required,NEW.proposed_by,NEW.proposed_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.entry_id,OLD.event_id,OLD.organizer_id,OLD.old_rate,OLD.new_rate,OLD.scope,OLD.agreement_required,OLD.proposed_by,OLD.proposed_at) THEN
  RAISE EXCEPTION 'Commission change is immutable';
 END IF;
 -- Une hausse acceptée l'est par l'organisateur lui-même.
 IF NEW.status='applied' AND NEW.agreement_required AND NEW.decided_by IS DISTINCT FROM NEW.organizer_id THEN
  RAISE EXCEPTION 'Commission rise requires the organizer';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS campaign_commission_changes_guard ON campaign_commission_changes;
CREATE TRIGGER campaign_commission_changes_guard BEFORE UPDATE OR DELETE ON campaign_commission_changes FOR EACH ROW EXECUTE FUNCTION vn_guard_commission_change();

-- Une campagne signée puis modifiée par avenant avant sa publication reste publiable.
CREATE OR REPLACE FUNCTION vn_contract_before_publish() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE mandatory boolean; applicable organizer_contracts%ROWTYPE; agreed numeric;
BEGIN
 IF TG_OP='UPDATE' THEN
  NEW.contract_publication_recorded := OLD.contract_publication_recorded;
 ELSE
  NEW.contract_publication_recorded := false;
 END IF;
 IF NEW.contract_publication_recorded OR NEW.archived_at IS NOT NULL OR NEW.status NOT IN ('active','closed') THEN
  RETURN NEW;
 END IF;
 SELECT required INTO mandatory FROM organizer_contract_settings WHERE singleton FOR SHARE;
 IF mandatory THEN
  SELECT * INTO applicable FROM organizer_contracts WHERE event_id=NEW.id AND sent_at IS NOT NULL
  ORDER BY version DESC LIMIT 1;
  SELECT c.new_rate INTO agreed FROM campaign_commission_changes c
   WHERE c.event_id=NEW.id AND c.status='applied' AND c.contract_id=applicable.id ORDER BY c.id DESC LIMIT 1;
  IF applicable.status IS DISTINCT FROM 'accepted' OR applicable.organizer_id IS DISTINCT FROM NEW.organizer_id
     OR coalesce(agreed,applicable.commission_rate) IS DISTINCT FROM NEW.commission_rate OR applicable.signed_at IS NULL THEN
   RAISE EXCEPTION 'CONTRACT_REQUIRED' USING ERRCODE='23514',CONSTRAINT='organizer_contract_before_publish';
  END IF;
 END IF;
 NEW.contract_publication_recorded := true;
 RETURN NEW;
END $$;

REVOKE ALL ON campaign_commission_changes FROM PUBLIC;
DO $$ DECLARE target text; BEGIN
 FOREACH target IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=target) THEN EXECUTE format('REVOKE ALL ON campaign_commission_changes FROM %I',target); END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='votenow_app') THEN
  GRANT SELECT,INSERT,UPDATE ON campaign_commission_changes TO votenow_app;
 END IF;
END $$;
