# STUDIO-07bis — Historique des versions (suite de STUDIO-07) — PARTIEL
**Livré**
- Migration additive `campaign-presentation-versions.sql` **appliquée sur la base partagée** : table `campaign_presentation_versions` (ajout seul, ULID, version, configuration, auteur, date) ; vide ; 17 campagnes avant/après, aucune donnée métier modifiée.
- Chaque publication par le studio enregistre automatiquement la configuration visuelle publiée, dans la même transaction.
- `GET /api/events/:id/presentation-versions` : réservé au propriétaire de la campagne (ou administrateur), 50 dernières versions.
- Copies de secours locales isolées par utilisateur et campagne, supprimées à la déconnexion ; l'ancienne clé non isolée est effacée.
- Contrôles : `node --check`, ESLint, vérification de la migration.

**Bloquant — décision attendue**
- Après publication, le studio est fermé et aucun écran ne modifie la configuration visuelle : « restaurer dans le brouillon privé » et « publier volontairement » n'ont pas de point d'entrée. Il faut une édition visuelle après publication (brouillon de présentation seul, sans toucher candidats, tarifs, votes ni finances). Non commencée : écran de consultation, aperçu et restauration des versions.
