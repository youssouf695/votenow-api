# Mission 60.1bis — Confidentialité et exactitude des résultats (suite de 60.1)
- Masqué = « Afficher les résultats » ou « Nombre de votes » désactivé, y compris après clôture (avant, une route les révélait à la clôture). Règle unique : `src/services/publicResults.js`.
- Campagnes publiques masquées : sans votes, totaux, montant collecté ni date de mise à jour ; candidats en ordre neutre. Classement, direct, votes récents et statistiques publiques répondent 403 ; la vérification d'un votant n'indique plus que s'il a voté.
- Faille corrigée : quatre routes organisateur (évolution, par candidat, horaires, liste des candidats) étaient lisibles par tout organisateur ; désormais propriétaire ou administrateur.
- Classement : rangs, ex æquo et total calculés en base sur tous les candidats actifs ; le direct relit la liste complète en version légère.
- Site : design 60.1 conservé ; l'ancienne page n'affiche plus de votes si les résultats sont masqués.
- Contrôles : tests dédiés 5/5 (dont 250 candidats, table temporaire) ; 10 campagnes réelles visibles inchangées ; masquage simulé en mémoire sur les vraies routes, aucune n'étant masquée en base ; vues à 390 et 1280 px.
- Constaté, non corrigé : `total_collected` reste public quand les résultats sont visibles ; le test « reconciliation retains failureReason » (`campaign-foundations`) échouait déjà avant cette mission.
- Commits locaux dans les deux dépôts, sans push. Déployer l'API avant le site.
