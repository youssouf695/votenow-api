# Mission 59.3.11 — Gestion administrative des partenaires (suite de 59.3.10)
- Menu admin : entrée « Partenaires » (`/admin/partners`) avec liste, recherche et filtre par statut ; l'ancienne adresse `/admin/configurations/partners/people` redirige. Le programme (taux, éligibilité, modèle) reste dans Configurations.
- Fiche `/admin/partners/:id` : Réseau, Commissions, Retraits, Convention (PDF signé), Décisions ; finances et décisions chargées à l'ouverture de l'onglet, détails dépliables. Suspension et réactivation avec motif obligatoire dans une fenêtre dédiée.
- API : deux lectures ajoutées sous `/api/admin/configurations/partners` (`/:id` et `/:id/agreements/:agreementId/pdf`), requêtes partagées avec l'espace partenaire ; aucune modification de base.
- Corrigé en plus : fenêtres de Configurations qui se refermaient seules en développement ; barre supérieure admin sur mobile.
- `CLIENT_URL` (valeur servie par l'API) : production `https://votenow.cm`, correcte ; local `http://localhost:3000`, incorrecte car VoteNow tourne sur 3002. À corriger dans `.env`, fichier non accessible pour cette mission.
- 59.3.9 intégrée dans un commit séparé, tests ciblés 10/10. Sa migration est requise avant tout déploiement de l'API (déjà appliquée sur la base partagée d'après le rapport 59.3.9).
- Contrôles : nouvelles routes lues sur données réelles (PDF d'un autre partenaire refusé) ; écrans à 320/390/768/1280 px, FR clair et EN sombre, sur données simulées, sans débordement ; ESLint sans erreur. Suspension non exécutée sur un compte réel.
- À faire : redémarrer l'API locale. Commits locaux, sans push. Suite : recette avec un compte administrateur.
