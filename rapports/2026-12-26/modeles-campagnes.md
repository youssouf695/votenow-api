# Étape des modèles, modèles globaux et page des campagnes

Statut : terminé en local, non commité, non déployé. Migrations appliquées sur la base partagée.

## Réalisé
- Étape 5 : campagne affichée d'emblée avec le modèle par défaut, choix d'une couleur, modèles assortis, réglages simples, annulation, lien vers le studio.
- Modèles : une campagne personnalisée devient un modèle privé à la publication (un par campagne). Administration dans Configurations > Modèles de campagne : rendre global, renommer, mettre par défaut, retirer, proposer à nouveau.
- Fond dessiné quand la campagne n'a pas d'image ; avatar femme, homme ou neutre quand un candidat n'a pas de photo.
- Page publique : chargement au défilement par 9, bouton après 27, cartes teintées, retour à la même position.
- Bugs corrigés : ouverture du studio, enregistrement d'un modèle personnel, touche Échap sur deux fenêtres ouvertes.
- Bug bloquant trouvé à la vérification : les routes `/api/users/me/…` (modèles personnels, bibliothèque de photos) n'étaient pas branchées dans l'API. Elles le sont maintenant (`src/routes/accountRoutes.js`).

## Base de données (additif, idempotent)
- `scripts/migrate-campaign-template-catalog.js --apply` : table `global_presentation_templates`, colonne `user_presentation_templates.event_id`.
- `scripts/migrate-candidate-avatar.js --apply` : colonne `candidates.avatar` (`female`, `male` ou NULL = neutre).
- Modèle par défaut sans action de l'administrateur : `DEFAULT_CAMPAIGN_TEMPLATE`, sinon `prestige`.

## Contrôles
- Web : `node --test tests/*.cjs` 34 réussis ; `next build` réussi ; ESLint : 3 erreurs déjà présentes (PublicCopyLink ×2, SetupPreview).
- API : `template-catalog.pg` 1 réussi (vraie base, transaction annulée) ; 28 réussis sur setup, profils, résultats publics, candidatures.
- Navigateur à 390 et 1280 avec une fausse API : aucun débordement, aucune erreur ; publication simulée seulement.

## Points ouverts
- Aucune vraie publication testée de bout en bout avec l'API réelle.
- Les brouillons commencés avant ce lot gardent leur ancien modèle de départ.
- Les listes des tableaux de bord gardent les initiales, pas les avatars.
- `POST /api/users/avatar` reste non branché : la dépendance `multer` n'est pas installée (hors périmètre).
- Redémarrer l'API locale pour prendre en compte ces changements.

## Ajustements après essai (26 décembre)

- Étape Apparence : la liste des modèles défile à la molette sur ordinateur, les boutons du bas restent visibles ; sur téléphone, les modèles sont sur deux colonnes et défilent avec la page.
- Inscription : case WhatsApp et explication retirées, il reste « Numéro WhatsApp de préférence ». Tout nouvel inscrit est contactable ; le retrait reste possible dans Paramètres. Les comptes existants gardent leur choix.
- Conditions d'utilisation : phrase sur le contact par WhatsApp ajoutée, FR et EN, version du 26 décembre 2026.
- Réglage administrateur « coché par défaut », sa route et ses scripts : retirés. La colonne `whatsapp_contact_default` reste en base, vide de sens et sans effet.
