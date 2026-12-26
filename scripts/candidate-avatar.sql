-- Additif et idempotent : dessin affiché quand un candidat n'a pas de photo. NULL = neutre.
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS avatar varchar(10);
ALTER TABLE candidates DROP CONSTRAINT IF EXISTS candidates_avatar_check;
ALTER TABLE candidates ADD CONSTRAINT candidates_avatar_check CHECK(avatar IN ('female','male'));
