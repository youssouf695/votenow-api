# Mission 31.3 — Retraits sans frais organisateur

**Compatible avec 31.1D, activation différée.** Le grand livre et l’enveloppe restent absents de `public`. Même avec le flag à true, le mécanisme refuserait le devis sponsorisé sans socle actif, capacité certifiée ou financement suffisant. Le rapprochement exige le net convenu avant de clôturer la réserve.

| Réseau | Constat en lecture seule | Prérequis manquant |
|---|---|---|
| MTN Mobile Money (`mtn_momo`) | Retrait KPay annoncé opérationnel. Capacité production active, tarif via adaptateur. | Confirmation KPay du brut à transmettre, du tarif et de l’arrondi garantissant le net demandé sur ce rail. |
| Orange Money (`orange_money`) | Retrait KPay annoncé opérationnel. Capacité production active, tarif via adaptateur. | Même confirmation, explicitement pour Orange. |

La configuration locale indique `exact`, avec une liste de rails certifiés vide. La disponibilité annoncée et la configuration locale ne constituent pas une preuve du net exact.

**Configuration finale.** Après activation et contrôle des écritures et du rapprochement dans `public`, enregistrer le financement réel et justifié sur le compte KPay production `default`. Renseigner `KPAY_PAYOUT_PRICING_CONFIRMED=true`, `KPAY_PAYOUT_ROUNDING` selon la preuve prestataire et `KPAY_PAYOUT_EXACT_NET_RAILS` avec les seuls rails certifiés. Le réglage d’arrondi est commun aux rails KPay. Si les règles divergent, limiter l’activation au rail compatible. Positionner ensuite `WITHDRAWAL_VOTENOW_PAYS_ENABLED=true`.

Aucun changement de code, financement, activation, migration, paiement ni déploiement.
