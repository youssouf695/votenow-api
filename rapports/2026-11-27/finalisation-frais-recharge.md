# Mission 31.2 — Frais de recharge externe

**Prêt côté code.** Le devis payant, l’envoi et le crédit exigent les tables du grand livre et les deux déclencheurs comptables actifs. Le contrôle en lecture seule confirme que seul le schéma passif est installé. Un devis payant reste donc impossible.

**Seul blocage restant.** Activer et valider le grand livre dans `public` selon la [procédure 31.1D](migration-comptable-progressive.md). Vérifier le tarif effectif `card_topup` (500 points de base à l’ouverture) et la capacité du prestataire pour le total demandé. Ensuite, dans l’environnement de production, positionner `WALLET_TOPUP_FEES_ENABLED=true`. Les retraits sponsorisés et l’identité Card restent désactivés.

Aucun changement de code, aucune activation ni opération financière.
