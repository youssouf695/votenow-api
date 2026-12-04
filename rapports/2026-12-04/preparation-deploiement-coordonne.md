# Mission 51.2 — préparation du déploiement coordonné

> Procédure initiale remplacée par [la préparation 51.2bis](compatibilite-bascule-commerciale.md), qui ajoute la compatibilité pré-migration et le verrou runtime partagé. Suivre uniquement le document 51.2bis pour la bascule.

## Candidats locaux

- API : `679769a6fad26b390d1fff98c9f0dab1e2cb12f9` (`main`, arbre propre).
- Frontend : `0d9d6c6a145e4b209823e2d02ae4a1b4f919b8af` (`main`, arbre propre).
- Les deux branches locales sont en avance sur leurs références `origin/main` locales (11 et 9 commits). Ces références sont anciennes (`5793ca4` et `56f0fb3`) : `fetch` et vérification de l’ascendance requises avant push. Aucun push effectué.

## Compatibilité et blocage de séquencement

La candidate backend lit `commercial_supplement_rate` et `commercial_supplement_card_enabled` lors des devis, colonnes absentes avant migration : les devis de vote échoueront avant migration. Après migration, l’ancien écrivain Card n’insère pas le débit avant de passer le paiement à `success`, ordre exigé par le nouveau déclencheur `vn_book_vote`. Il ne faut donc ni migrer avant que l’ancien écrivain soit arrêté, ni laisser l’ancien écrivain actif après migration.

Le dernier SHA Render documenté reste `19250ab…`; son état courant n’a pas pu être relu depuis Render pendant cette préparation.

Render effectue un déploiement sans interruption : l’ancienne instance continue de recevoir du trafic pendant le démarrage de la nouvelle, puis reçoit SIGTERM après 60 s. Un service suspendu ne peut pas recevoir un déploiement (409). Le chemin sûr est donc : verrou de maintenance financier couvrant aussi le hostname `*.onrender.com` → déploiement candidate → drainage complet de l’ancienne instance → suspension → migration → reprise sur la candidate → déploiement frontend → retrait du verrou. **Si aucun verrou d’entrée couvrant les accès directs Render n’est disponible, ne pas lancer cette bascule** : un verrou applicatif temporaire ou un mécanisme équivalent doit d’abord être préparé. Les pages frontend seules et la désactivation des fournisseurs ne bloquent pas les votes Card/transferts internes.

## Variables Render

Aucune nouvelle variable n’est introduite par ces commits ni nécessaire à la migration. Configuration à relire dans Render, sans changer les secrets : `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL` (le backend utilise ces `DB_*`, pas `DATABASE_URL`); `NODE_ENV`, `PORT`, `APP_URL`, `CLIENT_URL`; configuration existante KPay/CamPay et `PAYMENT_PROVIDER_MANAGER_ENABLED`; `VOTENOW_KPAY_VOTE_FEE_BPS`; garder `WITHDRAWAL_VOTENOW_PAYS_ENABLED`, `WALLET_TOPUP_FEES_ENABLED` et `WALLET_CARD_IDENTITY_ENABLED` à `false` pendant et après cette bascule. Le dernier relevé Render de novembre n’est pas une lecture actuelle : confirmer les noms et états présents dans Render avant la fenêtre. Aucun secret ni valeur n’est reproduit ici.

## Ordre opératoire — seulement après autorisation du responsable

1. Confirmer déploiement manuel/auto-déploiement désactivé; relever la config Render et les deux SHAs candidats. Vérifier l’absence d’opérations non terminales; ne pas réinitier celles dont le résultat est incertain. Arrêter les processus locaux et scripts utilisant la base partagée.
   Sauvegarde logique privée à refaire juste avant la coupure (connexion propriétaire, mot de passe demandé interactivement; conserver le dump hors dépôt) :

   ```sh
   umask 077
   pg_dump "host=$DB_HOST port=$DB_PORT dbname=$DB_NAME user=$DB_USER sslmode=require" \
     --format=custom --no-owner --no-privileges \
     --file="/tmp/votenow-commercial-$(date +%F-%H%M%S).dump"
   ```

2. Rafraîchir les refs et vérifier qu’un push normal est possible :

   ```sh
   git -C ~/workspace/clients/votenow-api fetch origin
   git -C ~/workspace/clients/votenow fetch origin
   git -C ~/workspace/clients/votenow-api merge-base --is-ancestor origin/main 679769a6fad26b390d1fff98c9f0dab1e2cb12f9
   git -C ~/workspace/clients/votenow merge-base --is-ancestor origin/main 0d9d6c6a145e4b209823e2d02ae4a1b4f919b8af
   git -C ~/workspace/clients/votenow-api push origin 679769a6fad26b390d1fff98c9f0dab1e2cb12f9:refs/heads/main
   git -C ~/workspace/clients/votenow push origin 0d9d6c6a145e4b209823e2d02ae4a1b4f919b8af:refs/heads/main
   ```

   Si l’ascendance échoue, arrêter : intégrer `origin/main` par rebase, contrôler les changements fonctionnels et remplacer les SHAs; jamais de force push.
