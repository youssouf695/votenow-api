# Correctif disponibilité Mobile Money — 2026-12-05

- Cause : le devis public mobile omettait `total_debit_fcfa`; le frontend exige explicitement `null` pour reconnaître un devis Mobile Money live, donc masquait le bouton malgré `mode=live` et un total correct.
- Correction : l’API renvoie maintenant explicitement `total_debit_fcfa: null` pour Mobile Money. Aucun changement de tarif, de routage, de sécurité ou du flux Card.
- Vérification : disponibilité API 200, mode live, réseaux MTN et Orange disponibles ; devis 500 + 25 = 525 ; validation du bouton mobile et des devis Card connecté/visiteur réussie. Aucun paiement lancé.
- Configuration vérifiée sans afficher de secret : les quatre flags métier requis sont `true`; `NODE_ENV=development`, mode KPay production et autorisation locale des votes live active.
