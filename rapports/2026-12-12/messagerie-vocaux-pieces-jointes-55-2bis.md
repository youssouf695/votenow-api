# Mission 55.2bis — Vocaux et pièces jointes

- Ajout de l’enregistrement micro (120 s, 2 Mo), réécoute avant envoi, annulation, lecteur audio à chargement uniquement au clic et progression/durée.
- Ouverture d’une conversation avec vocal seul; messages utilisateur et administrateur peuvent contenir trois fichiers maximum. Images JPG/PNG/WebP et PDF jusqu’à 5 Mo; aucune vidéo. Aperçu « Message vocal ».
- Validation backend par signature de contenu, limite réelle de taille/durée, contrôle d’accès aux fichiers et stockage PostgreSQL BYTEA existant. Aucun changement aux notifications ni infrastructure.
- Migration additive préparée (`scripts/migrate-conversation-attachments.js`) pour porter la contrainte PostgreSQL de 1 à 5 Mo; non appliquée. Jusqu’à son application, les fichiers >1 Mo sont refusés explicitement.
- Vérifications ciblées : `node --check`, formats PDF/Opus, durée 120 s, tailles 2/5 Mo, MIME inconnu; ESLint des deux composants frontend et `git diff --check` réussis. Pas de test navigateur ni build.