3. Activer le verrou de maintenance financier au point d’entrée (votes, Card, recharges, transferts, retraits et écritures administratives) et vérifier qu’il bloque aussi le domaine Render direct. Garder ce verrou jusqu’au contrôle final.
4. Dans Render, déployer le commit API précis `679769a…` (service `votenow-api`). Vérifier le SHA live et le démarrage, puis attendre la fin du drainage de l’ancienne instance (au moins le SIGTERM après 60 s et confirmation qu’elle ne traite plus de requêtes). Les devis de vote restent indisponibles tant que le schéma n’est pas migré; le verrou empêche les écritures pendant cet intervalle.
5. Suspendre `votenow-api` et confirmer son arrêt complet. Créer immédiatement une sauvegarde logique privée et vérifier son intégrité. Sous le rôle propriétaire, depuis le dépôt API avec la connexion DB propriétaire :

   ```sh
   cd ~/workspace/clients/votenow-api
   node scripts/migrate-commercial-supplement.js --apply
   ```

6. Toujours avant reprise : vérifier `events.commercial_supplement_rate` (défaut 0) et `commercial_supplement_card_enabled` (défaut false), les trois colonnes tarifaires `payments`, leurs CHECK, les deux triggers et fonctions `vn_guard_campaign_supplement_audit`, `vn_commercial_pricing_immutable`, `vn_book_vote`; vérifier SELECT/UPDATE sur les deux colonnes événement et SELECT/INSERT sur les colonnes internes paiement pour `votenow_app`, et l’absence de lecture pour `anon`, `authenticated`, `service_role`/`PUBLIC`. Comparer comptes/agrégats de soldes et journal à la sauvegarde. Ne pas réécrire l’historique.

   Contrôles de catalogue/ACL à exécuter en SQL sous rôle propriétaire :

   ```sql
   SELECT table_name,column_name,column_default,is_nullable
   FROM information_schema.columns
   WHERE (table_name='events' AND column_name IN ('commercial_supplement_rate','commercial_supplement_card_enabled'))
      OR (table_name='payments' AND column_name IN ('commercial_supplement_amount','commercial_supplement_rate_applied','commercial_pricing_snapshot'));
   SELECT tgname,tgenabled,pg_get_triggerdef(oid) FROM pg_trigger
   WHERE NOT tgisinternal AND tgname IN ('campaign_supplement_audit_guard','commercial_pricing_immutable','financial_book_vote');
   SELECT has_column_privilege('votenow_app','events','commercial_supplement_rate','SELECT'),
          has_column_privilege('votenow_app','events','commercial_supplement_card_enabled','UPDATE'),
          has_column_privilege('votenow_app','payments','commercial_supplement_amount','SELECT'),
          has_column_privilege('votenow_app','payments','commercial_supplement_amount','INSERT');
   ```
7. Reprendre le service Render (la candidate API doit rester le SHA contrôlé). Vérifier démarrage, disponibilité API et absence d’erreur SQL. Déployer le frontend `0d9d6c6…` depuis Deploys → Manual Deploy → Deploy a specific commit; vérifier le SHA et le résumé votant nominal/frais agrégés/total, sans taux ni ventilation interne.
8. Retirer le verrou seulement après vérification des devis Mobile Money/Card, statut des opérations en attente, endpoints de paiement, soldes inchangés et absence de champs internes dans les réponses publiques/organisateur. Garder les trois flags à `false`.

## Reprise

- Push/build API échoué avant migration : conserver le schéma inchangé; corriger ou revenir à l’ancien SHA, puis rouvrir après contrôles.
- Migration échouée : son script est transactionnel; garder maintenance, vérifier l’état du schéma et ne reprendre l’ancien backend que si la transaction a annulé tous les changements.
- Migration réussie mais API invalide : garder le verrou; corriger en avant avec le nouveau backend. Ne pas redéployer l’ancien écrivain Card sur le schéma migré. Restaurer la sauvegarde uniquement sous décision explicite et après arrêt de tous les écrivains.
- Frontend échoué : maintenir le verrou des paiements, corriger/redéployer le frontend compatible, puis seulement réouvrir.

Références opérationnelles Render : [déploiements](https://render.com/docs/deploys) (déploiement progressif, instance précédente et SIGTERM après 60 s), [deploy hooks](https://render.com/docs/deploy-hooks) (409 si service suspendu).
