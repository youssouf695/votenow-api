# STUDIO-07 — Brouillons, historique et médias (suite de STUDIO-06) — PARTIEL
**Livré (site uniquement, aucune migration)**
- Sauvegarde automatique du brouillon privé 4 s après chaque modification, via l'enregistrement existant à l'étape courante (aucune validation forcée, aucun changement d'étape). Protection existante par révision : une version plus récente n'est jamais écrasée (« Brouillon modifié ailleurs : rechargez »).
- Copie de secours sur l'appareil tant qu'une modification n'est pas enregistrée ; au retour, proposition « Restaurer / Ignorer » si la révision correspond.
- Annuler / Rétablir (boutons et Ctrl/Cmd+Z, Maj pour rétablir ; frappes rapprochées regroupées, 50 étapes).
- Indicateur discret : modifications en cours, enregistrement, enregistré à HH:MM, erreur, conflit. « Brouillon privé » distinct du bouton Publier existant, parcours de publication inchangé.
- Contrôle : ESLint. **Non testé** en navigateur.

**Restant**
- Historique des versions publiées (date, aperçu, restauration) : nouvelle table additive + enregistrement à la publication + écran. Non commencé, aucune migration appliquée.
- Bibliothèque des médias déjà importés et réutilisation : non commencé.
- Compression des nouvelles images : absente de l'envoi actuel, non commencée.
- Point d'attention : la copie de secours reste sur l'appareil (navigateur partagé) jusqu'à enregistrement ou « Ignorer ».
