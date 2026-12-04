# Mission 51.1 — préparation de la recette globale

## Migrations

- Une sauvegarde logique privée chiffrée a été vérifiée avant changement : `/tmp/votenow-51_1-pre-migration-2026-12-04.enc` (SHA-256 `fbd7652cb8e321c4fcd23758482373611524158dcf007966b55b73854aac3b47`).
- `migrate-campaign-fund-isolation.js --apply` appliquée. Soldes historiques conservés dans le disponible global; aucun événement n'a reçu d'allocation historique inventée.
- Contrôle après migration : clé étrangère et déclencheurs d'allocation/retrait/transfert actifs; permissions `votenow_app` présentes. Soldes agrégés inchangés : organisateurs 21 850 FCFA, Card 50 FCFA.
- `migrate-commercial-supplement.js --apply` différée. Le dernier SHA Render consigné (19250ab) utilise encore l'ancien ordre d'écriture Card; la migration remplace le déclencheur de vote et exige désormais l'écriture du débit avant le passage du paiement à `success`. Le correctif correspondant est uniquement local (API 50.2, non déployée). Déployer le backend compatible avant d'appliquer cette migration; aucun changement tarifaire historique n'est effectué.

## Confidentialité du devis votant

Les devis API Mobile Money et Card exposent le montant nominal, les frais agrégés et le total; ils omettent supplément, taux, version tarifaire et ventilation technique. Le récapitulatif frontend montre « Frais applicables ». La ventilation comptable reste interne et la liste organisateur continue de retirer les propriétés commerciales sensibles.

Vérifications ciblées : projection publique 100 + 12 = 112 FCFA sans champs internes; tests de validation des devis frontend, syntaxe des fichiers API et `git diff --check` réussis.

## Checklist de recette locale

- Comptes : inscription, OTP, connexion, récupération du mot de passe.
- Campagnes : création/modification, candidats, contrat accepté, publication.
- Votes : Mobile Money, Card connecté et visiteur; contrôler récapitulatif et résultat.
- Card : recharge externe et transfert interne; historique et soldes.
- Fonds : disponibles globaux/par campagne, réserves puis libération ou règlement des retraits automatiques/manuels.
- Administration : prestataires, soldes, priorités et disponibilité; réclamations, décisions et remboursements admissibles.
- Tarification : commission héritée/personnalisée/campagne, supplément nul/configuré et option Card; vérifier l'absence de fuite des paramètres internes aux organisateurs/votants.

Blocage connu : recette du supplément commercial et activation de sa migration attendent le déploiement du backend local compatible. Aucun paiement réel, push ou déploiement n'a été effectué.
