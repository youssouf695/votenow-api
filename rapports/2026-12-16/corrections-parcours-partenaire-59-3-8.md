# Mission 59.3.8 — Corrections du parcours partenaire (suite de 59.3.7)
- Inscription : code du lien affiché, modifiable et supprimable ; code refusé = alerte, correction ou « Continuer sans parrain ». Le délai de 30 s ne bloque plus si aucun e-mail n'est parti ; le quota horaire reste actif.
- Bénéficiaires : saisie du code, renvoi et suppression disponibles après actualisation, avec les API existantes.
- Retraits : réponses limitées aux champs utiles et à `public_id`, côté partenaire et finances admin ; codes techniques masqués au partenaire.
- Convention : `GET /api/partners/agreement-preview`, lecture intégrale avant adhésion, sans création de dossier.
- Vérifié sur la base partagée : 13 articles, taux de 3 %, 0 dossier créé ; formulaire réel contrôlé de 320 à 1280 px ; tests de solde 5/5 ; lint sans erreur.
- Non vérifié à l'écran : bénéficiaires et lecture de la convention (session requise).
- Reste : l'UUID du bénéficiaire est encore transmis, car la table n'a pas de référence publique ; ajouter un ULID demande une migration à valider.
- Commits locaux : votenow `a2e41fe`, votenow-api `9973b66`. Aucun push ni déploiement ; redémarrer l'API locale.
