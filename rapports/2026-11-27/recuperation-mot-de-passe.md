# Récupération du mot de passe

- Le lien existant ouvre désormais `/forgot-password`. Le parcours FR/EN reprend le logo, les styles de connexion et la saisie OTP existante avec `frontend-design`.
- Migration PostgreSQL appliquée. Brevo utilise le gabarit transactionnel VoteNow adapté à la récupération. La réponse publique est identique pour les adresses connues et inconnues, et l’envoi s’effectue après la réponse.
- Le code et la preuve sont stockés sous forme d’empreintes, expirent et sont à usage unique. La mise à jour du mot de passe révoque les anciennes sessions et les codes de connexion en cours.
- Configuration via `PASSWORD_RECOVERY_*`. Valeurs par défaut de 15 minutes pour le code, 10 minutes pour la preuve, 5 tentatives par code et 60 secondes entre deux envois. Variables disponibles dans `src/services/passwordRecovery.js`. `PASSWORD_RECOVERY_SECRET` peut isoler la clé, avec repli sur la clé JWT existante.
- Contrôles PostgreSQL validés sur transaction annulée pour l’expiration, le plafond de tentatives, le renvoi, les rejeux, la confirmation du mot de passe et la révocation JWT. Gabarits FR/EN et syntaxe frontend vérifiés. Aucun envoi d’e-mail réel, build exhaustif, push ou déploiement.
