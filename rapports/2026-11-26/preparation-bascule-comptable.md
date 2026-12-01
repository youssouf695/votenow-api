# Mission 31.1 — Préparation de la bascule comptable

**Décision : bascule à retenir.** Contrôle effectué en lecture seule sur le schéma partagé `public`, le 26 novembre 2026 à 19 h 45 UTC.

| Point | Résultat |
|---|---|
| Schéma | Catalogue installé (1 prestataire, 2 comptes, 8 capacités, 8 versions). Colonnes métier requises et déclencheurs du portefeuille présents. Journal financier, fonction de couverture, grand livre, tarifs VoteNow et socle sponsored-payout absents. La migration d’identité Card est également absente et reste hors périmètre. |
| Ouvertures provisoires | **27 680 FCFA** disponibles sur deux soldes organisateurs, **0 FCFA** réservés, **350 FCFA** sur deux portefeuilles Card. Les **27 680 FCFA** sont historiques non provisionnés. Aucun écart avec le journal portefeuille ni entre le disponible organisateur et sa reconstitution locale. **27 170 FCFA** de revenus historiques ont une provenance prestataire non confirmée. Rapprocher ces opérations avant de certifier la trésorerie correspondante. Ces montants n’alimentent aucune enveloppe. |
| Opérations en cours | 25 dépôts production, une recharge production et deux dépôts sandbox sont `PENDING`. Tous ont une référence prestataire. Aucun retrait ouvert. Les numéros et montants d’ouverture définitifs doivent être relevés après drainage. |
| Rôles | Le compte vérifié, `postgres`, possède les tables et peut migrer. Les droits par défaut attribuent lecture, écriture et exécution à `anon`, `authenticated` et `service_role` sur les futurs objets. Le lanceur préparé les retire dans la même transaction. L’identité et les droits complets du rôle applicatif déployé restent à confirmer. |
| Déploiement et sauvegarde | Le dépôt montre le webhook HMAC et le rapprochement par route de statut ou action admin. Les routes de statut peuvent donc écrire via des GET. Le dépôt ne démontre ni la révision Render active, ni l’inventaire des workers et tâches hébergés, ni la redélivrance effective. La sonde Render n’a pas abouti. `wal_level=logical` a été observé, sans preuve de sauvegarde récupérable ou de PITR. |

## Séquence à exécuter après validation

1. **Confirmer les écrivains.** Relever dans Render le SHA actif, les variables de tarification et les processus API, workers, tâches et scripts externes. Comparer au code préparé pour `postWithdrawal`, le webhook signé et les snapshots Mobile Money/Card. Le script d’ouverture couvre les réservations historiques, mais un ancien écrivain de retrait peut contourner leur journal. Préparer le rôle applicatif non propriétaire avec ses permissions métier existantes, vérifier sa connexion, et réserver les justificatifs au rôle de rapprochement contrôlé. Bloquer l’édition directe de `users.balance_fcfa` et les changements de rôle qui déplacent des positions sans écriture. Condamner les finalisations sandbox sur la base partagée après la coupure, car elles peuvent modifier les soldes opérationnels sans écriture de grand livre. Isoler les deux dépôts sandbox dans la liste de suivi.
2. **Fermer et sauvegarder.** Suspendre les écritures en dev et production, y compris les GET de rapprochement, webhooks, approbations et anciennes tâches. Drainer les transactions ouvertes. Pour les notifications, vérifier la redélivrance auprès du prestataire avant une fenêtre avec réponse `503`, ou conserver les notifications signées via le mécanisme durable existant s’il est confirmé. Éviter tout `2xx` avant traitement. Rapprocher les opérations en cours en lecture prestataire, sans relancer de transfert. Vérifier dans Supabase un point de sauvegarde et la procédure de restauration autorisée sur cette même infrastructure. Consigner l’heure, la rétention et l’accès opérateur. Prendre l’instantané privé de coupure avec les outils existants.
3. **Migrer une fois.** Positionner les trois flags à `false` dans les environnements des écrivains et du lanceur. Renseigner les variables `FINANCIAL_RUNTIME_ROLE` et `VOTENOW_KPAY_VOTE_FEE_BPS` avec le rôle dédié et le taux réellement déployé. Utiliser le lanceur ci-dessous avec la connexion propriétaire. Il réutilise `migrate-financial-book.js` puis verrouille les droits dans la même transaction. Le catalogue et l’identité Card restent hors de la commande.
4. **Contrôler avant la reprise.** Les trois positions doivent égaler leurs contreparties dans le grand livre, par titulaire et par retrait, en plus du contrôle global fourni. Comparer aux résultats du constat de coupure, vérifier solde de chaque lot, dates de couverture, déclencheurs actifs, taux Mobile Money et zéro financement/allocation. Avec le rôle applicatif réel, vérifier la lecture du livre, le refus d’alimentation, les droits nécessaires à la finalisation et l’étanchéité vis-à-vis des rôles API publics. Préserver les devis historiques et références intacts.
5. **Réouvrir.** Relancer uniquement le backend et les workers compatibles, avec les trois flags désactivés. Rejouer les notifications production conservées via le webhook signé et vérifier les 26 opérations via recherche prestataire authentifiée et mécanismes existants de rapprochement. Laisser les résultats incertains sous la référence initiale. Confirmer les états, l’unicité des écritures et les positions avant de rouvrir les initiations. Si la migration échoue, la transaction annule le DDL et les ouvertures. Après une première écriture confirmée, conserver le journal, geler les écrivains et rapprocher avant toute reprise. Une restauration brute risquerait d’effacer des confirmations prestataires ultérieures.

## Commandes

```sh
# Dans le dépôt API. Dossier privé et heure de coupure à renseigner.
umask 077
node scripts/audit-balances.js --output "${VN_PRIVATE_DIR}/positions-${VN_CUTOFF_UTC}.json"
# Sauvegarde vérifiée dans l’interface Supabase avant toute opération DDL.
node scripts/prepare-financial-cutover.js
# Exécuter la ligne suivante seulement après validation de la procédure.
WITHDRAWAL_VOTENOW_PAYS_ENABLED=false WALLET_TOPUP_FEES_ENABLED=false \
WALLET_CARD_IDENTITY_ENABLED=false node scripts/prepare-financial-cutover.js --apply
# Client existant connecté à la base distante, ou exécuter le SQL dans Supabase.
psql -X -v ON_ERROR_STOP=1 -f scripts/check-financial-cutover.sql
```

La bascule et les écritures d’ouverture n’ont pas été exécutées. Le lanceur additionnel a fait l’objet d’un contrôle de syntaxe et d’un passage en mode plan. Aucun paiement, retrait, push ni déploiement.
