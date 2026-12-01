# Mission 31.5A — Versions candidates et rôle PostgreSQL

| Dépôt | Commit candidat sur main | Publication |
|---|---|---|
| votenow-api | `19250ab39540f8d0de78e40dd2c0e8c8d9a18c36` | Locale. En attente de confirmation des déploiements automatiques. |
| votenow | `3b5445ef69384c50fdde7168a81157ccd509f8b2` | Locale. En attente de confirmation des déploiements automatiques. |

Sélection contrôlée avant commit. Aucun secret, export privé ou fichier temporaire indexé. Les builds et contrôles précédents restent valides.

Le rôle PostgreSQL `votenow_app` a été créé avec le script préparé. Connexion Supavisor en mode session réussie. Les lectures de démarrage, les droits métier et les séquences ont été vérifiés. Le rôle ne possède aucun objet ni droit d’administration, de création de schéma ou de DDL dans `public`, et ne peut pas accéder au schéma comptable passif. Le rôle historique est conservé.

| Variable Render | Valeur |
|---|---|
| `DB_HOST` | `aws-0-eu-west-1.pooler.supabase.com` |
| `DB_PORT` | `5432` |
| `DB_NAME` | `postgres` |
| `DB_USER` | `votenow_app.hcggezkufsuqficcojvs` |
| `DB_SSL` | `true` |

Récupérer `DB_PASSWORD` depuis la session locale et le transférer directement dans le gestionnaire de secrets Render. Fichier privé `/tmp/vn315a/votenow_app.password`, permissions `0600` dans un répertoire `0700`. Depuis WSL, copier directement la valeur dans le presse-papiers avec `tr -d '\n' < /tmp/vn315a/votenow_app.password | clip.exe`, puis la coller dans Render et effacer le presse-papiers. Transférer le secret au coffre avant tout redémarrage, car `/tmp` est temporaire.

Aucun changement de flag, activation comptable, suspension, déploiement ou paiement.
