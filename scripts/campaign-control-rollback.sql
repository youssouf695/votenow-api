DROP TRIGGER IF EXISTS card_transfers_frozen_funds ON wallet_internal_transfers;
DROP TRIGGER IF EXISTS withdrawals_frozen_funds ON withdrawals;
DROP TRIGGER IF EXISTS campaign_control_guard ON events;
DROP TRIGGER IF EXISTS users_never_deleted ON users;
DROP FUNCTION IF EXISTS vn_guard_frozen_funds();
DROP FUNCTION IF EXISTS vn_guard_controlled_campaign();
DROP FUNCTION IF EXISTS vn_guard_user_delete();
DROP FUNCTION IF EXISTS vn_unfrozen_global(uuid);
DROP FUNCTION IF EXISTS vn_frozen_unallocated(uuid);
DROP FUNCTION IF EXISTS vn_campaign_frozen(uuid);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM campaign_controls) OR EXISTS(SELECT 1 FROM user_restrictions WHERE level<>'suspended') THEN
  RAISE EXCEPTION 'Des décisions sont enregistrées : elles ne sont pas effacées.';
 END IF;
END $$;
DROP TABLE campaign_controls;
ALTER TABLE user_restrictions DROP COLUMN level,DROP COLUMN reason_code,DROP COLUMN message,DROP COLUMN claim_id;
