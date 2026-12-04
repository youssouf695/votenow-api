# Mission 47.2 bis — Skills et VoteNow Card

## Skills

- Conservé : frontend-design Anthropic, ~/.agents/skills/frontend-design.
- Installés globalement via l’installateur officiel Codex : ui-ux-pro-max (MIT, nextlevelbuilder, commit 5b829a25718a9156c809403bc09d259ca87e89b7), animate et review-animations (MIT, emilkowalski, commit f2a50de0df80919bea4a498af1c7d2b38bce5ebf), react-best-practices (MIT, Vercel, v1.0.0, commit 5a37a6329fbad3666c3207392a6a7c0110e92efb), sous ~/.codex/skills/.
- Créé avec skill-creator officiel, validé : premium-ui-motion, ~/.codex/skills/premium-ui-motion/SKILL.md.
- Autres skills locaux conservés : find-skills sous ~/.agents/skills ; skill-installer, skill-creator, imagegen, openai-docs, review-agent et create-statusline sous ~/.codex/skills/.system. Les versions des skills locaux Anthropic et système ne sont pas déclarées dans leurs métadonnées.
- Skills de plugins disponibles dans le catalogue Codex, sans copie globale : vidIQ 9.0.4, Descript 1.1.0, Runway 1.6.0, Pages 0.1.26, Sites 1.1.7 et work-pets 0.1.6.
- Les nouveaux skills sont disponibles à la prochaine invocation Codex. Aucun redémarrage n’était nécessaire pour cette correction.

## VoteNow Card

- Numéro révélé sur la carte après validation API du PIN, du statut actif et des tentatives ; fermeture automatique après 60 s, masquage lors de la perte de focus ou visibilité. Copie par icône et toast flottant localisé. Raccourci de révélation conservé.
- PIN unifié à quatre chiffres dans les flux Card et vote. Les PIN historiques à six chiffres restent identifiés et vérifiables, mais nécessitent une réinitialisation OTP avant leur usage avec les flux à quatre chiffres.
- Mission 47.3 : l’œil est actif pour une carte active ; la révélation vérifie le PIN sans OTP, le raccourci réutilise le même dialogue, et le PIN historique à six chiffres est dirigé vers la récupération OTP. Le vote connecté détecte sa Card sans demander le numéro ; le parcours invité conserve numéro + PIN. Les deux passent par la validation serveur, sans frais Card, avec statut, PIN et limites vérifiés.
- Vérifications : contrôles Node et ESLint ciblés sans erreur (3 avertissements hooks existants). Le scénario isolé du vote n’a pas pu se terminer : DNS PostgreSQL partagé indisponible (EAI_AGAIN). Pas de test navigateur ; recette visuelle locale à effectuer par le responsable.
- Migration additive appliquée sous un rôle propriétaire vérifié. La colonne marque les PIN existants comme historiques (6) et utilise 6 par défaut pendant le déploiement compatible ; le nouveau backend écrit explicitement 4 chiffres. Aucune carte, solde, transaction ou clé n’est modifié par cette migration.

Migration `migrate-card-pin-length.js --apply` appliquée : DDL transactionnel confirmé. Compatibilité assurée avec les anciens écrivains via défaut 6 ; le nouveau backend écrit explicitement 4. Aucune donnée financière ni clé cryptographique n’est touchée.

Aucun push, paiement ni déploiement.
