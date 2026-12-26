-- Retour arrière : refusé dès qu'un gain a été retiré ou enregistré, car l'historique ne se supprime pas.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM platform_earnings_entries) OR EXISTS(SELECT 1 FROM withdrawals WHERE platform) THEN
  RAISE EXCEPTION 'Des gains ont déjà été retirés : retour arrière refusé';
 END IF;
END $$;
DROP TRIGGER IF EXISTS platform_withdrawal_guard ON withdrawals;
DROP TABLE platform_earnings_entries,platform_withdrawal_unlocks,platform_beneficiaries;
DROP FUNCTION vn_platform_withdrawal_guard(),vn_platform_earnings_guard(),vn_book_platform_earnings();
ALTER TABLE withdrawals DROP COLUMN platform;
ALTER TABLE admin_withdrawal_permissions DROP COLUMN can_withdraw_platform;
