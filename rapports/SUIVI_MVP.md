# VoteNow, suivi jusqu'au MVP

Suite de « VOTENOW_SUIVI_REFONTE ». Mis à jour le 26 décembre 2026.
Légende : [x] terminé, [~] en cours, [ ] à venir, [?] en attente d'une décision.

## 1. Création d'une campagne et page publique
- [x] Étape des modèles : couleur d'abord, aperçu direct, liste qui défile
- [x] Modèles personnels gardés, modèle global choisi par l'administrateur
- [x] Page publique des campagnes : cartes aux couleurs de chaque campagne, chargement au défilement
- [x] Avatar femme, homme ou neutre quand le candidat n'a pas de photo
- [x] Inscription : « Numéro WhatsApp de préférence », sans case à cocher
- [x] Phrase sur le contact par WhatsApp dans les conditions d'utilisation
- [x] Push des deux dépôts (26 décembre)

## 2. Écrans publics et organisateur
- [x] Tour de 38 écrans, en clair et en sombre
- [x] Titres illisibles corrigés : Revenus, Retraits, Demander un retrait, Statistiques d'une campagne
- [x] Boutons bleu nuit sur fond bleu nuit corrigés en mode sombre
- [x] Doubles cadres des champs retirés : connexion, inscription, FAQ
- [x] Page d'une campagne : plus de bouton clair/sombre, vote et paiement au même thème
- [x] Horloge animée pour la clôture, Mes campagnes, Gérer une campagne, Connexion
- [x] Page Tarifs retirée (l'ancienne adresse renvoie vers la page Fonctionnalités)
- [x] Relief : un bloc coloré dominant par écran, vraies bordures, espaces entre les blocs, statistiques comprises
- [x] Squelettes à la place de « Chargement… »
- [x] Solde disponible de l'organisateur : couleur crème d'origine remise à sa demande (l'administrateur garde le bleu nuit)
- [x] Contrôle en 1280 et 390, clair et sombre : aucun débordement (écran Contrats de l'administrateur non contrôlé visuellement)

## 3. Profils
- [x] Toute nouvelle inscription crée un organisateur
- [x] Profil votant supprimé (comptes existants convertis, valeur par défaut changée)
- [x] Passage en un clic entre administrateur et organisateur, sans changer les droits

## 4. Administrateur
- [x] Vue d'ensemble : combien ai-je gagné, où est l'argent, que faire aujourd'hui
- [x] Votes par moyen de paiement, par campagne et par type, avec filtres et comparaison
- [x] Autres écrans repris un par un
- [x] Retrait des gains de VoteNow : codé, relu, testé sur une base locale, tables installées, désactivé pour tous
- [~] Suivi de l'activité, accord donné sur le principe, maquette à valider avant le code
  - Vue d'ensemble : transactions traitées, taux de réussite, campagnes en cours, nouveaux organisateurs, voyant de santé
  - En-tête : nouveaux utilisateurs, nouvelles campagnes, messages avec « Plainte », alertes ; tout dans la cloche sur téléphone
  - Page « Santé du système » avec journal des actions sensibles
  - Écran Transactions : nombre de transactions, réussies, échouées, en attente, filtre par type
- [~] Contrôle des campagnes, règles acceptées le 26 décembre, maquette à valider avant le code
  - [ ] Désactiver une campagne : retirée du site, votes arrêtés, lien « Campagne indisponible », réactivable
  - [ ] Supprimer une campagne : invisible partout, conservée en base, restaurable
  - [ ] Bloquer un compte : plus de création, de publication ni de retrait, campagnes désactivées
  - [ ] Motif obligatoire, organisateur prévenu, réponse par la messagerie, action notée au journal
  - [ ] Organisateur : supprime un brouillon, ou une campagne sans vote ni paiement en cours ; ensuite il demande l'arrêt
  - [ ] Retraits gelés sur une campagne désactivée, puis argent libéré ou votants remboursés ; aucune transaction effacée
  - Déjà là, à réutiliser : pause et clôture par l'administrateur (sans motif ni avis), archivage, suspension d'un compte avec motif et journal, retraits d'un compte suspendu refusés, messagerie
  - En contradiction avec les règles, à corriger :
    - un compte suspendu ne peut plus se connecter, donc pas répondre
    - suspendre un compte laisse ses campagnes en ligne
    - l'organisateur peut archiver une campagne qui a des votes
    - « Supprimer le compte » efface réellement le compte
    - seul un paiement non transformé en vote peut être remboursé ; le remboursement des votes comptés est à créer
    - les anciens revenus ne sont pas séparés par campagne, donc le gel exact ne couvre que les plus récents
- [~] Changer la commission directement sur une campagne, maquette à valider avant le code
  - [x] Déjà là : « Modifier le taux » sur la fiche d'une campagne, avec motif et historique, pour les prochains paiements seulement
  - [ ] Changer le taux même quand un contrat est accepté (refusé aujourd'hui) : avenant créé automatiquement
  - [ ] Appliquer aussi aux votes déjà reçus : écritures d'ajustement entre VoteNow et l'organisateur, montant affiché avant de confirmer
  - [ ] Recommandé, à confirmer : une hausse attend l'accord de l'organisateur ; une baisse s'applique tout de suite
  - [ ] Solde insuffisant : le reste est pris sur les prochains votes (mécanisme de dette à créer, commun avec les remboursements)
  - [ ] Statistiques et chiffre d'affaires : tenir compte des ajustements (ils lisent aujourd'hui la commission de chaque paiement)
  - Part du partenaire : pourcentage du montant voté, plafonné à la commission, déjà acquise ; une baisse sur les votes reçus est payée par VoteNow seul
  - Un paiement en cours garde son ancien taux ; il faudra l'ajuster après confirmation
- [ ] Activer le retrait des gains pour le responsable (commande lancée par lui)
- [ ] Faire un premier vrai retrait d'un petit montant (jamais essayé avec un vrai prestataire)
- [ ] Rapprocher les 5 paiements au résultat inconnu (210 315 FCFA) : ils bloquent le retrait des gains
- [ ] Push des deux dépôts et déploiement, serveur d'abord

## 5. Fin du MVP
- [ ] Dernier sujet à discuter, annoncé par le responsable
- [ ] Migration du serveur hors de Render
- [ ] 27 points de l'audit, en attente, à reprendre selon les priorités

## 6. Décisions prises à la place du responsable (26 décembre)
Tout peut être changé.

Écrans
- Menu administrateur regroupé par thème : plus court à parcourir.
- « Type de campagne » = mode de candidature : aucun vrai type n'existe dans la base.
- Chiffre d'affaires = commissions et frais facturés ; la part qui reste à VoteNow est affichée dans le même bloc.
- Dates des filtres financiers en heure du Cameroun.
- Badges en double retirés de l'accueil ; recherche dans Mes campagnes seulement au-delà de 6 campagnes.
- Bloc dominant bleu nuit et or (sauf le solde de l'organisateur, resté crème), fond de page légèrement teinté pour détacher les cartes.
- « Statistiques » devient « Statistiques détaillées » côté administrateur, pour ne pas la confondre avec la vue d'ensemble.

Sécurité
- Un administrateur ne peut plus modifier l'e-mail, le mot de passe ou le rôle d'un autre administrateur, ni le supprimer : sinon il pourrait prendre la main sur les retraits.
- Le solde d'un compte ne se modifie plus directement.
- Changer l'e-mail ou le mot de passe ferme les autres sessions.

Retrait des gains
- Pas de second administrateur pour valider : mot de passe, code par e-mail et numéro enregistré depuis 24 h suffisent.
- Un seul retrait à la fois.
- Montant retirable = argent chez le prestataire, moins ce qui est dû aux autres, les frais des prochains versements et les paiements à vérifier, sans dépasser la part de VoteNow.
- Solde ou frais inconnus : retrait refusé.
- Écritures invisibles des administrateurs non autorisés ; alerte aussi envoyée à l'adresse ADMIN_EMAIL du serveur.

## 7. Repéré, non corrigé
- Un retrait automatique de 5 000 FCFA est bloqué en cours d'envoi depuis le 3 décembre.
- Retrait des gains : pas de blocage de 24 h après un changement de mot de passe ; pas de procédure pour un envoi au résultat inconnu sans référence du prestataire.
- Table `withdrawals` : environ 80 contraintes d'unicité en double sur `transaction_ref`.
- 7 tests du serveur échouaient déjà (modèles de campagne, votes à 50 et 100 FCFA, versements parrainés) ; un test des retraits partenaires se bloque lui-même.
- Composants d'accueil inutilisés (Hero, StatsBar, Features, CtaSection, HowItWorks) et ancienne page `app/verify`.
- Alertes ESLint anciennes dans plusieurs composants, sans effet sur la compilation.
