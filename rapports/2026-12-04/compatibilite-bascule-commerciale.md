# Mission 51.2bis — compatibilité et bascule commerciale

## Livraison locale

- Backend : `655679503f78b43ef59065a68079da535a347cab` (inclut la candidate 51.2 API `679769a6fad26b390d1fff98c9f0dab1e2cb12f9`).
- Frontend : `0d9d6c6a145e4b209823e2d02ae4a1b4f919b8af`.
- Aucun push, déploiement ni changement du schéma partagé. Le schéma partagé est encore pré-supplément.

## Compatibilité

- Avant migration, le backend vérifie les colonnes, triggers et droits. Si tous les champs sont absents, il retire les attributs supplémentaires du modèle Payment au démarrage; les devis externes et Card appliquent zéro supplément et les votes gardent leurs écritures historiques. Les routes admin de configuration répondent indisponible. Un schéma partiel ou des permissions incomplètes font échouer fermé.
- Après migration complète et redémarrage, les attributs sont conservés, les paramètres administratifs et leur audit sont disponibles, et le débit Card est écrit avant le passage du paiement à `success`.
- Vérifié : lecture seule sur le schéma partagé avant migration (`schema_ready=false`) et devis d’une campagne ouverte : 100 FCFA nominal, supplément 0, total 105 FCFA. Tests ciblés simulés pré/post migration couvrent Card et Mobile Money; syntaxe et `git diff --check` réussis.

## Arrêt commun des écrivains

`scripts/set-financial-maintenance.js` fournit un verrou PostgreSQL version-indépendant. Sous le rôle propriétaire, `--disable` place `votenow_app` en `NOLOGIN`, termine ses sessions ouvertes et vérifie qu’il n’en reste aucune; cela arrête accès API directs, instances anciennes/nouvelles et tâches utilisant le rôle runtime. `--enable` rétablit `LOGIN`. Arrêter manuellement tout script local connecté avec un rôle propriétaire : un écrivain privilégié n’est pas neutralisé par le verrou du rôle app.

## Procédure responsable (après autorisation)

1. Confirmer l’auto-déploiement désactivé, les SHAs et les variables Render actuelles. Faire l’inventaire et rapprocher les opérations non terminales; **aucun statut incertain** ne doit être réinitié. Arrêter les writers locaux/propriétaires.
2. `git fetch origin` dans les deux dépôts; vérifier `origin/main` ancêtre de la candidate (`git merge-base --is-ancestor origin/main <SHA>`). En cas de divergence, arrêter, rebaser sans force push. Puis pousser les SHAs candidats via `git push origin <SHA>:refs/heads/main`.
3. Déployer d’abord l’API `6556795…` pendant que le schéma est ancien : la candidate est compatible avec les deux versions. Vérifier son SHA live et les réponses normales; laisser finir le drainage de l’instance précédente.
4. Sauvegarder en privé, arrêter les writers locaux, suspendre `votenow-api` dans Render et confirmer l’arrêt complet. Avec DB_* configurés pour la connexion propriétaire :

   ```sh
   node scripts/set-financial-maintenance.js --disable
   node scripts/migrate-commercial-supplement.js --apply
   ```

5. Sous rôle propriétaire, vérifier colonnes et contraintes CHECK des cinq champs, triggers actifs `campaign_supplement_audit_guard`, `commercial_pricing_immutable`, `financial_book_vote`, fonctions présentes, ACL de `votenow_app` (SELECT/UPDATE paramètres événement; SELECT/INSERT colonnes de snapshot Payment), aucune lecture commerciale attribuée à `anon`/`authenticated`/`service_role`, soldes et journal identiques à la sauvegarde.
6. Déployer le frontend `0d9d6c6…` pendant que l’API reste suspendue. Rétablir ensuite le runtime role et le service :

   ```sh
   node scripts/set-financial-maintenance.js --enable
   ```

   Reprendre `votenow-api` dans Render (candidate `6556795…`). Contrôler devis Mobile Money/Card, paramètres admin, callback/réconciliation des références conservées et soldes. Ne rouvrir les opérations qu’après succès.

Pendant la suspension, les callbacks ne sont pas servis. Drain préalable obligatoire; à la reprise, rapprocher les références d’origine auprès du prestataire, sans nouvelle initiation. Si l’inventaire contient une opération incertaine, reporter la fenêtre.

## Variables Render

Aucune nouvelle variable n’est introduite. Pour le MVP complet, les valeurs cibles sont `WITHDRAWAL_VOTENOW_PAYS_ENABLED=true` (si capacités/net et financement sponsorisé réels restent admissibles), `WALLET_TOPUP_FEES_ENABLED=true` (tarif versionné `card_topup` actif et prestataire éligible), `WALLET_CARD_IDENTITY_ENABLED=true` (socle Card actif et clés Card existantes conservées). Ces flags n’ont pas à être basculés pour la maintenance : service suspendu et rôle NOLOGIN font office d’arrêt. Vérifier `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL` et les variables/secrets provider déjà configurés dans Render; aucun nom nouveau n’est requis. Ne pas remplacer les clés cryptographiques.

Les références Render consignées antérieurement ne sont pas une lecture live; le responsable doit confirmer le SHA courant et les valeurs présentes avant l’opération.
