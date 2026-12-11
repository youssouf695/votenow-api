# Finalisation des contrats organisateurs — 2026-12-11

- Ajout : génération transactionnelle du contrat applicable à la création d’une campagne, snapshot de la commission et de son origine, consultation du modèle standard, filtre par campagne, preuve de consentement en quatre points, PDF signé archivé et vérifié par empreinte.
- Publication protégée : signature requise pour les nouvelles campagnes; les campagnes déjà publiées sont préservées. Migration préparée : `node scripts/migrate-organizer-contract-signatures.js --apply` (non exécutée).
- Interface organisateur/admin : lecture intégrale, signature/téléchargement immédiat, versions et états FR/EN, accès au contrat depuis la campagne, configuration des modèles et variables juridiques.
- Vérifications : contrôles syntaxiques backend, chargement du générateur PDF, ESLint ciblé (0 erreur; avertissement `<img>` préexistant dans la page campagne). Aucune migration, signature réelle ou build exécuté.
- Blocages de recette documentaire : `VoteNow_Modele_Contrat.pdf` est absent des fichiers accessibles; aucun PDF fourni ne permet de reproduire fidèlement le modèle. Le navigateur local requis pour les captures n’est pas installé. Aucune clause, signature, paraphe ou cachet n’a été inventé/utilisé.
