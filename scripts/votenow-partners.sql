CREATE TABLE IF NOT EXISTS partner_agreement_templates (
 id varchar(26) PRIMARY KEY,
 title text NOT NULL,
 body text NOT NULL,
 created_by uuid REFERENCES users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 archived_at timestamptz
);
ALTER TABLE partner_agreement_templates ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE partner_agreement_templates ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT clock_timestamp();

CREATE TABLE IF NOT EXISTS partner_program_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,
 reward_share_bps integer NOT NULL DEFAULT 0 CHECK(reward_share_bps BETWEEN 0 AND 10000),
 scope_type text NOT NULL DEFAULT 'first_campaign' CHECK(scope_type IN ('first_campaign','first_n_campaigns','duration')),
 campaign_limit integer NOT NULL DEFAULT 1 CHECK(campaign_limit BETWEEN 1 AND 10000),
 duration_days integer,
 duration_unlimited boolean NOT NULL DEFAULT false,
 agreement_template_id varchar(26) REFERENCES partner_agreement_templates(id),
 effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((scope_type='duration' AND (duration_unlimited OR (duration_days IS NOT NULL AND duration_days BETWEEN 1 AND 36500))) OR
       (scope_type<>'duration' AND duration_days IS NULL AND duration_unlimited=false))
);
INSERT INTO partner_program_settings(singleton) VALUES(true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS partner_program_policy_versions (
 id varchar(26) PRIMARY KEY,
 version integer NOT NULL UNIQUE CHECK(version>0),
 enabled boolean NOT NULL,
 reward_share_bps integer NOT NULL CHECK(reward_share_bps BETWEEN 0 AND 10000),
 scope_type text NOT NULL CHECK(scope_type IN ('first_campaign','first_n_campaigns','duration')),
 campaign_limit integer NOT NULL CHECK(campaign_limit BETWEEN 1 AND 10000),
 duration_days integer,
 duration_unlimited boolean NOT NULL,
 agreement_template_id varchar(26),
 effective_at timestamptz NOT NULL,
 changed_by uuid NOT NULL REFERENCES users(id),
 reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 500),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS partner_program_policy_effective_idx ON partner_program_policy_versions(effective_at DESC,version DESC);


CREATE TABLE IF NOT EXISTS partners (
 id varchar(26) PRIMARY KEY,
 user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
 referral_code varchar(24) NOT NULL UNIQUE,
 status text NOT NULL DEFAULT 'pending_agreement' CHECK(status IN ('pending_agreement','active','suspended')),
 agreement_id varchar(26),
 joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS partner_policy_overrides (
 partner_id varchar(26) PRIMARY KEY REFERENCES partners(id) ON DELETE RESTRICT,
 reward_share_bps integer CHECK(reward_share_bps BETWEEN 0 AND 10000),
 scope_type text CHECK(scope_type IN ('first_campaign','first_n_campaigns','duration')),
 campaign_limit integer CHECK(campaign_limit BETWEEN 1 AND 10000),
 duration_days integer,
 duration_unlimited boolean,
 effective_at timestamptz NOT NULL,
 changed_by uuid NOT NULL REFERENCES users(id),
 reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 500)
);

CREATE TABLE IF NOT EXISTS partner_agreements (
 id varchar(26) PRIMARY KEY,
 partner_id varchar(26) NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
 version integer NOT NULL CHECK(version>0),
 template_id varchar(26) REFERENCES partner_agreement_templates(id) ON DELETE RESTRICT,
 title text NOT NULL,
 rendered text NOT NULL,
 digest char(64) NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','signed','replaced','archived')),
 sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 signer_id uuid REFERENCES users(id) ON DELETE RESTRICT,
 signer_name text,
 signer_email text,
 signed_at timestamptz,
 consents jsonb,
 signature_evidence jsonb,
 signed_pdf bytea,
 signed_pdf_digest char(64),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(partner_id,version),
 CHECK(status<>'signed' OR (signed_at IS NOT NULL AND signer_id IS NOT NULL AND consents IS NOT NULL AND signature_evidence IS NOT NULL AND signed_pdf IS NOT NULL AND length(signed_pdf_digest)=64))
);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='partners_agreement_fk') THEN
  ALTER TABLE partners ADD CONSTRAINT partners_agreement_fk FOREIGN KEY(agreement_id) REFERENCES partner_agreements(id) ON DELETE RESTRICT;
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS partner_agreements_owner_idx ON partner_agreements(partner_id,version DESC);

CREATE OR REPLACE FUNCTION vn_partner_agreement_sealed() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Partner agreement history is retained'; END IF;
 IF OLD.status='signed' THEN RAISE EXCEPTION 'Signed partner agreements are immutable'; END IF;
 IF OLD.status='pending' AND NEW.status='signed' THEN
  IF (to_jsonb(OLD)-'status'-'signer_id'-'signer_name'-'signer_email'-'signed_at'-'consents'-'signature_evidence'-'signed_pdf'-'signed_pdf_digest')
      IS DISTINCT FROM (to_jsonb(NEW)-'status'-'signer_id'-'signer_name'-'signer_email'-'signed_at'-'consents'-'signature_evidence'-'signed_pdf'-'signed_pdf_digest')
     OR NEW.signer_id IS NULL OR NEW.signer_name IS NULL OR NEW.signer_email IS NULL OR NEW.signed_at IS NULL OR NEW.signed_pdf IS NULL
     OR NOT coalesce(length(NEW.signed_pdf_digest)=64,false)
     OR NEW.consents IS DISTINCT FROM '{"read_full_contract":true,"authority":true,"financial_terms":true,"electronic_signature":true}'::jsonb
     OR NEW.signature_evidence->'consents' IS DISTINCT FROM NEW.consents
     OR NEW.signature_evidence->>'document_digest' IS DISTINCT FROM NEW.digest
     OR NEW.signature_evidence->>'pdf_digest' IS DISTINCT FROM NEW.signed_pdf_digest THEN
   RAISE EXCEPTION 'Invalid partner agreement signature evidence';
  END IF;
 ELSIF (to_jsonb(OLD)-'status') IS DISTINCT FROM (to_jsonb(NEW)-'status') THEN
  RAISE EXCEPTION 'Partner agreement is immutable';
 END IF;
 IF NEW.status IS DISTINCT FROM OLD.status AND NOT
   (OLD.status='pending' AND NEW.status IN ('signed','replaced','archived')) THEN
  RAISE EXCEPTION 'Invalid partner agreement transition';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS partner_agreement_sealed ON partner_agreements;
