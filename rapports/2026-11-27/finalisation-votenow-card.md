# Finalisation VoteNow Card

- PostgreSQL partagé migré avec les permissions du rôle `votenow_app`. Le transfert interne gratuit débite et crédite les deux soldes dans la même transaction, avec une écriture équilibrée et un historique des deux côtés. Les rejeux conservent le résultat initial.
- Vote par Card avec PIN et vote public par numéro et PIN. Le devis est vérifié avant débit, la commission commerciale est conservée et le grand livre comptabilise le vote. L’ancien écrivain reste bloqué pour les Cards sécurisées. La recharge externe conserve le routage multi-prestataires et sa tarification existante.
- `frontend-design` appliqué aux ajouts du portefeuille, au formulaire public et à l’administration. Recherche, historique, blocage audité et limites de sécurité modifiables.
- Contrôles PostgreSQL annulés après exécution. Transfert de 1 000 FCFA, rejeux, concurrence, équilibre, commission, Argon2id, OTP, blocage et tarif de recharge vérifiés. Les modules frontend modifiés passent l’analyse syntaxique.
- Quatre clés locales préparées dans le fichier ignoré `.env`. Le flag d’identité reste en attente de la mise en service des écrivains compatibles, pour éviter de bloquer le vote des Cards nouvellement émises sur l’ancienne API. Aucun paiement externe, push ou déploiement.
