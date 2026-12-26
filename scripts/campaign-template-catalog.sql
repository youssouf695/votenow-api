-- Additif et idempotent : modèles proposés à tous et modèle personnel lié à sa campagne.
-- base_template_id : état (retiré, par défaut) d'un modèle du catalogue intégré templates.json, sans copie du style.
-- site_config : copie figée du style d'un modèle d'organisateur (ni photo, ni logo, ni texte).
CREATE TABLE IF NOT EXISTS global_presentation_templates (
 id varchar(26) PRIMARY KEY CHECK(id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
 base_template_id varchar(40) UNIQUE,
 source_template_id varchar(26) REFERENCES user_presentation_templates(id) ON DELETE SET NULL,
 name varchar(80) CHECK(length(trim(name)) BETWEEN 1 AND 80),
 site_config jsonb,
 is_default boolean NOT NULL DEFAULT false,
 retired_at timestamptz,
 updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((base_template_id IS NULL)=(site_config IS NOT NULL AND name IS NOT NULL)),
 CHECK(NOT(is_default AND retired_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS global_presentation_templates_default_idx ON global_presentation_templates(is_default) WHERE is_default;
CREATE UNIQUE INDEX IF NOT EXISTS global_presentation_templates_source_idx ON global_presentation_templates(source_template_id) WHERE source_template_id IS NOT NULL;
REVOKE ALL ON global_presentation_templates FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON global_presentation_templates TO votenow_app;
-- Un modèle personnel par campagne, mis à jour à chaque publication.
ALTER TABLE user_presentation_templates ADD COLUMN IF NOT EXISTS event_id uuid REFERENCES events(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS user_presentation_templates_event_idx ON user_presentation_templates(event_id) WHERE event_id IS NOT NULL;
