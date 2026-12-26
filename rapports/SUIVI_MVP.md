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
- [x] Suivi de l'activité (maquette validée le 26 décembre)
  - Vue d'ensemble : transactions traitées, taux de réussite, campagnes en cours, nouveaux organisateurs, voyant de santé
  - En-tête : nouveaux utilisateurs, nouvelles campagnes, messages avec « Plainte », alertes ; tout dans la cloche sur téléphone
  - Page « Santé du système » avec journal des actions sensibles
  - Écran Transactions : nombre, réussies, échouées, en attente, filtre par type
- [x] Contrôle des campagnes
  - Désactiver, réactiver, supprimer, restaurer ; bloquer et débloquer un compte ; motif, avis à l'organisateur, réponse par la messagerie, journal
  - Organisateur : supprime sans activité, sinon demande l'arrêt
  - « Supprimer le compte » n'efface plus aucune donnée
  - Retraits gelés, puis argent libéré ou votants remboursés, avec suivi de chaque envoi
- [x] Commission modifiable en un clic sur une campagne
  - Prochains votes seulement, ou aussi les votes déjà reçus, montant exact avant de confirmer
  - Baisse appliquée tout de suite ; hausse acceptée ou refusée par l'organisateur
  - Avenant enregistré, écritures d'ajustement, reste repris sur les prochains votes, alerte si VoteNow perd de l'argent
- [ ] Essayer un vrai remboursement et une vraie correction de commission sur une petite campagne (testés sur une base locale seulement)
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

Contrôle des campagnes
- « Pause » remplacée par « Désactiver » ; « Clôturer » gardé.
- L'organisateur archive seulement une campagne terminée ou sans activité. Dès le premier vote payé, changer la date de fin demande 48 h de préavis et le début ne se reporte plus.
- Une campagne désactivée reste modifiable par l'organisateur, pour qu'il corrige.
- Compte bloqué = messagerie ouverte ; suspension de sécurité = accès entièrement fermé.
- Compte supprimé : ses campagnes sont retirées et se restaurent une par une ; message par e-mail.
- Anciens gains du solde commun : gelés à hauteur de la part de la campagne.

Remboursement des votants
- Le votant reçoit tout ce qu'il a payé, frais compris, sur le numéro ou la Card qui a payé.
- Seuls les paiements réellement encaissés sont rendus ; ceux sans preuve sont comptés à part (25 paiements d'essai).
- Rien ne part tant qu'il manque de l'argent : les autres gains de l'organisateur comblent d'abord, ses retraits sont bloqués pendant ce temps.
- Les frais d'envoi sont avancés par VoteNow, puis repris à l'organisateur.
- Une commission corrigée mais pas encore reçue s'ajoute à ce que l'organisateur doit aux votants.
- Si le prestataire ne donne pas ses frais, le tarif prévu est repris à l'organisateur.
- Décision définitive : la campagne ne revient plus en ligne.
- Un envoi incertain n'est jamais renvoyé. Il se marque à la main, avec une référence unique, seulement si le prestataire ne peut pas donner le résultat.
- Pas de second administrateur pour marquer à la main : un administrateur seul serait bloqué. L'action et son auteur sont au journal.

Commission
- Avant le premier vote payé, le nouveau taux s'applique directement, même si un contrat est signé (règle acceptée) ; l'organisateur est prévenu.
- Une hausse du taux général ou d'un organisateur ne touche plus les campagnes qui ont déjà des votes payés.
- Seuls les votes réellement encaissés et inscrits au grand livre sont corrigés.
- Le montant est recalculé quand l'organisateur accepte ; s'il a changé, il le revoit avant de confirmer.
- Une nouvelle proposition remplace la précédente. Aucun changement pendant un remboursement.
- « Rétablir le taux hérité » retiré de l'écran : il suffit de saisir le taux.

Suivi
- Solde d'un prestataire jugé ancien après 72 h ; retrait jugé bloqué après 30 minutes.
- Opérations de test exclues des chiffres par défaut.
- « Plainte » = conversations sur un paiement, un vote, un retrait ou la Card.
- La cloche des contacts WhatsApp est remplacée par les nouvelles icônes.

## 7. Repéré, non corrigé
- Un retrait automatique de 5 000 FCFA est bloqué en cours d'envoi depuis le 3 décembre.
- Retrait des gains : pas de blocage de 24 h après un changement de mot de passe ; pas de procédure pour un envoi au résultat inconnu sans référence du prestataire.
- Table `withdrawals` : environ 80 contraintes d'unicité en double sur `transaction_ref`.
- 7 tests du serveur échouaient déjà (modèles de campagne, votes à 50 et 100 FCFA, versements parrainés) ; un test des retraits partenaires se bloque lui-même.
- Composants d'accueil inutilisés (Hero, StatsBar, Features, CtaSection, HowItWorks) et ancienne page `app/verify`.
- Alertes ESLint anciennes dans plusieurs composants, sans effet sur la compilation.
- Petits votes : l'envoi automatique commence à 1 000 FCFA chez CamPay et 500 FCFA chez KPay. En dessous, le remboursement se fait à la main.
- Un organisateur sans autre gain peut laisser un remboursement en attente sans limite de temps.
- Défaut trouvé et corrigé : une mise à jour précédente avait retiré la séparation par campagne dans l'écriture des retraits. Aucun retrait réel n'était concerné.
- 6 anciens paiements réels (600 FCFA) sont hors du grand livre : une correction de commission ne les touche pas.
- Soldes des prestataires jamais lus ou anciens : 1 102 FCFA connus pour 31 776 FCFA dus.
- Un changement de commission et un vote payé par Card au même instant peuvent se gêner : la base annule l'un des deux, sans perte d'argent, et il faut le refaire.
