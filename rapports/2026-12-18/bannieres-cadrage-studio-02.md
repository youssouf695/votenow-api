# STUDIO-02 — Bannières, cadrage et composition (suite de STUDIO-01 ; suivante : STUDIO-03)
- Réglage `banner` facultatif dans la configuration visuelle (zoom 100–300 %, position horizontale/verticale, hauteur, alignement et position du texte, voile couleur + opacité 0–100 %, image mobile) ; absent, le rendu des modèles et des campagnes existantes est inchangé.
- Studio : 4 compositions prêtes, réglages essentiels visibles, options avancées repliables, « Réinitialiser la bannière » sans toucher au reste. Validation côté API (valeurs bornées, image en https).
- Aperçu et page publique utilisent le même `CampaignSite` et le même module `lib/campaign/banner.js` : rendu identique par construction.
- Contrôles : ESLint, validation API (sans bannière, avec, valeur refusée). **Non fait (délai)** : captures 390/1280 clair/sombre ; cadrage par glisser dans l'aperçu (curseurs uniquement).
- Aucune migration ni configuration administrative. Déployer l'API avant le site.
