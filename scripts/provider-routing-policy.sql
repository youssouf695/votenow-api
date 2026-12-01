CREATE TABLE IF NOT EXISTS provider_routing_policy(
 id uuid PRIMARY KEY CHECK(id='7a59d9be-0f9f-492e-ba89-f0beb1c27b5b'),
 failure_threshold integer NOT NULL CHECK(failure_threshold BETWEEN 1 AND 100),
 cooldown_seconds integer NOT NULL CHECK(cooldown_seconds BETWEEN 5 AND 86400),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO provider_routing_policy(id,failure_threshold,cooldown_seconds)
 VALUES('7a59d9be-0f9f-492e-ba89-f0beb1c27b5b',3,120) ON CONFLICT(id) DO NOTHING;
ALTER TABLE provider_capabilities ADD COLUMN IF NOT EXISTS contract_confirmed boolean NOT NULL DEFAULT false;
REVOKE ALL ON provider_routing_policy FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE ON provider_routing_policy TO votenow_app;
