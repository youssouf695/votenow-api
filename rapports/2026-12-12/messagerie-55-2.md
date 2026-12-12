# Mission 55.2 — Messagerie VoteNow

## Livraison

- Frontend : boîte de réception conversationnelle à deux panneaux, liste filtrable/recherchable, fil chronologique paginé, pièces jointes privées, composer léger et actions de prise en charge/priorité/statut pour l’administration.
- Organisateur, votant, partenaire et administrateur accèdent à la messagerie selon leur espace. Le header affiche le compteur d’échanges non lus; le compteur administratif « à traiter » reste distinct. Rafraîchissement périodique suspendu quand l’onglet est inactif.
- Les anciennes URL `/dashboard/claims` et `/admin/claims` ainsi que les liens e-mail `?claim=` sont conservés. Les outils de traitement financier restent disponibles sur `/admin/claims?legacy=true` et gardent leurs API et contrôles existants.
- Les liens historiques d’opération sont résolus par référence publique ou référence de domaine limitée au propriétaire; aucune clé interne n’est renvoyée. Une réponse utilisateur à une conversation résolue la remet en traitement.
- Aucun circuit financier n’a été modifié. Aucune migration partagée, opération de paiement, publication ou déploiement.

## Vérifications

- ESLint ciblé sur les pages et composants touchés : réussi.
- `node --check` sur les services/routes API touchés, `git diff --check` : réussis.
- Simulation isolée : création, rejeu idempotent, lecture individuelle et réouverture après réponse : réussis.
- Vérification visuelle navigateur non disponible dans cet environnement; aucun test navigateur ni build complet exécuté.
- L’API répond proprement `503` tant que la migration additive 55.1 n’est pas appliquée. Ne pas utiliser la messagerie avant compatibilité du backend et migration; les anciens outils financiers restent accessibles séparément.

## Modifications

- Frontend : `components/dashboard/ConversationCenter.jsx`, `DashboardShell.jsx`, routes `/dashboard/conversations` et `/admin/conversations`, compatibilité `/claims`, composants de réclamation financière conservés.
- Backend : `src/services/conversations.js`, `src/routes/conversationRoutes.js`.
- Captures : aucune, faute d’environnement navigateur.
