# Mission 47.4 — Saisie sécurisée du PIN

- Remplacé le champ par quatre cases masquées, avec un champ unique accessible, progression visuelle, effacement clavier et pavé numérique mobile.
- Composant partagé dans activation, révélation, gestion/récupération du PIN et votes connectés ou invités ; confirmation désactivée tant que les PIN requis sont incomplets.
- Modale de révélation clarifiée. Aucun changement API, financier ou base de données.
- Vérifications ciblées : ESLint des composants concernés et `git diff --check` réussis. Aucun test navigateur.
