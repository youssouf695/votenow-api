# Clôture contractuelle 51.5bis — 2026-12-11

- **Migration non appliquée : incompatibilité réelle.** `origin/main` est `cd48778708fcd5b482b6e83de825f507b7ee0e5c`; l’API compatible est seulement locale (`d0bf63c684b7078efea7582b41a04e5d4f274640`). Le code précédent accepte un contrat par simple changement de statut et ne renseigne ni consentements, ni signataire, ni PDF signé. La migration impose ces champs pour `pending → accepted`; l’ancienne API échouerait et les nouveaux contrats ne pourraient pas être signés. Déployer d’abord une API compatible, puis appliquer la migration.
- **Documents non accessibles :** aucune copie de `VoteNow_Modele_Contrat.pdf`, du cachet ou du paraphe n’a été trouvée dans `/mnt/data`, `/tmp` ou `/home/samuelfomo`. Aucun rendu fidèle, spécimen ou PDF d’exemple n’a donc été fabriqué.
- Aucun changement de base partagée n’a été exécuté.
