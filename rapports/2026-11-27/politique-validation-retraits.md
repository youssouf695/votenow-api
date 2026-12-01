# Politique de validation des retraits

- Migration appliquée sur PostgreSQL partagé. Le mode automatique est activé par défaut, sans seuil, et les e-mails sont désactivés. Les paramètres se modifient dans l’administration des retraits et s’appliquent aux nouvelles demandes.
- Le seuil est inclusif. Les fonds sont réservés à l’enregistrement, puis le traitement réutilise les contrôles de disponibilité, de financement et de net exact. Le rejet avant envoi libère la réserve. Les opérations historiques conservent leur parcours.
- Les demandes manuelles apparaissent dans la file de validation. Les notifications Brevo sont mises en file et dédupliquées par demande et administrateur. Les organisateurs voient le mode, la décision et le motif éventuel dans leur historique.
- Les interfaces FR/EN reprennent les écrans existants avec `frontend-design`. Aucun paiement réel, e-mail réel, push ou déploiement.
- Contrôles ciblés sur PostgreSQL, intégralement annulés. Mode automatique, mode manuel, seuil inclusif, approbation, libération de réserve après rejet, historique, déduplication et rejeu validés avec un prestataire simulé. Syntaxe des écrans vérifiée.
