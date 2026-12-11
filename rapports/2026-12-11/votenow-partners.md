# VoteNow Partners — 2026-12-11

- Ajout du programme administrable (activation, part éligible, périmètre, convention versionnée, motif et historique), adhésion/signature avec les quatre consentements et PDF, code/lien de parrainage, attribution unique, dashboard public-only, partage, notifications in-app et administration avec historique des suspensions.
- Ajout d'une migration additive dans `scripts/votenow-partners.sql` et de son lanceur `scripts/migrate-votenow-partners.js`. Migration non appliquée : l'activation reste gardée par la migration de signature contractuelle 51.5, qui doit d'abord être déployée et vérifiée. Aucun flux financier modifié; commissions et paiements partenaire hors périmètre 53.1.
- Vérifications ciblées : `node --check` backend, normalisation du code de parrainage, ESLint des six fichiers frontend (aucune erreur; avertissements `<img>` préexistants/limités aux couvertures). Pas de DB distante ni de migration exécutée.
- Limite : les notifications sont persistées et visibles dans l'espace partenaire; aucun envoi email n'est ajouté dans ce lot.
