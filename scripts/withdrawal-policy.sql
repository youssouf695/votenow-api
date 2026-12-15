CREATE TABLE IF NOT EXISTS withdrawal_review_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 automatic boolean NOT NULL DEFAULT true,
 threshold_fcfa integer DEFAULT 400000 CHECK(threshold_fcfa>0),
 email_notifications boolean NOT NULL DEFAULT false,
 cumulative_enabled boolean NOT NULL DEFAULT true,
 cumulative_threshold_fcfa integer DEFAULT 400000 CHECK(cumulative_threshold_fcfa>0),
 cumulative_window_minutes integer NOT NULL DEFAULT 1440 CHECK(cumulative_window_minutes BETWEEN 1 AND 43200),
 defaults_seed_version integer NOT NULL DEFAULT 1
);
ALTER TABLE withdrawal_review_policy ADD COLUMN IF NOT EXISTS cumulative_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE withdrawal_review_policy ADD COLUMN IF NOT EXISTS cumulative_threshold_fcfa integer CHECK(cumulative_threshold_fcfa>0);
ALTER TABLE withdrawal_review_policy ADD COLUMN IF NOT EXISTS cumulative_window_minutes integer NOT NULL DEFAULT 1440 CHECK(cumulative_window_minutes BETWEEN 1 AND 43200);
ALTER TABLE withdrawal_review_policy ADD COLUMN IF NOT EXISTS defaults_seed_version integer NOT NULL DEFAULT 0;
ALTER TABLE withdrawal_review_policy ALTER COLUMN threshold_fcfa SET DEFAULT 400000;
ALTER TABLE withdrawal_review_policy ALTER COLUMN cumulative_enabled SET DEFAULT true;
ALTER TABLE withdrawal_review_policy ALTER COLUMN cumulative_threshold_fcfa SET DEFAULT 400000;
UPDATE withdrawal_review_policy SET
 threshold_fcfa=coalesce(threshold_fcfa,400000),
 cumulative_enabled=CASE WHEN cumulative_threshold_fcfa IS NULL THEN true ELSE cumulative_enabled END,
 cumulative_threshold_fcfa=coalesce(cumulative_threshold_fcfa,400000),
 defaults_seed_version=1
 WHERE defaults_seed_version=0;
ALTER TABLE withdrawal_review_policy ALTER COLUMN defaults_seed_version SET DEFAULT 1;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='withdrawal_review_policy'::regclass
   AND conname='withdrawal_review_policy_cumulative_configured') THEN
  ALTER TABLE withdrawal_review_policy ADD CONSTRAINT withdrawal_review_policy_cumulative_configured
   CHECK(NOT cumulative_enabled OR cumulative_threshold_fcfa IS NOT NULL);
 END IF;
END $$;
INSERT INTO withdrawal_review_policy DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS withdrawal_review_routing (
 withdrawal_id uuid PRIMARY KEY REFERENCES withdrawals(id) ON DELETE RESTRICT,
 reason text NOT NULL CHECK(reason='cumulative_limit'),
 cumulative_before_fcfa bigint NOT NULL CHECK(cumulative_before_fcfa>=0),
 cumulative_after_fcfa bigint NOT NULL CHECK(cumulative_after_fcfa>0),
 limit_fcfa bigint NOT NULL CHECK(limit_fcfa>0),
 window_minutes integer NOT NULL CHECK(window_minutes BETWEEN 1 AND 43200),
 decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS withdrawals_organizer_requested_at ON withdrawals(organizer_id,requested_at DESC);
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS processing_mode text CHECK(processing_mode IN ('automatic','manual'));
ALTER TABLE withdrawals ADD COLUMN IF NOT EXISTS processing_attempted_at timestamptz;
CREATE TABLE IF NOT EXISTS withdrawal_review_decisions (
 withdrawal_id uuid NOT NULL REFERENCES withdrawals(id),
 actor_id uuid NOT NULL REFERENCES users(id),
 decision text NOT NULL CHECK(decision IN ('approved','rejected')),
 reason text,
 decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(withdrawal_id,decision)
);
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='withdrawal_review_decisions'::regclass
    AND contype='p' AND array_length(conkey,1)=1) THEN
  ALTER TABLE withdrawal_review_decisions DROP CONSTRAINT withdrawal_review_decisions_pkey,
   ADD PRIMARY KEY(withdrawal_id,decision);
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS withdrawal_review_notifications (
 withdrawal_id uuid NOT NULL REFERENCES withdrawals(id),
 recipient_id uuid NOT NULL REFERENCES users(id),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','sent','failed','skipped')),
 PRIMARY KEY(withdrawal_id,recipient_id)
);
CREATE INDEX IF NOT EXISTS withdrawal_review_pending_mail ON withdrawal_review_notifications(withdrawal_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS withdrawal_review_automatic_queue ON withdrawals(requested_at,id)
 WHERE processing_mode='automatic' AND status IN ('pending','processing');
REVOKE ALL ON withdrawal_review_policy,withdrawal_review_decisions,withdrawal_review_notifications FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON withdrawal_review_routing FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE ON withdrawal_review_policy,withdrawal_review_notifications TO votenow_app;
GRANT SELECT,INSERT ON withdrawal_review_decisions TO votenow_app;
GRANT INSERT ON withdrawal_review_notifications TO votenow_app;
GRANT SELECT,INSERT ON withdrawal_review_routing TO votenow_app;
