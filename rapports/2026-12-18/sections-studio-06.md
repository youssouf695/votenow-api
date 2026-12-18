# STUDIO-06 — Organisation et personnalisation des sections (suite de STUDIO-05 ; suivante : STUDIO-07)
- Groupe « Sections » du studio : ordre par glisser-déposer et boutons monter/descendre (mobile, clavier), masquer/afficher via les options existantes, titre, arrière-plan, couleur du texte et marge verticale par section, réinitialisation par section et « Ordre du modèle ».
- L'accueil (bannière et actions de vote) reste en tête, « Candidats » ne peut pas être masqué. Le classement reste soumis à la confidentialité des résultats : la personnalisation ne change que l'ordre et l'apparence.
- Réglage `sections` facultatif, validé côté API ; ordre appliqué par CSS dans le même rendu (aperçu, cadre tablette/mobile, page publique). Sans réglage, modèles (dont Prestige doré) et campagnes inchangés.
- Contrôles : rendu réel à 390 px (ordre candidats → podium → classement appliqué, titre personnalisé, débordement 0), validation API (1 valide, 3 refus), ESLint sans erreur. **Non fait (délai)** : captures du panneau du studio 390/1280 clair/sombre.
- Aucune migration. Déployer l'API avant le site.
