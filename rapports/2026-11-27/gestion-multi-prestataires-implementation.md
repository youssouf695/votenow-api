# Mission 32.2 — Gestion multi-prestataires

- **CamPay**. Adaptateur d’authentification, encaissement, retrait, solde et historique. Les callbacks POST signés sont enregistrés comme indices puis vérifiés via la consultation authentifiée. Un rapprochement périodique couvre aussi les tentatives avec une référence connue. Les sorties restent rattachées au prestataire choisi. Un résultat incertain interdit toute bascule.
- **Routage et finances**. CamPay a la priorité nominale 1 et KPay la priorité 2. La sélection tient compte du rail, des bornes, des tarifs et de la fiabilité. Un changement de total impose un nouveau consentement. Les frais client par capacité sont versionnés séparément des coûts et alimentent le grand livre existant. Les nouveaux retraits préservent le montant demandé comme net et exigent une capacité certifiée, une trésorerie observée et une enveloppe réellement financée. Les retraits historiques conservent leur contrat. Le transfert interne reste au backlog.
- **Administration et parcours**. Une page présente trésorerie observée et datée, frais collectés, coûts constatés, solde comptable, priorités et disponibilité. La configuration détaillée reste repliée. Les parcours publics choisissent le réseau et confirment le devis. Le skill frontend-design a guidé la hiérarchie du tableau et les contrôles mobiles.
- **Migration appliquée sur PostgreSQL partagé**. Colonnes de certification et tarif client, tables de fiabilité, de soldes et d’indices de callback, garde de verrouillage de l’enveloppe et lignes CamPay désactivées. Catalogue vérifié avec `votenow_app` avec 4 comptes, 16 capacités et zéro financement. Simulations ciblées de sélection, basculement avant envoi, blocage après envoi et net exact. Syntaxe JSX et chargement des routes vérifiés.

## Configuration et prérequis de recette

Réutiliser `PAYMENT_PROVIDER_MANAGER_ENABLED=true` pour le routage multi-prestataires et `WALLET_TOPUP_FEES_ENABLED=true` pour les frais de recharge lorsque leur activation est autorisée. Réglages facultatifs de fiabilité `PROVIDER_FAILURE_THRESHOLD` (3) et `PROVIDER_COOLDOWN_SECONDS` (120). Aucune variable de déploiement modifiée.

Pour chaque environnement et compte CamPay, préfixe `CAMPAY_<PRODUCTION|SANDBOX>_<ACCOUNT>`, compte initial `DEFAULT`. Fournir `_TOKEN` ou le couple `_USERNAME` et `_PASSWORD`, `_WEBHOOK_KEY`, et les préfixes locaux vérifiés `_MTN_PREFIXES` et `_ORANGE_PREFIXES`. Déclarer le callback POST `/api/payments/webhook/campay/<environment>/<account>`. Publier les limites et tarifs contractuels puis autoriser les capacités validées. Les taux publicitaires n’ont pas été amorcés.

Pour le retrait, confirmer le contrat et les champs de preuve du net et du coût avant de renseigner `_PAYOUT_NET_FIELD`, `_PAYOUT_FEE_FIELD` et la certification de la capacité. Le solde KPay n’a pu être observé lors du contrôle (HTTP 503). Aucune route de retrait sponsorisée n’est prête sans trésorerie observée et financement réel. Les cas CamPay sans référence fournisseur ou avec données contradictoires exigent une revue, sans nouvel envoi automatique.

Aucun paiement réel, push, déploiement ou arrêt Render.
