# Mission 61 — Contrats organisateurs (suite de 60.3bis)
**Corrigé**
- Aucun modèle par défaut en base : toute création de campagne échouait (503). Le brouillon se crée désormais ; la publication reste soumise à la signature.
- Brouillons sans contrat (7 en base) ou contrat périmé (taux, titre, dates) : le contrat est préparé ou renouvelé à l'étape 5 et depuis la campagne ; l'ancienne version est conservée.
- Changement de commission par l'administrateur pendant la création : n'oblige plus l'organisateur à perdre ses saisies.
- Téléphone ou dates absents : ne bloquent plus le contrat. Dates au fuseau de Douala. Contrat standard affiché au taux réel de l'organisateur.
- Écrans : accès direct au contrat depuis l'étape 5, retour à la campagne, alerte administrateur sans modèle par défaut, variables inconnues ou manquantes refusées.
- Modèle de référence (`references/contrats`) transcrit et proposé dans « Nouveau modèle », non activé. Adapté : immatriculation, adresse et qualité du signataire organisateur non collectées, remplacées par e-mail et téléphone.

**Contrôlé** (parcours réel en transaction annulée) : création, taux 15 % puis 12,5 %, signature, PDF signé identique côté organisateur et administrateur, cloisonnement, verrou du taux, publication, historique immuable. ESLint sans erreur.

**Non terminé, à voir en recette**
- Le dernier passage du test s'est arrêté sur le téléphone absent du modèle standard : corrigé ensuite, test non relancé. L'assertion suivante (campagne déjà publiée sans contrat) n'a donc jamais été exécutée.
- Rendu visuel du PDF signé et des écrans modifiés : non contrôlé. Aucune relecture indépendante.
- API locale à redémarrer pour charger ces changements.

**Action requise** : faire valider juridiquement le modèle, renseigner Paramètres (raison sociale, immatriculation, adresse, représentant, droit applicable, conditions financières, durée), puis le choisir par défaut. D'ici là, aucune nouvelle campagne ne peut être publiée. Le seul modèle en base, « Modèle épreuve », est un essai. Aucune migration ; déployer l'API avant le site.
