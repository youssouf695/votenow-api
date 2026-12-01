# Mission 32.1 — CamPay et pilotage multi-prestataires

**Décision proposée.** Ajouter CamPay au gestionnaire existant, désactivé en production à l’installation. Certifier chaque combinaison compte, environnement, encaissement/retrait et MTN/Orange séparément. Une fois validée, donner à la capacité CamPay une priorité numérique inférieure à celle de KPay. Conserver la route d’origine pour les tentatives déjà envoyées.

## 1. Contrat CamPay documenté

Collection **Postman v2.0**, 11 entrées, téléchargée et examinée. Le JSON complet est disponible à sa source officielle. Les exemples de jetons ne sont pas reproduits dans le dépôt. [Documentation CamPay](https://documenter.getpostman.com/view/2391374/T1LV8PVA) · [Collection JSON](https://documenter.gw.postman.com/api/collections/2391374/T1LV8PVA) · [SDK officiel CamPay](https://github.com/CamPay/campay-python-sdk)

| Sujet | Documenté | À confirmer avant ouverture |
|---|---|---|
| Authentification | Démo `https://demo.campay.net`, production `https://www.campay.net`. Jeton permanent par application ou `POST /api/token/` avec identifiants d’application. Le jeton temporaire retourne `expires_in` en secondes. En-tête `Authorization: Token …`. Numéros de scénario documentés en démo pour MTN et Orange. | Portée et rotation des clés, restrictions IP éventuelles, séparation des clés de lecture et d’envoi, politique d’expiration et de révocation du compte marchand. |
| Encaissement | `POST /api/collect/` avec montant entier, XAF, téléphone international, description et référence externe. Demande d’autorisation sur téléphone. Retour avec référence CamPay, opérateur et code USSD. Un lien hébergé est aussi documenté sur `POST /api/get_payment_link/`. | Débit client total et contrat des surcharges par rail, cas où le code USSD nécessite une action d’interface. Le périmètre initial privilégie l’encaissement Mobile Money direct. |
| Retrait | `POST /api/withdraw/` vers un numéro international. Activation API nécessaire dans les réglages de l’application. L’échec pour solde insuffisant dépend du solde opérateur. Le retour initial peut être `PENDING`. | Capacités réellement ouvertes sur le compte pour MTN et Orange, montant débité de CamPay, frais et net bénéficiaire confirmés. Garder les retraits sponsorisés CamPay indisponibles tant que le net exact n’est pas prouvé. |
| Trésorerie et historique | `GET /api/balance/` fournit `total_balance`, `mtn_balance`, `orange_balance` et devise. `POST /api/history/` lit une période paginée, bornée à un an, jusqu’à 500 lignes par page. Les exemples incluent débit, crédit, charge et référence fournisseur. | Distinguer disponible, réservé et soldé dans les chiffres du compte. Confirmer exhaustivité, pagination stable, fuseau, retard des écritures et possibilité de retrouver une tentative par référence externe seule. |
| Statuts | `GET /api/transaction/{reference}/` utilise la référence CamPay. États `PENDING`, `SUCCESSFUL`, `FAILED`. Montant, devise, opérateur et références figurent dans les exemples. | Irréversibilité de chaque échec, délai maximal de finalisation, cas de retour tardif, sémantique de `app_amount` et rapprochement des coûts par direction. L’absence d’une transaction issue d’un lien inutilisé ne prouve pas l’échec d’une initiation directe. |
| Callback | GET ou POST configurable. JWT **HS256** dans `signature`, signé avec la clé webhook d’application. Notification finale envoyée une fois selon la collection. Renvoi manuel depuis le compte. Le callback présente opération, état, références, opérateur et montants. | Claims exacts signés, relation entre JWT et champs externes, présence d’expiration, fenêtres de rejeu et gestion des clés en rotation. Préférer POST, valider JWT et identité du compte, journaliser les métadonnées minimales et confirmer par consultation authentifiée avant écriture si la couverture des champs reste inconnue. |
| Tarifs et limites | Montants de requête entiers. Le site affiche à titre indicatif 2 % en encaissement et 1,5 % en retrait. | Obtenir la grille contractuelle par rail/direction, bornes, frais fixes/minimum/maximum, assiette, règle d’arrondi, frais opérateur et net garanti. Ne rien amorcer à partir des taux commerciaux affichés. Aucun endpoint de santé réseau ou de grille applicable au compte n’a été identifié dans la collection. |
| Références et erreurs | La collection annonce l’idempotence de `external_reference` pour collect et withdraw. Elle mentionne aussi un rejet des UUID dupliqués. Codes documentés pour numéro invalide, réseau non pris en charge, montant invalide et fonds insuffisants. | Confirmer UUID accepté, périmètre et durée de déduplication, résultat d’un rejeu concurrent ou avec paramètres divergents, et codes garantissant l’absence de tout envoi. Un timeout, une réponse ambiguë ou un rejet de doublon garde la tentative en rapprochement. |

Source des taux indicatifs et de la couverture MTN/Orange. [Site CamPay](https://www.campay.net/fr/)

## 2. Existant et écarts

- **À réutiliser.** Catalogue multi-comptes et capacités, priorité statique, limites, tarifs immuables, simulateur, journal des modifications admin, snapshots de sélection, contrôle d’éligibilité au dispatch. L’écran admin expose déjà ces contrôles. Le modèle financier sépare solde Card, droits des organisateurs, commission, prix VoteNow, coûts constatés et enveloppes de retrait. [Gestionnaire](../../src/services/paymentProviders/manager.js) · [Routes admin](../../src/routes/paymentProviderAdminRoutes.js) · [Grand livre](../../scripts/financial-book.sql)
- **Couplages à réduire.** Un seul adaptateur enregistré. L’adaptateur KPay utilise le compte `default` et une configuration globale. Le fallback des contrôleurs, le format de notification, l’environnement global, la recherche de statut admin et le modèle `kpay_operations` présument KPay à divers endroits. `provider_id` est globalement unique et une seule opération existe par objet métier. Les hooks comptables lisent encore certains champs du payload KPay. [Adaptateur KPay](../../src/services/paymentProviders/kpay.js) · [Orchestrateur actuel](../../src/services/kpayOperations.js) · [Modèle](../../src/models/KpayOperation.js)
- **Pilotage à compléter.** Le catalogue et le simulateur existent. Ajouter une vue opérationnelle des soldes datés, risques par capacité, tentatives incertaines, état des callbacks et décisions automatiques. Aucun mécanisme actuel ne permet de certifier un second compte CamPay ou de suivre plusieurs tentatives sortantes d’une même demande.

## 3. Acteurs et cas d’utilisation

```mermaid
flowchart LR
 V[Votant ou titulaire Card] --> E([Encaisser un vote ou une recharge])
 O[Organisateur] --> P([Demander un retrait])
 A[Administrateur financier] --> S([Suivre les soldes et configurer les capacités])
 A --> D([Examiner et rapprocher une tentative])
 R[Exploitant] --> H([Suivre la santé et les suspensions])
 K[CamPay ou KPay] --> N([Publier un résultat])
 N --> D
```

```mermaid
classDiagram
 Provider "1" -- "*" ProviderAccount
 ProviderAccount "1" -- "*" Capability
 Capability "1" -- "*" TariffVersion
 ProviderAccount "1" -- "*" BalanceObservation
 Capability "1" -- "1" RoutingState
 Capability "1" -- "*" RoutingDecision
 FinancialOperation "1" -- "*" ProviderAttempt
 ProviderAttempt "*" --> "1" Capability
 ProviderAttempt "*" --> "1" TariffVersion
 ProviderAttempt "1" -- "*" ProviderReceipt
 FinancialOperation "1" -- "*" FinancialEntry
 ProviderAdapter <|.. KPayAdapter
 ProviderAdapter <|.. CamPayAdapter
```

**Sélection.** Filtrer par environnement, direction, rail, montant, disponibilité du compte, capacité activée, tarif valide, santé et, pour les retraits, disponibilité de la trésorerie réelle, couverture des frais et contrat de net. Conserver une priorité admin explicite entre les routes éligibles. Le score de fiabilité module l’éligibilité et départage les égalités. Le calcul utilise fenêtre glissante, taille d’échantillon, erreurs imputables, latence et incertitudes. Les annulations client sont distinctes des pannes techniques. Afficher score inconnu si les données manquent.

**Dégradation.** Gérer un état observé par capacité, distinct de l’autorisation administrative. Ouvrir le circuit en cas de défaillances qualifiées selon une politique versionnée, puis passer par des observations non financières et une réouverture graduelle après délai et seuils. Limiter le trafic de reprise aux demandes réelles déjà autorisées sur ce rail. Une fermeture admin prime toujours sur la reprise automatique. Journaliser priorité retenue, exclusions, snapshot de politique, motif et acteur/service.

**Trésorerie.** Présenter séparément le solde PSP constaté et son horodatage, l’exposition en cours, les positions et réserves internes, les frais VoteNow et les coûts prestataires réels. Un solde PSP périmé est affiché comme tel. Il ne finance aucune enveloppe automatiquement. Les contrôles budgétaires de retrait tiennent compte des réservations concurrentes. Comptabiliser le coût d’après le relevé ou des champs contractuellement établis, avec preuve. La différence entre un tarif estimé et un coût constaté reste rapprochable.

## 4. Séquences

```mermaid
sequenceDiagram
 actor U as Utilisateur
 participant V as VoteNow
 participant P as Prestataire sélectionné
 U->>V: Confirmer le devis et la clé de demande
 V->>V: Verrouiller la demande et persister route, montant et tentative
 V->>P: Initier avec la référence externe stable
 P-->>V: Référence fournisseur ou résultat incertain
 V-->>U: État en attente et action opérateur si nécessaire
 Note over V: Aucun crédit ou règlement à l’initiation
```

```mermaid
sequenceDiagram
 participant G as Gestionnaire
 participant A as Prestataire A
 participant B as Prestataire B
 G->>G: Verrouiller la demande
 alt Capacité A indisponible avant envoi
  G->>G: Auditer A, contrôler l’éligibilité de B et le devis
  G->>B: Envoyer la tentative autorisée
 else Timeout ou accusé incertain après envoi
  G->>A: Rechercher la tentative d’origine
  Note over G: Conserver la réservation et interdire un envoi vers B
 end
```

Un refus prouvé sans exécution ou un échec définitif certifié peut autoriser une nouvelle tentative sous verrou. Exiger le renouvellement du consentement si les conditions acceptées changent. Le budget n’est réservé qu’une fois au niveau de la demande. Le rejeu du même appel chez CamPay exige une clause d’idempotence confirmée et les mêmes paramètres. Un cas incertain sans référence fournisseur s’instruit par inventaire, historique ou support. L’absence dans un résultat paginé ne suffit pas à autoriser un nouvel envoi.

```mermaid
sequenceDiagram
 participant P as Prestataire
 participant V as Réception et rapprochement
 participant DB as PostgreSQL et grand livre
 P-->>V: Callback signé, ou résultat de consultation
 V->>DB: Conserver reçu minimal et clé de déduplication
 V->>P: Relire le statut sur le compte de la tentative si nécessaire
 V->>DB: Verrouiller, vérifier montant, devise, compte, références et transition
 alt Final confirmé et cohérent
  V->>DB: Écrire résultat métier, journal financier et solde en une transaction
 else Attente ou divergence
  V->>DB: Conserver les droits et journaliser l’écart
 end
```

Pour CamPay, planifier aussi la réconciliation des attentes par consultation à débit borné, y compris en l’absence de callback. Dédupliquer les reçus, appliquer une transition monotone et orienter les contradictions vers une revue avec preuve. Un terminal local ne justifie aucun second règlement automatique.

## 5. Données et API administratives proposées

- **Étendre sans réinstaller.** Ajouter à `provider_accounts` une référence de coffre et les identifiants non secrets d’application. Ajouter le contrat de montant et ses preuves versionnées par capacité. Ajouter observations de solde, état de routage avec transitions auditées, et reçus/essais rapprochables. Indexer par compte, rail, direction, date et état. Amorcer CamPay désactivé, sans ligne de financement.
- **Préserver l’opération canonique.** Garder `kpay_operations` comme table de compatibilité ; le service générique manipule une opération par demande. Ajouter `provider_attempts` avec unicité de référence pour compte/environnement, idempotence de demande et contrainte d’au plus une tentative sortante active ou incertaine. Lier l’essai final à l’opération canonique. Migrer progressivement les références et conserver les historiques et FK existantes. Les triggers lisent une projection normalisée et les écritures conservent leurs clés métier uniques. Ajouter des colonnes de preuve et des index de référence au besoin sans réécrire le grand livre.
- **Réutiliser la racine admin** `/api/admin/finance/payment-providers`. Garder la lecture catalogue, `PATCH` d’activation/priorité, publication de tarif et simulation. Compléter la simulation avec routes exclues et raisons, sans initier. Ajouter `GET /overview?environment=` avec santé, soldes datés et écarts, `POST /accounts/:id/balance-refresh` avec quota, `GET /decisions?capability_id=&from=&to=&cursor=`, et `GET /operations?account_id=&status=&cursor=` avec détail des essais. Réutiliser l’action admin de rapprochement authentifié de la transaction. Exiger motif pour mutation, autorisation admin, garde de version contre édition concurrente et audit sans secrets. Exposer permissions et actions indisponibles avec leur raison.
- **Interface.** Vue initiale concise par compte, dates et qualité des soldes visibles. Matrice MTN/Orange × encaissement/retrait avec priorité, statut admin et état observé. Accès aux tarifs, opérations incertaines et décisions par détail. Conserver le simulateur, utilisé pour expliquer un choix de route. Aucune saisie d’un solde fictif.

## 6. Préparation de l’intégration

Obtenir pour chaque environnement l’identifiant d’application, la référence de coffre pour jeton ou identifiants, la clé webhook, les URLs autorisées, les autorisations de lecture et de retrait, les opérateurs réels, les limites et tarifs contractuels, la preuve du net, le format des références et les règles de rejeu, d’erreur et de résolution sans UUID fournisseur. Fixer les limites de requêtes et délais avec CamPay. Ordre proposé : **lecture et rapprochement en démo → encaissements supervisés par rail → priorité supérieure après validation → retraits et net exact certifiés séparément**.

Étude documentaire uniquement. Aucun appel financier, développement applicatif, migration, push ni déploiement.
