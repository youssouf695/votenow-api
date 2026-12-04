# Contrats et commissions — Mission 50

- Hiérarchie vérifiée : taux campagne > taux organisateur > taux global (15 % configuré comme référence). Les changements administratifs exigent un motif et sont audités ; les campagnes héritées suivent les nouveaux taux seulement si elles n'ont pas de surcharge ni de contrat accepté.
- L’organisateur voit le taux applicable sans mention « par défaut » et ne peut pas le négocier. L’envoi du contrat fige son contenu, son empreinte et son taux ; l’acceptation et la publication vérifient cette même valeur. Les historiques de paiement gardent leur taux et leurs montants figés.
- Les versions et preuves d’acceptation, le refus et le verrou de première publication sont déjà assurés par le module et sa migration existants ; aucune migration nouvelle. Un contrat accepté bloque un changement de taux incompatible.
- Lot 10 : supplément tarifaire facultatif par campagne reporté au backlog, non implémenté.
- Vérifications ciblées : syntaxe backend, scénario simulé d’héritage/verrou/audit, ESLint ciblé (0 erreur ; 1 avertissement hook préexistant), `git diff --check`.
