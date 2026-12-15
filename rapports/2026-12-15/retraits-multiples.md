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
- L'ancien `tests/withdrawal-flow.test.cjs` est déjà désynchronisé des dépendances actuelles et échoue au chargement de `withdrawalReview`. Il n'a pas été modifié dans cette correction ciblée. Le test de concurrence utilise un schéma isolé ; il ne simule aucun appel au prestataire et ne vérifie pas un solde de trésorerie réel.

## Proposition à valider : protection contre le fractionnement

Ajouter une fenêtre glissante et un plafond cumulatif configurables pour le traitement automatique, par organisateur et tous canaux d'initiation confondus. Calculer, sous le verrou transactionnel de l'organisateur, la somme brute des demandes enregistrées dans la fenêtre, y compris celle qui arrive. Si le cumul atteint le plafond, orienter **cette demande** vers la validation manuelle ; conserver la possibilité de demander le retrait si le solde est suffisant. Inclure les demandes déjà soumises même si elles ont été annulées ou rejetées pendant la fenêtre afin d'éviter un contournement par répétition. Prévoir un paramètre de durée, un seuil, un audit de la décision et des exemptions explicites si besoin. **Proposition seulement, non implémentée en attente de validation.**

Aucun push ni déploiement. Aucun transfert financier réel.
