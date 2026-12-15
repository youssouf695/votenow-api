# Retraits — valeurs initiales opérationnelles, 16 décembre 2026

## Référence et correction

- La politique historique (`rapports/2026-11-27/politique-validation-retraits.md` et `scripts/withdrawal-policy.sql`) activait le traitement automatique sans seuil individuel ; aucun montant de 400 000 FCFA n'était défini. La base partagée correspondait à cet état : `automatic=true`, `threshold_fcfa=NULL`, `email_notifications=false`, `cumulative_enabled=false`, `cumulative_threshold_fcfa=NULL`, `cumulative_window_minutes=1440`.
- Conformément à la valeur retenue en l'absence de seuil historique, la politique initiale devient : **seuil individuel 400 000 FCFA**, **plafond cumulatif 400 000 FCFA**, **fenêtre glissante 1 440 minutes (24 h)**, **protection cumulative activée**. Les notifications restent désactivées par défaut. Le seuil reste inclusif : une demande atteignant un seuil passe en validation administrative.
- `scripts/withdrawal-policy.sql` pose ces valeurs pour les installations neuves et complète une ancienne politique une seule fois. Le marqueur `defaults_seed_version=1` empêche une réexécution de remplacer les réglages administratifs ultérieurs, y compris un seuil volontairement vidé. Les valeurs non nulles déjà personnalisées sont conservées. La base reste la source des valeurs effectives : le backend les lit pour calculer le mode de traitement et le frontend les charge dans le formulaire d'administration, où les seuils, la durée et les modes restent modifiables.

## Base distante partagée

- Cible vérifiée avant écriture : `aws-0-eu-west-1.pooler.supabase.com`, base `postgres`, schéma `public`, rôle `postgres`.
- Avant application : `automatic=true`, `threshold_fcfa=NULL`, `email_notifications=false`, `cumulative_enabled=false`, `cumulative_threshold_fcfa=NULL`, `cumulative_window_minutes=1440`.
- Migration idempotente `node scripts/migrate-withdrawal-policy.js --apply` exécutée et validée en transaction. Après application, le service `withdrawalReview.policy()` lit `automatic=true`, `threshold_fcfa=400000`, `email_notifications=false`, `cumulative_enabled=true`, `cumulative_threshold_fcfa=400000`, `cumulative_window_minutes=1440`. Les défauts des colonnes et `defaults_seed_version=1` sont confirmés.
- Aucun transfert financier, push ou déploiement. L'interface déjà déployée ne changera qu'après un déploiement ultérieur du frontend.

## Vérifications ciblées

- Deux schémas temporaires créés puis supprimés sur la base distante : une installation neuve et une ancienne politique reçoivent les mêmes valeurs ; après personnalisation des six réglages, une réexécution de la migration les préserve ; un seuil remis explicitement à `NULL` après initialisation reste `NULL` à la réexécution. **Réussi.**
- Lecture de la politique et des défauts SQL sur la base partagée après migration : **réussie**. ESLint ciblé du formulaire d'administration et `git diff --check` : **réussis**. Les tests de retrait déjà réussis n'ont pas été relancés.
- La politique historique ne possède pas de journal des modifications administratives. Une ancienne valeur `NULL` ou `false` identique à la valeur d'origine ne permet pas, à elle seule, de distinguer un choix explicite d'une valeur jamais modifiée. La ligne partagée correspondait exactement aux valeurs d'origine documentées ; le marqueur protège désormais les personnalisations futures.
