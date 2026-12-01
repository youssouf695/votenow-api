# Mission 31.1B — Validation des prérequis de bascule

**Bascule à retenir.** Le rapprochement KPay et la politique de redélivrance sont établis. Le SHA actif, les écrivains hébergés, le rôle applicatif réel et la sauvegarde restaurable restent à confirmer. Le [constat PostgreSQL et les commandes de 31.1](preparation-bascule-comptable.md) restent applicables.

## Résultats et manipulations restantes

| Point | Résultat et action |
|---|---|
| KPay production | **26/26 consultées** par GET authentifié et contrôlées par identifiants, montant et devise. Les **25 dépôts et la recharge** sont tous `FAILED` chez KPay, encore `PENDING` localement au moment du relevé. Aucun appel d’initiation, aucun rapprochement appliqué, aucun changement de solde. Les deux opérations sandbox sont exclues. Le relevé par ID d’opération PostgreSQL est dans `/tmp/vn311b/private-status.json`, permissions `0600`. |
| Webhooks | La [documentation officielle KPay](https://kpay.site/documentation/webhooks) indique trois tentatives avec délais de 1, 2 et 4 secondes, un délai de réponse de 3 secondes et des reprises sur 5xx ou erreur réseau. Cette fenêtre est trop courte pour une maintenance. Aucun tampon durable de webhooks n’a été établi. Utiliser la liste durable des opérations et références prestataires dans PostgreSQL, puis le rapprochement existant sur chaque référence. Avant la fenêtre, vérifier dans l’application marchande KPay que les callbacks de dépôts et de retraits pointent vers `/api/payments/webhook`, via leur URL dédiée ou le fallback. |
| Render | Aucun accès au compte de gestion. Dans **Dashboard → service API → Deploys**, ouvrir le déploiement actif et relever le SHA, le lien du commit et la commande de démarrage. Dans le projet, relever pour chaque **Background Worker**, **Cron Job**, service privé ou réplique son rôle, son SHA et sa commande. Confirmer également les lanceurs hors Render et les processus de développement connectés à la base partagée. Le code local révèle quatre chemins à drainer : webhook signé, lectures de statut qui rapprochent, vérification administrative et écritures directes des flux (paiements, retraits, portefeuille, édition des soldes). Les outils d’exploitation ne doivent pas pouvoir écrire pendant la fenêtre. [Déploiements Render](https://render.com/docs/deploys) · [Workers Render](https://render.com/docs/background-workers) |
| Rôle applicatif | 31.1 a identifié `postgres` comme propriétaire depuis la connexion locale. Ce constat ne prouve pas le rôle de Render. Depuis **Shell** du service, exécuter la commande ci-dessous et relever le rôle de chaque écrivain. Si le service utilise `postgres`, préparer avant la bascule un rôle de connexion applicatif non propriétaire, sans attribut privilégié et sans appartenance au rôle propriétaire. Lui attribuer les droits métier nécessaires sur les objets actuels, dont `SELECT` et le droit de verrouillage sur les lignes métier verrouillées, `INSERT` et `UPDATE` selon les écrivains, et les droits de séquence correspondants. Vérifier les droits avec chaque écrivain. Le [lanceur 31.1](../../scripts/prepare-financial-cutover.js) ajoute les droits comptables minimaux et retire les droits API hérités atomiquement. L’alimentation et les justificatifs restent réservés à l’opérateur de rapprochement habilité. Aucun changement de droits appliqué. |
| Sauvegarde Supabase | Le compte de gestion est indisponible. Dans **Database → Backups**, relever le dernier point restaurable avec date UTC et rétention. Si PITR est actif, relever le premier et le dernier point restaurable sous **Point in Time**. Ouvrir l’écran de confirmation pour identifier le projet cible et l’opérateur habilité, puis quitter sans lancer de restauration. Consigner le point retenu, la couverture jusqu’à la coupure et la procédure de récupération des accès des rôles personnalisés. Si aucun point adapté ne couvre la fenêtre, préparer un export logique privé sur la base existante et valider la procédure avant la coupure. [Sauvegardes et restauration Supabase](https://supabase.com/docs/guides/platform/backups) |

Depuis le Shell Render, dans le dépôt de chaque écrivain utilisant la configuration de l’API :

```sh
node -e 'const db=require("./src/config/database"); db.query("SELECT current_user, session_user, current_schema()",{logging:false}).then(([rows])=>console.log(rows)).catch(()=>{process.exitCode=1}).finally(()=>db.close())'
```

Pour préparer la liste privée de coupure et retrouver l’identifiant attendu par l’API admin :

```sql
SELECT id AS operation_id, domain_id AS transaction_id, kind, status, provider_id
FROM kpay_operations
WHERE environment = 'production' AND status NOT IN ('COMPLETED','FAILED','CANCELLED')
ORDER BY created_at, id;
```

## Ordre de bascule à valider

1. Identifier les SHA actifs et le SHA compatible de remplacement. Vérifier que ce dernier utilise le journal des réserves, conserve les snapshots historiques, démarre avec la base actuelle et que son rôle dédié dispose des accès métier. Sur tous les écrivains et le lanceur, garder `WITHDRAWAL_VOTENOW_PAYS_ENABLED=false`, `WALLET_TOPUP_FEES_ENABLED=false` et `WALLET_CARD_IDENTITY_ENABLED=false`. Garder l’identité Card et les finalisations sandbox hors périmètre.
2. Fermer les nouvelles opérations, les activités admin financières et les rapprochements automatiques des deux environnements. Désactiver les redéploiements automatiques pour la fenêtre et drainer tous les anciens écrivains. Capturer la liste complète des opérations production non terminales et leurs références après drainage, ainsi que les positions et le point restaurable. En cas de callback sans consommateur compatible, éviter de renvoyer un acquittement de traitement. Garder cette liste pour récupérer les statuts au-delà de la courte redélivrance KPay.
3. Sous rôle propriétaire, exécuter la commande `--apply` du lanceur 31.1 **après approbation**, puis `psql -X -v ON_ERROR_STOP=1 -f scripts/check-financial-cutover.sql` avec la connexion distante, en gardant les anciens écrivains arrêtés. Comparer les ouvertures au constat de coupure. Vérifier les ACL avec le rôle applicatif et les trois options désactivées.
4. Déployer uniquement les SHA compatibles, initiations toujours fermées. Réactiver le webhook et la vérification authentifiée sur les opérations existantes. Relire la liste de coupure par GET KPay et traiter les états confirmés via l’action existante `POST /api/admin/transactions/:type/:id/verify` avec motif, `type=vote`, `topup` ou `withdrawal` selon le flux, `:id=transaction_id` et un corps JSON contenant `reason` (10 à 500 caractères). Cette action écrit localement et est réservée à la reprise approuvée. Pour les 26 échecs, vérifier la concordance de l’état local et l’absence de crédit. Les éventuelles opérations inconnues restent sous leur référence existante. Ouvrir les initiations après rapprochement, une fois les écarts résolus ou explicitement consignés.
