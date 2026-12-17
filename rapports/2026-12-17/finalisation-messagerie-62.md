# Mission 62 — Messagerie et réclamations (suite de 61bis)
**Anomalies corrigées**
- Liste des conversations en erreur 503 pour tous (requête de comptage invalide), sauf filtre « Non lues ».
- Votant redirigé vers sa Card en ouvrant la messagerie ou un lien d'e-mail.
- Vocaux iPhone (MP4 fragmenté) refusés ; durée WebM mal lue, limite de 120 s non appliquée ; durée affichée 0:00.
- Confidentialité : un brouillon, un fichier ou un vocal pouvait partir dans une autre conversation, et une réponse tardive s'y afficher. Chaque conversation garde désormais son propre brouillon.
- Notification sans effet quand la messagerie était déjà ouverte ; aperçu coupé sur mobile ; fil ouvert sur le plus ancien message ; sur mobile, messages marqués lus alors que la liste était affichée.
- Priorité interne visible de l'utilisateur : réservée à l'audit. « À répondre » n'inclut plus les demandes résolues ou clôturées.
- « Signaler un problème » ne présélectionnait pas l'opération ; changer de campagne gardait une opération incohérente.
- Images affichées sur place, PDF ouverts dans un onglet ; textes système et auteurs traduits ; envois lents : délai porté à 2 min.

**Contrôles** : 2/2 tests (parcours complet en transaction annulée, aucun e-mail) : échanges, compteurs, image/PDF/vocal, réouverture, association, cloisonnement, ancienne réclamation. Écrans à 390 et 1280, clair FR et sombre EN, API simulée ; enregistrement et lecture réels dans Chromium. ESLint sans erreur.

**Règle conservée** : une demande résolue se rouvre à la réponse de l'utilisateur ; une demande clôturée reste fermée (l'administrateur peut la rouvrir, l'utilisateur écrire un nouveau message).

**À voir en recette** : vocal sur un vrai iPhone ; affichage d'un PDF (onglet ouvert, contenu non contrôlable en automatique) ; réception des e-mails. Aucune migration. Déployer l'API avant le site.
