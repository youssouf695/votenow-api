# Mission 55.1 — API messagerie et assistance

## Réutilisation

Les conversations réutilisent `financial_claims`, ses messages ULID, les justificatifs privés, le rapprochement, l’outbox email et les routes financières existantes. Les réclamations et leur historique sont conservés. Les anciennes routes `/api/claims` restent disponibles; leurs options gardent la même forme et retournent désormais des slugs/références publiques plutôt que des clés de lignes.

## API organisateur/utilisateur

- `GET /api/conversations/options` : `{ campaigns: [{id: slug, title}], operations: [{reference, kind, status, amount, campaign_reference, campaign, updated_at}] }`.
- `POST /api/conversations` : `{ subject, category, message, request_id, campaign_reference?, operation_reference?, reference? }`; répond `{ reference: ULID, first_message: ULID }`. Categories : `account`, `campaign`, `vote`, `payment`, `withdrawal`, `wallet_card`, `partnership`, `technical`, `other`. Les pièces jointes se chargent ensuite avec `POST /:reference/files?name=...` puis se lient à un message.
- `GET /api/conversations?filter=all|unread|waiting_reply|working|closed&category=&status=&q=&page=&limit=` : `{ items, has_more, page, total }`; l’aperçu et l’interlocuteur sont projetés selon le rôle.
- `GET /api/conversations/counters` : `{ unread_conversations, needs_admin: 0 }`.
- `GET /api/conversations/:reference` : sujet, catégorie, état, campagne et résumé non sensible de l’opération.
- `GET /api/conversations/:reference/messages?after=ULID|before=ULID&limit=50` : messages chronologiques paginés, auteur (`user|admin|system`), texte, date et pièces jointes privées.
- `POST /api/conversations/:reference/read` : mémorise le dernier message lu pour cet utilisateur.
- `POST /api/conversations/:reference/messages` : `{ body, request_id: ULID, files?: [ULID] }`; clé idempotente par auteur/conversation.

## API administration

Même liste, compteurs, détail, messages, lecture et fichiers sous `/api/admin/conversations`. `POST /:reference/actions` accepte `{ action: 'take'|'priority'|'status'|'link_operation', reason, priority?, status?, operation_reference? }`. Priorité de 1 à 3. Assignation, changement d’état, clôture, réouverture et association sont audités; les événements sont insérés dans le fil. Accès limité au rôle administrateur existant.

Les contrôles métier restent sur `/api/admin/claims/:reference/check`, `/regularize`, `/refund` et `/refund/check`. Clôturer une conversation ne modifie aucun paiement ni remboursement.

## Schéma et livraison

Migration additive préparée : `scripts/migrate-conversations.js` / `scripts/conversations.sql`. Elle ajoute catégorie, priorité, assignation, état de lecture individuel, liens de pièces jointes, audit et compatibilité des anciens écrivains via trigger; elle ne supprime ni ne réécrit les transactions. Non appliquée à PostgreSQL partagé. Exécuter `node scripts/migrate-conversations.js --apply` sous le rôle propriétaire après livraison du backend compatible. Avant migration, les routes historiques continuent de fonctionner et les nouvelles routes répondent explicitement 503.

## Vérifications ciblées

Création et rejeu idempotent vérifiés avec un adaptateur DB isolé; contrôles `node --check` et `git diff --check` réalisés. Aucune migration ni vérification DB partagée effectuée. La confidentialité, les gardes de clôture et les droits sont vérifiés dans les projections et clauses de portée; leur recette PostgreSQL complète attend l’application de la migration.
