# Mission 51.3 — état du déploiement groupé

## État

- API candidate locale présente et worktree propre : `655679503f78b43ef59065a68079da535a347cab`.
- Frontend candidate locale présente et worktree propre : `0d9d6c6a145e4b209823e2d02ae4a1b4f919b8af`.
- Push non effectué : `git fetch origin` échoue par refus de la clé publique. Aucun agent Windows SSH n’est joignable dans cette session; la clé locale par défaut n’est pas reconnue par GitHub. Les références distantes restent non vérifiées.
- Render non accessible depuis cette session : aucun connecteur, CLI ou credential Render disponible. SHA réellement déployé et drainage non confirmés.
- Les trois flags sont `true` dans le `.env` local; les valeurs Render n’ont pas été consultées.
- Aucune opération financière ni migration partagée effectuée. Aucun verrou PostgreSQL activé. Aucune sauvegarde finale prise, car les écrivains ne sont pas confirmés arrêtés.

## Reprise requise

1. Rendre l’agent SSH existant de Samuel Fomo accessible à cette session, sans transmettre la clé privée. Vérifier `ssh -T git@github.com` et l’identité attendue.
2. Après push normal et vérification des SHAs distants, le responsable déploie sur Render le commit API `655679503f78b43ef59065a68079da535a347cab`, puis confirme le SHA live et la fin du drainage de l’ancienne instance.
3. Reprendre alors la procédure 51.2bis : inventaire/rapprochement, suspension Render, arrêt des writers locaux, verrou runtime, sauvegarde finale, migration, contrôles, déploiement frontend, réactivation et reprise.

Ne pas appliquer `migrate-commercial-supplement.js --apply` avant la confirmation du déploiement compatible et de l’arrêt complet des anciens écrivains.
