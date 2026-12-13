CREATE TABLE IF NOT EXISTS admin_outreach_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 official_whatsapp varchar(32) NOT NULL DEFAULT '',
 welcome_message_fr text NOT NULL,
 welcome_message_en text NOT NULL,
 campaign_message_fr text NOT NULL,
 campaign_message_en text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_by uuid REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO admin_outreach_settings(singleton,official_whatsapp,welcome_message_fr,welcome_message_en,campaign_message_fr,campaign_message_en)
VALUES(true,'',
$$Bonjour {{first_name}} 👋

Bienvenue sur VoteNow !

Notre équipe est à votre disposition pour vous accompagner, que ce soit pour participer à un vote ou organiser votre propre campagne.

N'hésitez pas à nous écrire directement sur ce numéro si vous avez besoin d'assistance.

Au plaisir d'échanger avec vous !

L'équipe VoteNow$$,
$$Hello {{first_name}} 👋

Welcome to VoteNow!

Our team is here to help you, whether you want to take part in a vote or organize your own campaign.

Feel free to message us directly on this number if you need any assistance.

We look forward to hearing from you!

The VoteNow team$$,
$$Bonjour {{first_name}} 👋

Félicitations pour la création de votre première campagne sur VoteNow ! 🎉

Nous sommes disponibles pour vous accompagner dans la mise en place et le lancement de votre campagne « {{campaign_name}} ».

Avez-vous besoin d'un coup de main pour la finaliser ?

N'hésitez pas à nous écrire ici.

L'équipe VoteNow$$,
$$Hello {{first_name}} 👋

Congratulations on creating your first campaign on VoteNow! 🎉

We are here to help you set up and launch your campaign “{{campaign_name}}”.

Would you like a hand getting it ready?

Feel free to message us here.

The VoteNow team$$)
ON CONFLICT(singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS user_contact_preferences (
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 whatsapp_allowed boolean NOT NULL DEFAULT false,
 preferred_language varchar(2) NOT NULL DEFAULT 'fr' CHECK(preferred_language IN ('fr','en')),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS admin_outreach_notifications (
 id varchar(26) PRIMARY KEY CHECK(id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
 event_type text NOT NULL CHECK(event_type IN ('signup','first_campaign')),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 event_id uuid REFERENCES events(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 contact_confirmed_at timestamptz,
 contacted_by uuid REFERENCES users(id) ON DELETE SET NULL,
 CHECK((event_type='signup' AND event_id IS NULL) OR (event_type='first_campaign' AND event_id IS NOT NULL)),
 CHECK((contact_confirmed_at IS NULL AND contacted_by IS NULL) OR (contact_confirmed_at IS NOT NULL AND contacted_by IS NOT NULL)),
 UNIQUE(event_type,user_id)
);
CREATE INDEX IF NOT EXISTS admin_outreach_recent_idx ON admin_outreach_notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS admin_outreach_campaign_idx ON admin_outreach_notifications(event_id) WHERE event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS admin_outreach_reads (
 notification_id varchar(26) NOT NULL REFERENCES admin_outreach_notifications(id) ON DELETE CASCADE,
 admin_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(notification_id,admin_user_id)
);

REVOKE ALL ON admin_outreach_settings,user_contact_preferences,admin_outreach_notifications,admin_outreach_reads FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON admin_outreach_settings,user_contact_preferences,admin_outreach_notifications,admin_outreach_reads TO votenow_app;
GRANT INSERT ON admin_outreach_reads TO votenow_app;
