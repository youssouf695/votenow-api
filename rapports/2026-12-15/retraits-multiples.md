# Retraits multiples par organisateur — 15 décembre 2026

## Diagnostic et correction

- Quatre refus imposaient un unique retrait actif : émission OTP et création pour l'organisateur, puis émission OTP et création par l'administration. Ils ont été retirés. L'émission OTP administrateur contenait aussi une lecture de `id` non défini, corrigée pour rétablir ce parcours.
- Les index de la base PostgreSQL distante ont été examinés en lecture seule : aucun index unique par organisateur et statut actif. Les unicités par référence de demande (`request_key`), par référence de transfert et par écriture comptable de retrait restent intactes. Aucune migration nécessaire.
- La réservation existante reste dans la transaction de création, après verrouillage `FOR UPDATE` de l'organisateur, validation du bénéficiaire et consommation de son OTP. Elle débite conditionnellement le solde disponible. Le montant débité est le brut demandé : il inclut les frais payés par le destinataire, déduits du net. Lorsque VoteNow prend les frais en charge, la réservation de frais distincte et son contrôle de couverture sont conservés.
- La validation automatique ou manuelle selon le seuil configuré, la double validation des retraits initiés par l'administration, les contrôles de trésorerie et de couverture des frais avant appel prestataire, ainsi que les protections des transferts incertains restent en place.
- Les listes organisateur et administrateur traitaient déjà les demandes et actions individuellement. La référence de chaque demande est désormais visible dans les listes et dans les confirmations d'action, en français et en anglais. La recherche organisateur accepte aussi la référence.

## Vérifications ciblées

- `node tests/withdrawal-multiple.test.cjs` : deux retraits successifs avec références propres, solde restant insuffisant, rejeu sans second débit, OTP, bénéficiaire vérifié et seuil manuel : **réussi (2 cas)**.
- Base PostgreSQL distante existante : test avec données maîtrisées dans un schéma isolé créé puis supprimé, sans utiliser les tables métier ni appeler de prestataire. Le même débit SQL conditionnel que la réservation réelle a été exercé avec deux sessions concurrentes : 300 + 200 FCFA réservés sur 1 000, puis 400 acceptés et 300 concurrents refusés ; après annulation de la première demande, solde disponible 400 et réservations des autres demandes 600. Rejeu de référence sans second débit : **réussi**.
- `eslint` ciblé sur les deux pages de retrait modifiées, `node --check` des deux contrôleurs et `git diff --check` : **réussis**.
- Le test de concurrence utilise un schéma isolé ; il ne simule aucun appel au prestataire et ne vérifie pas un solde de trésorerie réel.

## Complément : protection cumulative validée

- Le réglage existant offre maintenant l'activation de la protection cumulative, son plafond en FCFA et sa fenêtre glissante en minutes. La durée par défaut est **1 440 minutes (24 heures)**. La protection est désactivée tant qu'un plafond n'a pas été choisi ; son activation exige un plafond valide. Le seuil par demande et le choix global du traitement automatique restent distincts.
- À la création, après verrouillage de l'organisateur, le total brut des retraits de la fenêtre inclut les demandes `pending`, `processing`, `done`, `cancelled` et `rejected`, quel que soit le canal organisateur ou administrateur. Les retraits partenaires sont exclus car ils utilisent une réserve financière distincte. Dès que le total **avec la nouvelle demande** atteint le plafond, la demande reste créée et réservée, avec `processing_mode='manual'`. Aucun système d'exemption individuelle.
- Le motif `cumulative_limit`, les montants avant/après, le plafond et la fenêtre sont enregistrés dans `withdrawal_review_routing` dans la même transaction que la demande. Les listes organisateur et administrateur affichent ce motif. Le devis et l'OTP donnent une prévision ; la création sous verrou fixe le mode définitif.
- Migration idempotente : `scripts/migrate-withdrawal-policy.js --apply`, à exécuter avant le déploiement du code. Son application sur la base distante partagée est documentée ci-dessous.

### Vérifications du complément

- `node tests/withdrawal-flow.test.cjs` : **5/5 réussis** après mise à jour des dépendances simulées ; assertions de débit unique, frais, bénéficiaire et absence de double envoi conservées. Le code métier n'a pas été modifié pour ce test.
- `node tests/withdrawal-multiple.test.cjs` : **2/2 réussis**.
- `node tests/withdrawal-cumulative.test.cjs` : **3/3 réussis** (seuil inclusif, journalisation, désactivation, seuil individuel et validation des paramètres).
- PostgreSQL distant, schéma de test créé puis supprimé : calcul réel `withdrawalReview.route` avec deux transactions concurrentes, première automatique et seconde manuelle au franchissement du plafond ; annulations et rejets comptés, demandes expirées et partenaires exclues ; motif enregistré ; désactivation et seuil individuel préservés : **réussi**. Migration SQL exécutée deux fois dans un autre schéma isolé, valeur par défaut 24 heures et index vérifiés : **réussi**.
- `eslint` ciblé sur la configuration et le formulaire de retrait, vérification de syntaxe des fichiers backend modifiés et `git diff --check` : **réussis**.

### Application de la migration sur la base partagée

- Cible vérifiée avant écriture : hôte `aws-0-eu-west-1.pooler.supabase.com`, base `postgres`, schéma `public`, connexion distante. La ligne de politique existante était `automatic=true`, `threshold_fcfa=NULL`, `email_notifications=false`. Les nouveaux champs étaient absents.
- `node scripts/migrate-withdrawal-policy.js --apply` : transaction validée, **réussi**. Aucun transfert financier appelé.
- Lecture après migration via le service utilisé par `GET /admin/withdrawals/policy` : les trois valeurs existantes sont **inchangées** ; `cumulative_enabled=false`, `cumulative_threshold_fcfa=NULL`, `cumulative_window_minutes=1440`. La table `withdrawal_review_routing`, l'index `withdrawals_organizer_requested_at` et les droits nécessaires du rôle applicatif sont présents.
- Le formulaire local `Administration > Retraits > Politique de validation` expose bien l'activation, le plafond et la fenêtre, reliés à `GET/PATCH /admin/withdrawals/policy`. Son affichage sur le site de production reste tributaire d'un déploiement ultérieur. Aucun déploiement ni push effectué ; les tests de retrait déjà réussis n'ont pas été relancés lors de cette étape.
- Commits de l'implémentation : backend `4af0658`, frontend `2ebf067`.

Aucun push ni déploiement. Aucun transfert financier réel.
