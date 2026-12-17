# Mission 60.3 — Paiement en attente (suite de 60.2) — lot CRITIQUE
- Écran : après 5 min (comptées depuis la demande), « Vérifier le statut », « Reprendre le paiement », « Revenir aux candidats ». Le délai ne modifie jamais le paiement ; le suivi continue (3 s, puis 15 s après 2 min) et affiche une confirmation tardive.
- Reprise : vérifie la transaction précédente ; retour au formulaire seulement si le serveur confirme l'échec, sinon aucune nouvelle demande.
- Garde serveur (`pendingVotePayment.js`) : une seule demande en cours par numéro et candidat, sous verrou PostgreSQL, quel que soit l'onglet ou l'appareil. Limitée à 35 min (KPay expire à 30 min ; CamPay peut rester en attente sans fin). Voter pour un autre candidat reste possible.
- KPay : balayage toutes les 30 s des dépôts de 2 min à 7 jours (`kpayReconciliation.js`), via le rapprochement existant. Confirmations tardives et comptabilité inchangées.
- Relecture indépendante : un double envoi possible lors de la bascule CamPay → KPay, corrigé et testé ; deux défauts d'écran corrigés.
- Contrôles : 21/21 tests API ciblés, 4/4 site, écran à 390 et 1280 px avec API simulée. Aucun paiement réel. Trois simulations de tests périmées réparées.
- Limites : après 35 min sans réponse, un double débit reste théoriquement possible ; un paiement sans état final bloque encore ce candidat dans l'onglet d'origine ; moins de 5 s après un refus avant envoi, message « déjà en cours » possible.
- Constaté, non corrigé : 5 tests de retraits déjà en échec avant ce lot ; 78 index uniques en double sur `payments.provider_ref`. Retour arrière : annuler les commits, aucune migration. Suite : recette manuelle.
- Revue de sécurité après commit : la présence d'un paiement en cours n'est plus révélée sans devis valide (corrigé). Reste ouvert : un tiers connaissant un numéro peut lancer une demande à sa place et bloquer ce numéro pour ce candidat pendant 35 min au plus.
