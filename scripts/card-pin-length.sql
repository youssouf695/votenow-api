-- Existing PIN hashes remain verifiable until the holder chooses an OTP-protected reset.
ALTER TABLE wallet_cards ADD COLUMN IF NOT EXISTS pin_length smallint;
UPDATE wallet_cards SET pin_length=6 WHERE pin_length IS NULL;
-- Keep old backend writers safe during rollout: they still create six-digit PINs.
-- The compatible backend explicitly writes 4 for new PINs and resets.
ALTER TABLE wallet_cards ALTER COLUMN pin_length SET DEFAULT 6;
ALTER TABLE wallet_cards ALTER COLUMN pin_length SET NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallet_cards_pin_length_check'
    AND conrelid='wallet_cards'::regclass) THEN
    ALTER TABLE wallet_cards ADD CONSTRAINT wallet_cards_pin_length_check CHECK (pin_length IN (4,6));
  END IF;
END $$;
