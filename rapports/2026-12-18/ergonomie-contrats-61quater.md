# Mission 61quater — Ergonomie des contrats (suite de 61ter)
- Conditions standard consultables par l'organisateur avec son taux réel (15 % par défaut) ; modèle non activé affiché « version provisoire », mentions manquantes laissées « [à compléter] ».
- Fenêtre de présentation au premier accès (refermable) et bandeau orange avec « Consulter » et fermeture mémorisée ; masqué dès qu'un contrat est signé sans autre en attente. Lecture ≠ acceptation ≠ signature, expliqué dans la fenêtre. Prise de connaissance mémorisée sur l'appareil (aucune donnée collectée).
- Signature facultative : l'activation du modèle ne la réimpose plus ; migration `organizer-contract-settings-audit.sql` **appliquée le 18/12 sur la base partagée** : table d'audit créée, défaut `required=false`, configuration existante identique, contrats signés inchangés.
- Contrôles : `node --check`, ESLint, captures 390 clair FR et 1280 sombre EN (bandeau mobile corrigé). Fermetures mémorisées après rechargement.
