# STUDIO-05 — Responsive et aperçu multi-écrans (suite de STUDIO-04 ; suivante : STUDIO-06)
- Aperçu Ordinateur / Tablette (768 px) / Mobile (390 px). Tablette et mobile s'affichent dans un cadre à la largeur réelle (`/events/studio-preview`, même rendu `CampaignSite`, brouillon transmis par message de même origine) : les règles responsives du site public s'appliquent, sans réduction visuelle. Clic dans le cadre = sélection du composant.
- Réglages facultatifs par appareil (options avancées du groupe Candidats) : colonnes de cartes, espace entre cartes, marge des sections, avec réinitialisation par appareil. Sans réglage, l'adaptation automatique du modèle reste appliquée.
- Garde-fous ajoutés à toutes les campagnes : pas de défilement horizontal (`overflow-x: clip`), coupure des mots trop longs.
- Contrôle : cadre mobile mesuré à 390 px, débordement 0, 2 colonnes appliquées ; validation API (valeur valide acceptée, hors limite refusée). **Non fait (délai)** : captures studio complètes 390/1280 clair/sombre.
- Aucune migration. Déployer l'API avant le site.
