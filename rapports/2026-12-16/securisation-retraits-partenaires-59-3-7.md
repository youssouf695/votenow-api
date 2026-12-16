# Mission 59.3.7 — Sauvegarde et correction des retraits partenaires

Date : 16 décembre 2026. Périmètre : P0-1, P1-1 et P1-2 de l'audit 59.3.6. Aucun push, déploiement, migration, paiement, retrait ou e-mail. La base partagée a seulement été lue, pour la sauvegarde.

## Corrections

- **Double déduction (P0-1).** Le contrôle final déduisait un retrait à la réservation, puis une seconde fois au règlement. Un module unique, `src/services/partnerBalance.js`, fournit maintenant le solde à l'affichage, au devis et à la réservation.
- **Création impossible (nouveau P0, trouvé par les tests).** `partnerFinance.request` ne renseignait pas `requested_at`, `created_at` et `updated_at`, obligatoires et sans valeur par défaut. Tout retrait partenaire échouait, même le premier. Les trois dates sont désormais enregistrées.
- Inchangés : écritures historiques, verrou sur le partenaire, idempotence, OTP, libération, règlement et chemin organisateur.
- À la date de la sauvegarde, la base compte 1 convention signée, 0 commission et 0 retrait partenaire : aucune donnée à réparer.

## Sauvegarde

- Fichier : `/home/samuelfomo/backups/votenow/2026-12-16/votenow-public.dump.gpg` (AES-256, accès réservé au compte local).
- Clé, conservée à part : `/home/samuelfomo/.config/votenow-backup-keys/2026-12-16.key`.
- SHA-256 : `c423fbc259e3d520348ffdd0494c31a05551eecd1ecad910661790cf1d133a6f`.
- Vérification : restauration complète et sans erreur dans une base locale jetable (100 tables, 207 paiements, 5 retraits), supprimée ensuite.
- Contenu : schéma `public`, données comprises. Les autres schémas Supabase ne sont pas inclus.
- Cette sauvegarde est **postérieure** aux migrations du 15 décembre. Elle ne remplace pas celles perdues dans `/tmp`.

## Tests

| Scénario | Résultat |
|---|---|
| 10 000 gagnés, 4 000 réglés : 6 000 disponibles | Réussi |
| Demande puis règlement des 6 000 restants | Réussi |
| Annulation : montant restitué une seule fois | Réussi |
| Rejeu, et deux réservations simultanées des mêmes fonds | Réussi, une seule réservation |
| Cloisonnement entre partenaires, solde organisateur intact | Réussi |

- `tests/partner-balance.test.cjs` : 5/5, sans base de données.
- `tests/partner-withdrawals.pg.test.cjs` : 5/5 deux fois de suite, sur le vrai schéma et ses déclencheurs. Avec l'ancien `withdrawalJournal.js`, le scénario principal échoue bien.
- Retraits organisateurs : `withdrawal-flow` 5/5, `withdrawal-multiple` 2/2, `withdrawal-cumulative` 3/3, `beneficiaries` 5/5.
- **Échecs antérieurs, identiques avant et après la correction** : `sponsored-payout` (5), `wallet-topup-flow` (2), `campaign-foundations` (1). Non traités, hors périmètre.

Simulés dans les tests : devis prestataire, envoi du code et mode de validation (manuel). Le traitement automatique et le transfert par un prestataire n'ont pas été testés pour un partenaire.

### Relancer les tests

```bash
node --test tests/partner-balance.test.cjs
# Base PostgreSQL locale contenant le schéma sans données ; nom finissant par _test
PARTNER_TEST_PGHOST=<socket ou 127.0.0.1> PARTNER_TEST_PGDATABASE=<nom>_test \
  node --test tests/partner-withdrawals.pg.test.cjs
```

Sans ces variables, le second fichier est ignoré. Il refuse tout hôte distant.

## Commits locaux

| Dépôt | Commit | Contenu |
|---|---|---|
| votenow-api | `3651044` | Conditions standards du programme partenaires |
| votenow-api | `59b1706` | Rapports 59.2 à 59.3.4 |
| votenow-api | `84fbf49` | Correction des retraits et tests |
| votenow | `feab2f5` | Espace partenaire en vues dédiées |
| votenow | `dfbc58d` | Audit 59.3.6 et captures |

Ce rapport fait l'objet d'un commit séparé. `captures-59-3-6.zip` (frontend) n'a pas été commité : il double le dossier de captures.

## Points de vigilance

- **Redémarrer l'API locale** pour charger la correction : le processus en cours date d'avant.
- **Copier la sauvegarde et la clé hors de ce poste**, sur deux supports différents.
- La base partagée n'a pas changé, mais la préproduction garde l'ancien code jusqu'à un déploiement.
- Une revue automatique signale que les commissions ne dépendent plus de l'interrupteur global `enabled`. C'est cohérent avec le programme permanent et les conventions signées, et déjà en place en base. Pour arrêter les gains, il faut suspendre chaque partenaire ; il n'existe plus d'arrêt global.
