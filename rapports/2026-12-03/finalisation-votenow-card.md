# Mission 47 — Finalisation VoteNow Card

- Parcours réutilisés : activation avec OTP/PIN, consultation masquée et révélation OTP, changement/récupération PIN, blocage/réactivation, recharge externe, vote connecté ou public par numéro/PIN, historique et administration avec événements de sécurité.
- Correction API : l'état de transfert expose maintenant les soldes organisateur et Card. Correction UI : confirmation montrant les deux soldes après transfert; filtre administratif par statut de Card.
- Vérifications : schéma Card, garde des anciennes dépenses, déclencheurs comptables vote/recharge/transfert, permissions applicatives et tarif actif `card_topup` à 500 points de base présents. Contrôle des primitives locales de numéro, chiffrement, PIN et Argon2id réussi. ESLint ciblé sans erreur (3 avertissements existants de dépendances React).
- Aucune migration nécessaire pour ces corrections; structures Card déjà installées. Le scénario isolé complet n'a pas abouti via le client PostgreSQL direct et a été interrompu; aucun paiement n'a été créé. Aucune clé n'a été régénérée.
- Aucun paiement réel, push ou déploiement effectué. Vérifier la configuration de production au déploiement; le contrôle des variables effectué ici concerne l'environnement local.
