-- Additif et idempotent : modèles d'apparence privés des organisateurs (STUDIO-08).
-- Copie de l'apparence uniquement ; une campagne n'y est jamais liée (suppression sans effet sur les campagnes).
CREATE TABLE IF NOT EXISTS user_presentation_templates (
 id varchar(26) PRIMARY KEY CHECK(id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name varchar(80) NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
 site_config jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS user_presentation_templates_user_idx ON user_presentation_templates(user_id) WHERE deleted_at IS NULL;
REVOKE ALL ON user_presentation_templates FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON user_presentation_templates TO votenow_app;
