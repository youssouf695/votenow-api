-- Ce que chaque administrateur a déjà vu dans les icônes de l'en-tête.
-- item_key='*' : tout ce qui précède seen_at est vu ; sinon un élément précis.
CREATE TABLE IF NOT EXISTS admin_inbox_seen (
 admin_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 topic text NOT NULL CHECK(topic IN ('users','campaigns','alerts')),
 item_key varchar(100) NOT NULL,
 seen_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(admin_id,topic,item_key)
);
REVOKE ALL ON admin_inbox_seen FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON admin_inbox_seen FROM %I',r); END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='votenow_app') THEN GRANT SELECT,INSERT,UPDATE,DELETE ON admin_inbox_seen TO votenow_app; END IF;
END $$;
-- Les nouveautés d'avant l'installation ne sont pas annoncées, sauf celles de la dernière semaine.
INSERT INTO admin_inbox_seen(admin_id,topic,item_key,seen_at)
 SELECT u.id,t.topic,'*',now()-interval '7 days' FROM users u CROSS JOIN (VALUES('users'),('campaigns')) t(topic) WHERE u.role='admin'
 ON CONFLICT DO NOTHING;
