ALTER TABLE organizer_contract_settings
  ADD COLUMN IF NOT EXISTS default_variables jsonb NOT NULL DEFAULT '{}';
ALTER TABLE organizer_contract_settings ALTER COLUMN required SET DEFAULT true;
UPDATE organizer_contract_settings SET required=true WHERE singleton;

ALTER TABLE organizer_contracts
  ADD COLUMN IF NOT EXISTS commission_origin text,
  ADD COLUMN IF NOT EXISTS signer_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS signer_name text,
  ADD COLUMN IF NOT EXISTS signer_email text,
  ADD COLUMN IF NOT EXISTS signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS consents jsonb,
  ADD COLUMN IF NOT EXISTS signature_evidence jsonb,
  ADD COLUMN IF NOT EXISTS signed_pdf bytea,
  ADD COLUMN IF NOT EXISTS signed_pdf_digest char(64);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='organizer_contracts_commission_origin_check') THEN
    ALTER TABLE organizer_contracts ADD CONSTRAINT organizer_contracts_commission_origin_check
      CHECK(commission_origin IS NULL OR commission_origin IN ('standard','organizer','campaign'));
  END IF;
END $$;

ALTER TABLE organizer_contract_events ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE organizer_contract_events ADD COLUMN IF NOT EXISTS actor_label text;

ALTER TABLE organizer_contracts DROP CONSTRAINT IF EXISTS organizer_contracts_status_check;
ALTER TABLE organizer_contracts ADD CONSTRAINT organizer_contracts_status_check
  CHECK(status IN ('draft','pending','accepted','refused','cancelled','replaced','archived'));

CREATE OR REPLACE FUNCTION vn_contract_sealed() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE signed_columns text[] := ARRAY['status','signer_id','signer_name','signer_email','signed_at','consents','signature_evidence','signed_pdf','signed_pdf_digest'];
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Contract history is retained'; END IF;
 IF OLD.sent_at IS NOT NULL THEN
  IF OLD.status='pending' AND NEW.status='accepted' THEN
   IF (to_jsonb(OLD)-signed_columns) IS DISTINCT FROM (to_jsonb(NEW)-signed_columns)
      OR OLD.signed_at IS NOT NULL OR NEW.signed_at IS NULL OR NEW.signer_id IS NULL
      OR NEW.signer_name IS NULL OR NEW.signer_email IS NULL OR NEW.signed_pdf IS NULL
      OR NEW.signed_pdf_digest IS NULL OR length(NEW.signed_pdf_digest)<>64
      OR NEW.signature_evidence IS NULL OR NEW.consents IS DISTINCT FROM
        '{"read_full_contract":true,"authority":true,"financial_terms":true,"electronic_signature":true}'::jsonb
      OR NEW.signature_evidence->'consents' IS DISTINCT FROM NEW.consents
      OR NEW.signature_evidence->>'document_digest' IS DISTINCT FROM NEW.digest
      OR NEW.signature_evidence->>'signer_name' IS DISTINCT FROM NEW.signer_name
      OR NEW.signature_evidence->>'signer_email' IS DISTINCT FROM NEW.signer_email THEN
    RAISE EXCEPTION 'Invalid contract signature evidence';
   END IF;
  ELSIF (to_jsonb(OLD)-'status') IS DISTINCT FROM (to_jsonb(NEW)-'status') THEN
   RAISE EXCEPTION 'Sent contract is immutable';
  END IF;
 END IF;
 IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
  (OLD.status='draft' AND NEW.status IN ('pending','cancelled','archived')) OR
  (OLD.status='pending' AND NEW.status IN ('accepted','refused','cancelled','replaced')) OR
  (OLD.status IN ('accepted','refused','cancelled','replaced') AND NEW.status='archived')
 ) THEN RAISE EXCEPTION 'Invalid contract transition'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION vn_contract_before_publish() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE mandatory boolean; applicable organizer_contracts%ROWTYPE;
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
  IF applicable.status IS DISTINCT FROM 'accepted' OR applicable.organizer_id IS DISTINCT FROM NEW.organizer_id
     OR applicable.commission_rate IS DISTINCT FROM NEW.commission_rate OR applicable.signed_at IS NULL THEN
   RAISE EXCEPTION 'CONTRACT_REQUIRED' USING ERRCODE='23514',CONSTRAINT='organizer_contract_before_publish';
  END IF;
 END IF;
 NEW.contract_publication_recorded := true;
 RETURN NEW;
END $$;

REVOKE ALL ON organizer_contract_settings,organizer_contracts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON organizer_contracts TO votenow_app;
GRANT SELECT,UPDATE ON organizer_contract_settings TO votenow_app;
