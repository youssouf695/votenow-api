-- Le profil « votant » disparaît : chacun vote sans compte, s'inscrire revient à être organisateur.
-- La valeur reste dans le type PostgreSQL (aucun retrait possible sans reconstruire le type), mais plus rien ne l'écrit.
UPDATE users SET role='organizer' WHERE role='voter';
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'organizer';
