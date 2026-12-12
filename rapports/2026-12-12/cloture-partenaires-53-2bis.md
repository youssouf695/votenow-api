# Clôture 53.2bis — VoteNow Partners

- Les votes Mobile Money et VoteNow Card sont traités par le déclencheur des paiements réussis. Il utilise `commission_amount`; l’index unique sur `payment_id` et la vérification de replay empêchent un doublon.
- Le taux, la portée, le nombre de campagnes et la version sont figés dans la convention signée. La durée se calcule depuis `signed_at`; la sélection des premières campagnes est ordonnée par création. Aucun historique n’est recalculé.
- Le remboursement pris en charge exige un paiement non crédité, encore `pending` ou `failed` : aucune commission partenaire n’a alors été acquise. Les votes crédités restent hors du périmètre remboursable.
- Le payable partenaire est débité de la commission commerciale comptabilisée; retraits réservés, trésorerie réelle et couverture des frais restent vérifiés par le circuit existant. Aucun financement fictif.
- La compatibilité transitoire est prévue : avant migration, adhésion financière et routes partenaires restent bloquées explicitement; les routes et écritures organisateur conservent le schéma courant. Après migration, les colonnes et déclencheurs partenaires s’activent. Aucun écart bloquant constaté.

Migration 53.2 non appliquée, conformément à la séquence de déploiement. Aucun paiement, remboursement, push ni déploiement effectué.
