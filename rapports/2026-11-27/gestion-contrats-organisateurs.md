# Contrats organisateurs

- `/admin/contracts` gère les modèles, le modèle par défaut, les variables, les versions par campagne et la politique de publication. `/dashboard/contracts` permet de lire, accepter ou refuser les documents transmis dans l’espace organisateur, puis de consulter l’historique et de télécharger le PDF.
- Les documents envoyés et leurs preuves sont conservés. L’acceptation authentifiée et horodatée est liée à l’empreinte SHA-256 du titre et du texte. Toute nouvelle version envoyée requiert sa propre décision.
- Migration appliquée sur PostgreSQL partagé. L’obligation reste désactivée par défaut. Si elle est activée, la première publication exige la dernière version envoyée et acceptée au taux de commission en vigueur. Les campagnes déjà publiées restent accessibles.
- Interface FR/EN réalisée avec `frontend-design`. Aucun push ni déploiement.
- Contrôles ciblés validés sur transaction annulée pour le cloisonnement, le consentement explicite, l’immutabilité, le changement de version et de taux, la publication et la génération du PDF. Syntaxe frontend vérifiée.
