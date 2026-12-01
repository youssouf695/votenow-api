# Mission 31.5C — Activation du socle comptable

Préparation vérifiée le 27 novembre à 12 h 24 UTC. La définition du schéma passif correspond au SQL de la candidate `19250ab39540f8d0de78e40dd2c0e8c8d9a18c36`. Le rôle `votenow_app` se connecte au pooler de session, possède les droits opérationnels vérifiés et ne possède pas le droit de créer des objets dans `public`.

Le relevé privé recense **27 680 FCFA** disponibles pour les organisateurs, **0 FCFA** de réserves et **350 FCFA** sur les Cards. Aucune opération financière non terminale à ce relevé. Les positions et l’inventaire seront repris après la suspension. Le dernier taux constaté dans un snapshot production est **500 points de base**.

Point de reprise privé du 27 novembre à 12 h 32 UTC : export logique ciblé des tables financières, vérifié par lecture du catalogue et extraction des données et du schéma avec `pg_restore`. Le nouvel export intégral a été interrompu après blocage. L’export intégral validé de 31.1C reste disponible en complément.

Le propriétaire a confirmé la suspension de Render et le taux de 500 points de base avant l’activation. [Procédure d’activation](migration-comptable-progressive.md)

## Activation réalisée

Bascule atomique effectuée le 27 novembre à **12 h 39 UTC** avec `votenow_app` et un taux Mobile Money de **500 points de base**. Au relevé de coupure, zéro transaction cliente concurrente et zéro opération non terminale. Les processus locaux VoteNow, invisibles au premier contrôle, ont été détectés au lancement autorisé et arrêtés après la prise des verrous et avant le feu vert Render.

| Position | Solde opérationnel et ouverture |
|---|---:|
| Disponible organisateur historique non provisionné | 27 680 FCFA |
| Réserves | 0 FCFA |
| Solde Card | 350 FCFA |

Les quatre écritures d’ouverture correspondent aux positions individuelles. Aucune écriture déséquilibrée, allocation sponsorisée ou ligne de financement. Déclencheurs actifs et accès applicatif vérifiés. Le rôle peut lire et écrire les journaux requis et ne peut pas financer l’enveloppe. Les trois flags restent désactivés. Aucun paiement réinitié. Le propriétaire a reçu le feu vert pour rétablir Render.
