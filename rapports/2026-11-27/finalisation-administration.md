# Administration générale

- **Complété** — `/admin` affiche les décisions et rapprochements ouverts, l’activité filtrable par dates UTC et les montants enregistrés au grand livre. Les frais facturés, les coûts prestataires constatés et les commissions restent distincts.
- **Complété** — Les utilisateurs disposent d’un filtre de suspension, de positions financières distinctes et de liens vers les retraits récents. Les fiches campagnes affichent les candidats paginés, les revenus nets et les contrats associés. Les transactions et les retraits indiquent le prestataire d’origine et proposent des filtres adaptés.
- **Réutilisé** — Recherche et pagination existantes, gestion des rôles, suspension et réactivation auditées, statuts de campagne, modification de commission, décisions de retrait, rapprochement et historiques. Les statistiques détaillées restent accessibles sous `/admin/analytics`.
- **Présentation** — `frontend-design` appliqué à la synthèse et aux ajouts. Interfaces FR/EN, clair et sombre.
- **Contrôles** — Requêtes ciblées en lecture seule sur PostgreSQL et analyse syntaxique du frontend. Aucun paiement réel, migration, build exhaustif, push ou déploiement.
