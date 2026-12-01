CREATE TABLE IF NOT EXISTS commercial_commission_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 default_rate numeric(5,2) NOT NULL DEFAULT 15.00 CHECK(default_rate BETWEEN 0 AND 50),
 updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO commercial_commission_settings(singleton,default_rate) VALUES(true,15.00) ON CONFLICT(singleton) DO NOTHING;
ALTER TABLE users ADD COLUMN IF NOT EXISTS commission_rate_override numeric(5,2) CHECK(commission_rate_override BETWEEN 0 AND 50);
ALTER TABLE events ADD COLUMN IF NOT EXISTS commission_rate_override numeric(5,2) CHECK(commission_rate_override BETWEEN 0 AND 50);
-- Existing event rates are retained as explicit campaign rates; no historic rate is recalculated.
UPDATE events SET commission_rate_override=commission_rate WHERE commission_rate_override IS NULL;
REVOKE ALL ON commercial_commission_settings FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE ON commercial_commission_settings TO votenow_app;
GRANT SELECT,UPDATE (commission_rate_override) ON users TO votenow_app;
GRANT SELECT,UPDATE (commission_rate_override) ON events TO votenow_app;
