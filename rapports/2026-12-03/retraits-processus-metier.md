# Mission 46 — Processus des retraits

- Ajout de la confirmation OTP liée au montant, au bénéficiaire, au devis et à la demande; réservation seulement après validation. Les demandes automatiques ou soumises à approbation conservent les paramètres existants.
- Les insuffisances de trésorerie ou de couverture laissent la demande réservée en attente, avec motif exploitable et notification administrative dédupliquée; aucun transfert ne part avant les contrôles d'envoi.
- Ajout de l'initiation administrative avec permission dédiée, OTP de l'administrateur et notification organisateur. Le règlement hors API exige justificatifs et validation indépendante; tout transfert externe engagé/incertain bloque cette voie.
- Migration requise, non exécutée : `node scripts/migrate-withdrawal-lifecycle.js --apply` avec le rôle propriétaire avant déploiement. Elle installe OTP, permissions, audit, règlements manuels, motifs de blocage et libération comptable des allocations.
- Vérifications ciblées : `node --check`, `git diff --check` et ESLint ciblé réussis. Aucun paiement, retrait, migration partagée, push ou déploiement effectué.
