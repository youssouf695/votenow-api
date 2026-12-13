# Mission 58 — Accompagnement proactif

- Ajout d’événements uniques à l’inscription vérifiée et à la première création de campagne, dans leurs transactions respectives. Aucun rattrapage historique ; les créations suivantes ne déclenchent pas de notification.
- Ajout du suivi persistant par administrateur (consultation) et du suivi partagé du contact confirmé. WhatsApp reste facultatif, respecte le consentement révocable et ouvre `wa.me` avec le numéro normalisé et un message FR/EN modifiable.
- Interface : cloche distincte dans le header administrateur, compteurs par catégorie, actions « Accueillir » / « Accompagner », confirmation manuelle, configuration des messages et du numéro officiel, préférence de contact dans les paramètres utilisateur et consentement facultatif à l’inscription.
- Migration additive préparée : `scripts/migrate-admin-user-outreach.js --apply`. **Non appliquée** sur PostgreSQL partagé, conformément à la consigne. Avant migration, les nouveaux chemins restent compatibles et ne créent pas de notification.
- Vérifications ciblées : `node --check` backend, lien/encodage WhatsApp et rejet d’un numéro invalide, aperçu migration sans `--apply`, lint des fichiers frontend. Pas de message envoyé ni de migration exécutée.

## API

- `GET/PATCH /api/auth/me/contact-preferences` — lire ou modifier le consentement WhatsApp et la langue préférée.
- `GET /api/admin/outreach/counters`, `GET /api/admin/outreach` — compteurs et liste filtrable (`type`, `user_id`, `event_id`, `page`, `limit`).
- `POST /api/admin/outreach/:notificationId/read` — marquer comme consultée pour l’administrateur connecté.
- `POST /api/admin/outreach/:notificationId/contacted` — confirmer manuellement un contact, partagé et idempotent.
- `GET/PATCH /api/admin/configurations/user-outreach` — numéro officiel et modèles FR/EN.
