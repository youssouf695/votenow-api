# Correction locale du vote VoteNow Card — 2026-12-04

- Cause : le trigger `vn_card_guard_legacy_vote` exige une autorisation liée à un paiement `success` avant d’accepter le débit Card. Le service créait le débit alors que le paiement était encore `pending`, provoquant SQLSTATE `23514` et le message générique d’indisponibilité.
- Correction : le paiement est marqué `success` avant l’écriture du débit, après création du permis Card, dans la même transaction PostgreSQL. Toute erreur annule donc paiement, grand livre, débit et vote ensemble.
- État consulté : trigger Card et trigger comptable actifs ; schéma commercial encore en mode legacy ; 3 votes Card réussis et aucun pending sur les 7 derniers jours. Les trois flags locaux sont restés à `true`. La clé d’idempotence côté navigateur est préservée pour reprendre une tentative sans double débit.
- Validation ciblée : chemin Card complet simulé avec rollback forcé, arrivé au point de commit ; aucune écriture conservée et aucun paiement réel. Vérification syntaxique ciblée réussie.
- Frontend : carte compacte restaurée dans le vote connecté ; styles scoppés chargés depuis la feuille globale, logo contraint à 42×31 px, solde dupliqué retiré. Le visiteur garde son formulaire numéro + PIN.
