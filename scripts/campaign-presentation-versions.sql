-- Additif et idempotent : historique des configurations visuelles publiées (STUDIO-07bis).
CREATE TABLE IF NOT EXISTS campaign_presentation_versions (
 id varchar(26) PRIMARY KEY CHECK(id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
 event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
 version integer NOT NULL CHECK(version>0),
 site_config jsonb NOT NULL,
 published_by uuid REFERENCES users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(event_id,version)
);
CREATE INDEX IF NOT EXISTS campaign_presentation_versions_author_idx ON campaign_presentation_versions(published_by);
REVOKE ALL ON campaign_presentation_versions FROM PUBLIC;
GRANT SELECT,INSERT ON campaign_presentation_versions TO votenow_app;
