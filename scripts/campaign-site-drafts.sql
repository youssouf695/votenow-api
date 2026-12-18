-- Additif et idempotent : brouillon privé de l'éditeur de site, par utilisateur et campagne (STUDIO-07quater).
-- N'est jamais lu par le site public ; seule la publication volontaire (PUT /events/:id/site) modifie la campagne.
CREATE TABLE IF NOT EXISTS campaign_site_drafts (
 event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 data jsonb NOT NULL,
 base_version integer NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(event_id,user_id)
);
CREATE INDEX IF NOT EXISTS campaign_site_drafts_user_idx ON campaign_site_drafts(user_id);
REVOKE ALL ON campaign_site_drafts FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON campaign_site_drafts TO votenow_app;
