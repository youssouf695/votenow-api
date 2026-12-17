# Mission 60.3bis — Sécurisation finale (suite de 60.3) — lot CRITIQUE
- Consultation par numéro (`GET /api/votes/check/:eventId/:phone`) : authentification, puis propriétaire de la campagne ou administrateur. Retirée des routes publiques du site, qui ne l'utilisait pas.
- Suivi d'un paiement par son initiateur (`/api/payments/status/:paymentId`) : inchangé.
- Garde des paiements : la limite de 35 min est supprimée. Une demande envoyée bloque le même numéro et le même candidat jusqu'à son résultat final confirmé ; chaque demande en cours est vérifiée chez le fournisseur avant tout nouvel envoi.
- Seules les demandes jamais envoyées (`CREATED`) cessent de bloquer après un délai ; leur reprise repasse par la garde.
- Message de refus : propose de valider sur le téléphone ou de payer avec un autre numéro (FR/EN). Quitter l'écran d'attente : inchangé, toujours possible.
- Contrôles : 11/11 tests ciblés ; sur l'API locale, route par numéro 401 sans connexion, disponibilité des paiements 200. Aucun paiement réel, aucune relecture indépendante.
- Limite : sans résultat final du fournisseur, le blocage est sans durée maximale. Le 17/12, 5 demandes CamPay sont concernées : 3 en attente, 2 incertaines sans référence fournisseur, donc impossibles à vérifier automatiquement. Les débloquer demanderait une procédure d'administration (non faite).
- Conséquence : un tiers qui lance une demande avec le numéro d'autrui peut le bloquer pour ce candidat tant que le fournisseur ne la clôt pas.
- Retour arrière : annuler les commits, aucune migration. Suite : recette manuelle.
