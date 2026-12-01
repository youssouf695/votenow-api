CREATE TABLE IF NOT EXISTS password_recoveries (
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 auth_version integer NOT NULL,
 email_key char(64) NOT NULL,
 otp_digest char(64) NOT NULL,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 expires_at timestamptz NOT NULL,
 proof_digest char(64),
 proof_expires_at timestamptz,
 used_at timestamptz
);
CREATE INDEX IF NOT EXISTS password_recoveries_owner ON password_recoveries(user_id);
CREATE INDEX IF NOT EXISTS password_recoveries_expiry ON password_recoveries(greatest(expires_at,proof_expires_at));
REVOKE ALL ON password_recoveries FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON password_recoveries TO votenow_app;
