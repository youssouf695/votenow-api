# Mission 48 — Payment Provider Manager

- La priorité de routage est maintenant distincte par service (`deposit` / `payout`) et commune aux réseaux, comptes et environnements de ce service. Une réorganisation atomique attribue les rangs 1…N ; l’interface permet de déplacer CamPay ou KPay séparément pour les encaissements et retraits.
- La sélection applique le rang global du service et la dégradation de fiabilité existante. Les soldes globaux restent la trésorerie affichée ; les volumes MTN/Orange sont informatifs. Aucun contrôle de trésorerie par réseau n’a été trouvé dans le routage.
- Le basculement reste limité à `PROVIDER_PRE_SEND` après restauration de l’état non envoyé. `started_at`, référence prestataire ou événement reçu interdisent le remplacement ; les résultats incertains ne basculent pas.
- Vérifications ciblées : test isolé du réordonnancement et du choix par rang de service réussi ; `node --check`, ESLint ciblé et `git diff --check` réussis. Aucune migration ni opération financière.
- L’ordre réel du catalogue partagé n’a pas pu être relu : la connexion locale a échoué en `EAI_AGAIN`. Le code/UI permet de confirmer ou régler CamPay 1 et KPay 2 par service, mais les valeurs actuellement actives restent à vérifier dans l’administration après rétablissement de la connexion.
