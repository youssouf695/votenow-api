# Mission 54 — Surveillance et prévention des fraudes

- Signaux enregistrés sans secrets : échecs PIN, paiements échoués, nouvelles demandes de retrait et refus d’accès. Les IP sont pseudonymisées par HMAC; aucune règle ne suspend automatiquement un compte.
- Seuils administrables et versionnés; alertes dédupliquées, gravité, recherche/filtres, événements associés et décisions motivées. Suspension/réactivation auditée; une suspension antérieure indépendante ne peut pas être remplacée ou levée depuis une alerte.
- Interfaces : `/admin/security` et `/admin/configurations/security` (FR/EN).
- Migration additive préparée dans `scripts/migrate-security-monitoring.js` et `scripts/security-monitoring.sql`; non appliquée à PostgreSQL partagé. En son absence, les fonctions existantes continuent et la surveillance annonce explicitement son indisponibilité.
- Vérifications ciblées : `node --check` des modules API, analyse syntaxique JSX et `git diff --check` réussis. Pas de build ni de contrôle DB; l’activation nécessite le déploiement backend compatible puis l’application de la migration sous rôle propriétaire.
