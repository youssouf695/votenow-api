# Mission 31.1D — Migration comptable progressive

**Installation passive réalisée sur PostgreSQL partagé**, dans le schéma privé `votenow_financial_stage`. Le contrôle après commit confirme **9 tables, 22 index et 14 fonctions**, aucune donnée comptable et aucun accès de schéma pour les rôles API publics. Le schéma `public` ne contient aucun objet comptable nouveau. Aucun déclencheur ni clé étrangère de cette installation ne touche les tables métier en service. Le catalogue existant est réutilisé.

Les trois flags financiers restent désactivés. L’installation n’a exécuté ni ouverture, ni migration d’identité Card, ni opération financière, push ou déploiement. Les rapprochements et l’export de 31.1C ont été conservés.

## Activation coordonnée

Une fois les écrivains compatibles et le rôle applicatif dédié confirmés, utiliser la connexion propriétaire et renseigner `FINANCIAL_RUNTIME_ROLE` ainsi que `VOTENOW_KPAY_VOTE_FEE_BPS` avec le taux réellement en vigueur.

```sh
NODE_ENV=production WITHDRAWAL_VOTENOW_PAYS_ENABLED=false \
WALLET_TOPUP_FEES_ENABLED=false WALLET_CARD_IDENTITY_ENABLED=false \
node scripts/prepare-financial-cutover.js --activate

psql -X -v ON_ERROR_STOP=1 -f scripts/check-financial-cutover.sql
```

Le lanceur verrouille les tables métier avant de fixer l’heure de couverture, publie les objets passifs, ajoute les contraintes et les déclencheurs différés, initialise les tarifs et comptabilise les positions **au moment de la coupure**. Les mouvements validés avant les verrous sont pris en compte dans les soldes disponibles, réserves et soldes Card d’ouverture. Les mouvements achevés avant la couverture restent dans leur historique métier. Les écritures postérieures sont capturées par les déclencheurs. Le tout est atomique, permissions incluses. Les fonds historiques restent non provisionnés.

Le passage progressif et la reprise de soldes apparus entre l’installation et l’activation ont été vérifiés dans des schémas isolés annulés après le contrôle. L’activation sur la base partagée reste différée.
