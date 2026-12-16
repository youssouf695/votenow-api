# Mission 59.3.10 — Finalisation des interfaces partenaires (suite de 59.3.9)
- Liens (parrainage et campagnes) : en local, affichage et copie suivent l'adresse réellement ouverte (vérifié sur 3002) ; WhatsApp utilise toujours `https://votenow.cm`, ou `NEXT_PUBLIC_SITE_URL` si définie.
- Performance, mesurée au niveau du service sur la base partagée : `/partners/me` 2,2 s → 0,57 s ; `/partners/finance` 1,1 s → 0,4 s ; premier appel à froid 1,6 s. Réponses identiques avant/après ; aucun solde mis en cache.
- Profil partenaire chargé une fois puis partagé entre onglets (60 s) ; soldes relus à chaque vue financière, sans bloquer l'affichage.
- Interface : titre du bandeau blanc dans les deux thèmes ; six onglets toujours visibles ; cartes bordées ; espacements et boutons « Copier » repris ; débordement à 320 px corrigé dans le layout du tableau de bord.
- Corrigé en plus : « Recevoir le code » et « Confirmer le retrait » cumulaient des couleurs contradictoires (texte blanc sur fond blanc probable).
- Contrôles : six vues à 320/390/768/1280 px, clair et sombre, avec API simulée : aucun débordement de page, onglet actif visible ; ESLint sans erreur. Non vu : écrans d'adhésion et de signature.
- À faire : redémarrer l'API locale ; vérifier `CLIENT_URL`, toujours utilisée par l'API pour ses propres liens.
- Commits locaux dans les deux dépôts, sans push. Les changements 59.3.9 de l'API restent à commiter, sauf le correctif SQL 42P08, inclus ici. Suite : recette sur compte réel.
