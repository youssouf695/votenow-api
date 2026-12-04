# Mission 49 — Réclamations et remboursements

- Les parcours existants couvrent création/suivi, recherche et filtrage admin, fil d’échanges, justificatifs privés, notifications dédupliquées, historique et rattachement aux opérations. Le périmètre de remboursement reste limité aux encaissements confirmés non crédités.
- Correction : l’éligibilité au remboursement natif vient maintenant de l’adaptateur du prestataire, et l’envoi comme le rapprochement passent par cet adaptateur. KPay expose sa capacité native ; CamPay n’en expose pas et reste en remboursement manuel à double contrôle.
- Les réservations uniques, justificatifs, écritures compensatoires et états incertains existants sont préservés ; aucune relance automatique après résultat incertain. Les remboursements partiels et paiements déjà crédités restent hors périmètre.
- Vérifications ciblées : syntaxe backend, ESLint ciblé, `git diff --check` et vérification des capacités adaptateur réussis. Aucun remboursement réel, aucune migration, aucun test général.
