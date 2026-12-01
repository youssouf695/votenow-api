# Mission 31.4 — Recette finale du MVP

**Recette locale disponible pour les parcours essentiels jusqu’aux devis financiers.** Routes Express chargées, syntaxe et imports des modules frontend concernés vérifiés. Les tables et colonnes métier contrôlées sont présentes sur PostgreSQL partagé. La lecture publique de campagnes via les modèles API fonctionne et le déclencheur de solde Card est actif. Aucun blocage de code ciblé n’a été trouvé dans ces contrôles. Ils ne remplacent pas la recette navigateur.

**Blocage confirmé.** Le journal de retrait est encore dans le schéma passif de 31.1D. Sur la base partagée, la demande de retrait actuelle dépend déjà du journal public pour réserver le solde. Consulter l’historique, gérer les bénéficiaires et vérifier le devis reste possible avec les accès requis. Reporter la création et la clôture d’une demande à l’activation coordonnée. Le grand livre administratif, les frais de recharge et les retraits sponsorisés restent différés. [Bascule comptable](migration-comptable-progressive.md)

## Checklist manuelle locale

Démarrer l’API locale et Next avec `API_ORIGIN=http://127.0.0.1:5000` côté frontend. Garder les trois flags financiers et le live local KPay désactivés. Utiliser des comptes et campagnes de recette. Les OTP nécessitent un expéditeur Brevo valide et une IP autorisée. Les devis opérateur nécessitent des identifiants KPay adaptés au mode de recette. Sur la base partagée, arrêter les parcours financiers au devis, avant confirmation.

- [ ] **Compte** — `/register`, `/login` et `/verify`. Inscrire un compte de test, vérifier le code, se connecter et vérifier l’accès selon le rôle.
- [ ] **Organisateur** — `/dashboard/events`. Créer un brouillon, le reprendre, configurer la campagne, ajouter ou modifier un candidat et publier la campagne de recette uniquement.
- [ ] **Public** — `/` puis `/events`. Vérifier le nouvel ordre, le carrousel sur mobile, la fiche de campagne, la fiche candidat et la copie du lien. Vérifier les thèmes et FR/EN sur ces écrans.
- [ ] **Votes et recharge** — Sur une campagne de recette, vérifier le devis Mobile Money et le devis Card connecté. Dans `/dashboard/wallet`, vérifier le solde et l’historique, les montants prédéfinis, le refus d’un montant hors multiple et le devis de recharge externe au tarif actuel.
- [ ] **Revenus** — `/dashboard/analytics` et `/dashboard/revenue`. Comparer les montants d’une même campagne et distinguer collecte, commission, revenu et disponible.
- [ ] **Retraits** — `/dashboard/withdrawals/accounts` et `/dashboard/withdrawals`. Ajouter et vérifier un bénéficiaire de recette, consulter l’historique et le devis. Après bascule seulement, vérifier la réservation et son annulation sur des données de recette, avant tout envoi prestataire.
- [ ] **Administration** — `/admin/users`, `/admin/events`, `/admin/transactions` et `/admin/payment-providers`. Vérifier l’accès admin, les listes, fiches et filtres. Consulter les statuts existants et les capacités. Éviter les actions de rapprochement sur des données réelles.

Aucun changement applicatif ni build complet. Aucun OTP envoyé, paiement, activation, push ou déploiement pendant cette mission.