CREATE TRIGGER partner_agreement_sealed BEFORE UPDATE OR DELETE ON partner_agreements
 FOR EACH ROW EXECUTE FUNCTION vn_partner_agreement_sealed();

CREATE TABLE IF NOT EXISTS partner_referrals (
 id varchar(26) PRIMARY KEY,
 partner_id varchar(26) NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
 organizer_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
 source text NOT NULL CHECK(source IN ('link','code')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS partner_referrals_partner_idx ON partner_referrals(partner_id,created_at DESC);

CREATE OR REPLACE FUNCTION vn_partner_referral_guard() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE partner_user uuid; partner_status text;
BEGIN
 SELECT user_id,status INTO partner_user,partner_status FROM partners WHERE id=NEW.partner_id FOR KEY SHARE;
 IF partner_user IS NULL OR partner_status<>'active' OR partner_user=NEW.organizer_id THEN
  RAISE EXCEPTION 'Invalid partner referral' USING ERRCODE='23514',CONSTRAINT='partner_referral_guard';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS partner_referral_guard ON partner_referrals;
CREATE TRIGGER partner_referral_guard BEFORE INSERT OR UPDATE ON partner_referrals
 FOR EACH ROW EXECUTE FUNCTION vn_partner_referral_guard();

CREATE OR REPLACE FUNCTION vn_partner_activation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF NEW.status='active' AND (NEW.agreement_id IS NULL OR NOT EXISTS(
   SELECT 1 FROM partner_agreements a WHERE a.id=NEW.agreement_id AND a.partner_id=NEW.id AND a.status='signed')) THEN
  RAISE EXCEPTION 'A signed partner agreement is required' USING ERRCODE='23514',CONSTRAINT='partner_activation_requires_agreement';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS partner_activation_guard ON partners;
CREATE TRIGGER partner_activation_guard BEFORE INSERT OR UPDATE OF status,agreement_id ON partners
 FOR EACH ROW EXECUTE FUNCTION vn_partner_activation_guard();

CREATE TABLE IF NOT EXISTS partner_admin_events (
 id varchar(26) PRIMARY KEY,
 partner_id varchar(26) NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
 actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 action text NOT NULL CHECK(action IN ('suspended','reactivated')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 500),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS partner_admin_events_history_idx ON partner_admin_events(partner_id,created_at DESC);

CREATE TABLE IF NOT EXISTS partner_notifications (
 id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
 partner_id varchar(26) NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('new_referral','campaign_published','campaign_ending_soon')),
 event_id uuid REFERENCES events(id) ON DELETE RESTRICT,
 organizer_id uuid REFERENCES users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 read_at timestamptz,
 UNIQUE(partner_id,kind,event_id,organizer_id)
);
CREATE INDEX IF NOT EXISTS partner_notifications_inbox_idx ON partner_notifications(partner_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS partner_notifications_referral_once_idx
 ON partner_notifications(partner_id,organizer_id) WHERE kind='new_referral';
CREATE UNIQUE INDEX IF NOT EXISTS partner_notifications_campaign_once_idx
 ON partner_notifications(partner_id,kind,event_id) WHERE event_id IS NOT NULL;

CREATE OR REPLACE FUNCTION vn_partner_campaign_published() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status='active' AND NEW.archived_at IS NULL THEN
   INSERT INTO partner_notifications(partner_id,kind,event_id,organizer_id)
   SELECT r.partner_id,'campaign_published',NEW.id,NEW.organizer_id FROM partner_referrals r
    JOIN partners p ON p.id=r.partner_id WHERE r.organizer_id=NEW.organizer_id AND p.status='active' ON CONFLICT DO NOTHING;
  END IF;
 ELSIF NEW.status='active' AND OLD.status IS DISTINCT FROM 'active' AND NEW.archived_at IS NULL THEN
  INSERT INTO partner_notifications(partner_id,kind,event_id,organizer_id)
  SELECT r.partner_id,'campaign_published',NEW.id,NEW.organizer_id
  FROM partner_referrals r JOIN partners p ON p.id=r.partner_id
  WHERE r.organizer_id=NEW.organizer_id AND p.status='active'
  ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS partner_campaign_published ON events;
CREATE TRIGGER partner_campaign_published AFTER INSERT OR UPDATE OF status,archived_at ON events
 FOR EACH ROW EXECUTE FUNCTION vn_partner_campaign_published();

REVOKE ALL ON partner_program_settings,partner_program_policy_versions,partner_agreement_templates,partners,partner_policy_overrides,partner_agreements,partner_referrals,partner_admin_events,partner_notifications FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON partner_program_settings,partner_program_policy_versions,partner_agreement_templates,partners,partner_policy_overrides,partner_agreements,partner_referrals,partner_admin_events TO votenow_app;
GRANT SELECT,INSERT,UPDATE ON partner_notifications TO votenow_app;
GRANT USAGE,SELECT ON SEQUENCE partner_notifications_id_seq TO votenow_app;
