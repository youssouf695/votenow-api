ALTER TABLE wallet_cards ADD COLUMN public_ref uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;
ALTER TABLE wallet_card_challenges DROP CONSTRAINT wallet_card_challenges_attempts_check,
 ADD CHECK (attempts BETWEEN 0 AND 50);
CREATE TABLE wallet_card_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 pin_attempts integer NOT NULL DEFAULT 5 CHECK (pin_attempts BETWEEN 1 AND 50),
 pin_window_seconds integer NOT NULL DEFAULT 900 CHECK (pin_window_seconds BETWEEN 60 AND 86400),
 otp_attempts integer NOT NULL DEFAULT 5 CHECK (otp_attempts BETWEEN 1 AND 50),
 transfer_min integer NOT NULL DEFAULT 1 CHECK (transfer_min > 0),
 transfer_max integer NOT NULL DEFAULT 2147483647 CHECK (transfer_max >= transfer_min)
);
INSERT INTO wallet_card_policy DEFAULT VALUES;
CREATE TABLE wallet_card_policy_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL REFERENCES users(id),
 previous jsonb NOT NULL, next jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE wallet_card_vote_permits (
 payment_id uuid PRIMARY KEY REFERENCES payments(id),
 card_id uuid NOT NULL REFERENCES wallet_cards(id),
 card_version integer NOT NULL
);
CREATE TABLE wallet_internal_transfers (
 id uuid PRIMARY KEY,
 organizer_id uuid NOT NULL REFERENCES users(id),
 wallet_id uuid NOT NULL REFERENCES wallet_accounts(id),
 amount integer NOT NULL CHECK (amount > 0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX wallet_internal_transfer_history ON wallet_internal_transfers(organizer_id,created_at DESC);
CREATE TRIGGER wallet_internal_transfers_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON wallet_internal_transfers
 FOR EACH STATEMENT EXECUTE FUNCTION vn_card_audit_immutable();
CREATE TRIGGER wallet_card_policy_events_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON wallet_card_policy_events
 FOR EACH STATEMENT EXECUTE FUNCTION vn_card_audit_immutable();
ALTER TABLE wallet_entries DROP CONSTRAINT wallet_entries_source_kind_check,
 ADD CHECK (source_kind IN ('topup','vote','refund','internal_transfer'));
CREATE OR REPLACE FUNCTION vn_card_guard_legacy_vote() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF NEW.source_kind='vote' THEN
  PERFORM 1 FROM wallet_accounts WHERE id=NEW.wallet_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM wallet_cards WHERE wallet_id=NEW.wallet_id)
    AND NOT EXISTS (SELECT 1 FROM wallet_card_vote_permits a
      JOIN wallet_cards c ON c.id=a.card_id JOIN payments p ON p.id=a.payment_id
      JOIN wallet_accounts w ON w.id=c.wallet_id
      WHERE a.payment_id=NEW.source_id AND c.wallet_id=NEW.wallet_id
      AND c.status='active' AND c.version=a.card_version AND p.wallet_user_id=w.user_id
      AND p.method='votenow_card' AND p.status='success' AND p.amount_fcfa=-NEW.amount_delta)
  THEN RAISE EXCEPTION 'Card authorization required' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION vn_book_card_transfer() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item wallet_internal_transfers%ROWTYPE;
BEGIN
 SELECT t.* INTO STRICT item FROM wallet_internal_transfers t JOIN wallet_accounts w ON w.id=t.wallet_id
 WHERE t.id=NEW.source_id AND t.wallet_id=NEW.wallet_id AND t.organizer_id=w.user_id AND t.amount=NEW.amount_delta;
 UPDATE users SET balance_fcfa=balance_fcfa-item.amount
 WHERE id=item.organizer_id AND role='organizer' AND is_verified AND balance_fcfa>=item.amount;
 IF NOT FOUND THEN RAISE EXCEPTION 'Insufficient organizer balance' USING ERRCODE='23514'; END IF;
 PERFORM vn_book_post('card_internal_transfer',item.id,NULL,NULL,NULL,0,
  jsonb_build_object('organizer_available:'||item.organizer_id,item.amount,'card:'||item.wallet_id,-item.amount));
 RETURN NEW;
END $$;
CREATE TRIGGER financial_book_card_transfer AFTER INSERT ON wallet_entries
 FOR EACH ROW WHEN (NEW.source_kind='internal_transfer') EXECUTE FUNCTION vn_book_card_transfer();
REVOKE ALL ON wallet_cards,wallet_card_challenges,wallet_card_limits,wallet_card_events,wallet_card_policy,
 wallet_card_policy_events,wallet_card_vote_permits,wallet_internal_transfers FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE wallet_card_events_id_seq FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON wallet_cards,wallet_card_challenges,wallet_card_limits TO votenow_app;
GRANT DELETE ON wallet_card_limits TO votenow_app;
GRANT SELECT,INSERT ON wallet_card_events,wallet_card_policy_events,wallet_card_vote_permits,wallet_internal_transfers TO votenow_app;
GRANT SELECT,UPDATE ON wallet_card_policy TO votenow_app;
GRANT USAGE ON SEQUENCE wallet_card_events_id_seq TO votenow_app;
