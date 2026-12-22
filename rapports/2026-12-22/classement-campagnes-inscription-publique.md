# Classement des campagnes et inscription publique — 22 décembre 2026

**Statut final** — Terminé.

Début à 06 h 06 min 32 s, fin des corrections et contrôles à 06 h 13 min 14 s (Africa/Douala). Durée réelle de 6 min 42 s avant clôture Git du rapport. Échéance à 06 h 26 min 32 s.

## Périmètre et résultat

- La liste publique suivait la création décroissante. Les campagnes en cours suivent maintenant le compteur existant `total_votes` décroissant, puis la création décroissante et l’identifiant croissant. Un compteur nul vaut zéro. Les campagnes terminées et à venir gardent leurs emplacements chronologiques dans la vue mixte. Leurs filtres restent chronologiques. L’accueil et la liste affichent directement le tableau de l’API.
- Le formulaire proposait Organisateur ou Votant. Désormais, le serveur impose `organizer` à la préparation et à la confirmation OTP, même avec une ancienne demande en attente. Les champs de rôle hérités ou manipulés sont ignorés. Le parrainage reste facultatif. Aucun compte existant modifié.

## Fichiers concernés

### votenow-api

- `src/services/publicCampaigns.js` applique le tri global avant pagination. En vue mixte, une fenêtre SQL détermine le décalage des campagnes en cours. Une transaction en lecture répétable garantit une vue cohérente entre les requêtes.
- `src/controllers/eventController.js` utilise ce classement et un instant de référence commun, retire le compteur technique et conserve le masquage des résultats.
- `src/controllers/registrationController.js` fixe le rôle et retire les contrôles liés à l’ancien choix.
- `tests/public-campaign-order.test.cjs` couvre recherche, égalités, zéro, dates, statuts, exclusion des archives et brouillons, pages de 1, 2, 3 et 9 éléments.
- `tests/public-registration.test.cjs` couvre rôle absent, anciens rôles, manipulation, OTP incorrect puis correct, jeton et parrainage.
- `rapports/2026-12-22/classement-campagnes-inscription-publique.md` consigne la mission.

### votenow

- `app/register/page.js` retire le sélecteur, son état, le paramètre de rôle de l’URL et de la requête, et les conditions de parrainage associées. Commit local `d404619bd003623733643f077f8363d50ea3b0e7`.

## Contrôles

Exécution individuelle avec Node des fichiers suivants dans les répertoires tests respectifs.

| Suite | Réussis | Ignorés |
|---|---:|---:|
| API public-campaign-order.test.cjs | 1 | 0 |
| API public-registration.test.cjs | 4 | 0 |
| API campaign-foundations.test.cjs | 10 | 0 |
| API public-results.test.cjs | 5 | 1 |
| Site vote-quote.test.cjs | 3 | 0 |
| Site campaign-creation.test.cjs | 1 | 0 |

- Bilan final de 24 réussites et aucun échec. Une première attente erronée du jeu de recherche a été corrigée et la suite relancée. Les SELECT Sequelize ont été exécutés sur SQLite en mémoire avec adaptation de ILIKE en LIKE. Les services externes, la persistance des inscriptions et les transactions sont simulés.
- Quatre simulations ponctuelles du gestionnaire frontend ont vérifié l’absence de rôle, le passage à l’étape OTP et les variantes du parrainage. Lecture et assertions sur les sources de l’accueil et de la liste confirmant le rendu par map sans nouveau tri.
- ESLint sur le formulaire sans erreur. L’avertissement sur img était déjà présent dans HEAD avant modification.
- Revue de git diff, git diff --check et git status dans les deux dépôts, initialement propres. Seuls les fichiers listés sont concernés. Aucun changement de configuration, dépendance ou secret. Aucune migration, publication, relance de service ou opération distante.

## Limites

Le test PostgreSQL facultatif de classement de plus de 100 candidats est désactivé sans PUBLIC_RESULTS_PG. Aucun accès à une base réelle, envoi de mail, paiement, test navigateur, build complet ou suite globale. La vérification a privilégié des tests isolés et ciblés. Le coût de la requête supplémentaire en vue mixte reste à mesurer en charge. L’ordre est stable à données et statuts constants. De nouveaux votes ou une clôture entre deux requêtes HTTP peuvent déplacer une campagne. La position relative des campagnes peut indiquer leur popularité même si les compteurs sont masqués.
