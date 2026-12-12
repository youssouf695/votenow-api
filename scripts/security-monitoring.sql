CREATE TABLE IF NOT EXISTS security_monitoring_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 enabled boolean NOT NULL DEFAULT true,
 window_minutes integer NOT NULL DEFAULT 15 CHECK (window_minutes BETWEEN 1 AND 1440),
 pin_failures integer NOT NULL DEFAULT 5 CHECK (pin_failures BETWEEN 2 AND 100),
 payment_failures integer NOT NULL DEFAULT 5 CHECK (payment_failures BETWEEN 2 AND 100),
 withdrawal_attempts integer NOT NULL DEFAULT 5 CHECK (withdrawal_attempts BETWEEN 2 AND 100),
 unauthorized_attempts integer NOT NULL DEFAULT 10 CHECK (unauthorized_attempts BETWEEN 2 AND 200),
 updated_by uuid REFERENCES users(id), updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1
);
INSERT INTO security_monitoring_policy(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS security_events (
 id bigserial PRIMARY KEY, event_type text NOT NULL CHECK(event_type IN ('pin_failure','payment_failure','withdrawal_attempt','unauthorized_access')),
 user_id uuid REFERENCES users(id) ON DELETE SET NULL, subject_hash varchar(64), operation_id uuid,
 route_group text, metadata jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_events_detection_idx ON security_events(event_type,created_at,user_id,subject_hash);
CREATE TABLE IF NOT EXISTS security_alerts (
 id bigserial PRIMARY KEY, public_id char(26) NOT NULL UNIQUE, fingerprint varchar(64) NOT NULL UNIQUE,
 event_type text NOT NULL, severity text NOT NULL CHECK(severity IN ('low','medium','high')),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','dismissed','confirmed')),
 user_id uuid REFERENCES users(id) ON DELETE SET NULL, operation_id uuid, subject_hash varchar(64),
 occurrence_count integer NOT NULL, window_started_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL,
 evidence jsonb NOT NULL DEFAULT '{}', decision_reason text, decided_by uuid REFERENCES users(id), decided_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_alerts_queue_idx ON security_alerts(status,severity,created_at DESC);
CREATE TABLE IF NOT EXISTS security_alert_events (
 id bigserial PRIMARY KEY, alert_id bigint NOT NULL REFERENCES security_alerts(id) ON DELETE RESTRICT,
 actor_id uuid NOT NULL REFERENCES users(id), action text NOT NULL CHECK(action IN ('dismiss','confirm','suspend','reactivate')),
 reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS security_policy_events (
 id bigserial PRIMARY KEY, actor_id uuid NOT NULL REFERENCES users(id), previous jsonb NOT NULL, next jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION vn_security_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Historique de sécurité immuable' USING ERRCODE='23514'; END $$;
DROP TRIGGER IF EXISTS security_alert_events_immutable ON security_alert_events;
CREATE TRIGGER security_alert_events_immutable BEFORE UPDATE OR DELETE ON security_alert_events FOR EACH ROW EXECUTE FUNCTION vn_security_immutable();
DROP TRIGGER IF EXISTS security_policy_events_immutable ON security_policy_events;
CREATE TRIGGER security_policy_events_immutable BEFORE UPDATE OR DELETE ON security_policy_events FOR EACH ROW EXECUTE FUNCTION vn_security_immutable();
GRANT SELECT,INSERT,UPDATE ON security_monitoring_policy,security_alerts TO votenow_app;
GRANT SELECT,INSERT ON security_events,security_alert_events TO votenow_app;
GRANT SELECT,INSERT ON security_policy_events TO votenow_app;
GRANT USAGE,SELECT ON SEQUENCE security_events_id_seq,security_alerts_id_seq,security_alert_events_id_seq,security_policy_events_id_seq TO votenow_app;
