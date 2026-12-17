# Mission 63 — WhatsApp et notifications (suite de 62)
**Anomalies corrigées**
- Cloche administrateur : seules la dernière inscription et la dernière campagne étaient accessibles, le compteur ne pouvait pas revenir à zéro. Liste des 8 plus récentes (non consultées d'abord), « Tout marquer comme consulté », lecture automatique à l'ouverture de la fiche, affichage mobile.
- « Accueillir » disparaissait de la fiche utilisateur dès la première campagne : les deux actions sont affichées. Une erreur de confirmation masquait tout le bloc : elle s'affiche désormais.
- Numéro WhatsApp officiel vide = actions bloquées. Il devient facultatif et sert de rappel du numéro d'envoi ; consentement et numéro valide du destinataire restent obligatoires.
- Un « $ » dans un nom ou un titre pouvait altérer le message prérempli. Libellés des modèles traduits FR/EN.
- Partenaires : état de lecture inaccessible ; nouvelles activités signalées et « Tout marquer comme lu ».
- Partenaires : un retrait réglé manuellement déclenchait deux e-mails ; un seul désormais, selon la préférence. Statuts de retrait traduits dans l'e-mail.

**Conforme, inchangé** : notification après vérification du code et à la première campagne seulement, unicité en base, lecture propre à chaque administrateur, consentement facultatif et révocable, modèles FR/EN déjà installés.

**Contrôles** : 1/1 test (parcours complet en transaction annulée, expéditeur simulé). Écrans à 390 et 1280, clair FR et sombre EN, API simulée, WhatsApp bloqué. ESLint sans erreur (1 avertissement antérieur).

**Non exécuté** : règlement manuel d'un retrait partenaire (correction relue, opération financière) ; publication d'une campagne de filleul (règle SQL relue) ; réception réelle d'un e-mail ou message.

**À savoir** : pas de rattrapage pour les comptes créés avant la mission 58. L'API locale utilise la base partagée et ses tâches d'e-mail sont actives. Aucune migration. Déployer l'API avant le site.
