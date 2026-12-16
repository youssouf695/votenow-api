# Mission 59.3.2 — Configurations administratives

- `/admin/configurations` ouvre désormais les catégories réelles : Partenaires, WhatsApp, Sécurité, commissions, prestataires, retraits et VoteNow Card. Le doublon « Paramètres » de la navigation principale a été retiré ; son accès reste dans le pied de sidebar.
- La configuration Partenaires présente les conditions issues de l’API, une modale de modification, la convention lisible, une nouvelle version de modèle et les historiques repliés. L’annuaire et les positions financières sont accessibles dans `/admin/configurations/partners/people` ; WhatsApp dispose de `/admin/configurations/user-outreach`.
- L’API administrative renvoie le texte des modèles aux administrateurs pour la consultation. Aucune convention signée, règle financière ou migration n’a été modifiée.
- Vérifications ciblées : analyse syntaxique des sept fichiers frontend modifiés ou ajoutés, `node --check` du service backend, `git diff --check`. Aucun push ni déploiement.
