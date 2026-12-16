# Mission 59.2 — Activation des migrations restantes

## Résultat

- **Aucune migration n’a été appliquée.** Le rôle PostgreSQL configuré est propriétaire (`postgres`); les fondations requises du grand livre, du programme partenaire, des contrats et des réclamations sont présentes.
- Schéma ciblé : `partner_commission_entries`, surveillance, tables de lecture/lien de conversation et suivi WhatsApp sont absents. Les tables de réclamations, messages, fichiers et mail historiques existent. La migration pièces jointes dépend de `migrate-conversations`; les emails partenaires dépendent de `migrate-votenow-partner-finance`.
- `vn_book_post(...)`, les références partenaire (`partner_referrals`, `partner_agreements`) et `financial_book` sont présents. Le script de finance partenaire accepte donc la migration 53.2 dans l’ordre prévu. La migration email suit celle-ci; les autres migrations listées sont additives et protégées par transaction/timeout.
- La migration du supplément commercial est **différée** : elle exige la maintenance financière coordonnée décrite dans `rapports/2026-12-04/compatibilite-bascule-commerciale.md`.

## Blocage de sécurité

La sauvegarde préalable n’a pas pu être validée : `pg_dump` n’est pas installé dans l’environnement Codex. Une tentative d’export privé en lecture seule a échoué avant achèvement et ses fichiers partiels ont été supprimés. Aucun changement PostgreSQL n’a donc été engagé. Le SHA Render n’a pas pu être lu non plus (requête publique réinitialisée); la confirmation de déploiement du responsable est prise en compte, mais non vérifiée indépendamment.

Après création et validation d’un dump privé (`pg_restore --list`), relancer les six migrations dans cet ordre : finance partenaires, surveillance, conversations, pièces jointes, emails partenaires, accompagnement WhatsApp. Arrêter à la première erreur; ne pas lancer la migration commerciale dans cette séquence.

Commande de sauvegarde à exécuter depuis le dépôt API, avec le client PostgreSQL disponible et les variables locales déjà configurées :

```bash
umask 077
set -a; . ./.env; set +a
PGSSLMODE=require PGPASSWORD="$DB_PASSWORD" pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" --schema=public --no-owner --no-acl -Fc -f "/chemin-prive/votenow-before-migrations-2026-12-15.dump"
pg_restore --list "/chemin-prive/votenow-before-migrations-2026-12-15.dump" >/dev/null
```

Les scripts sans `--apply` ont été exécutés pour confirmer l’ordre et les préconditions; ils n’ont modifié aucune donnée. Les fonctions correspondantes restent indisponibles tant que les migrations ne sont pas appliquées.
