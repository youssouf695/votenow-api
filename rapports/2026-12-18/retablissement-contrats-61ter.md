# Mission 61ter — Contrats non bloquants (suite de 63)
- Signature rendue facultative (`required=false` en base, réglable par l'administrateur) : création, validation et publication ne dépendent plus d'un modèle ni d'une signature.
- Avertissement orange non bloquant à l'étape de publication tant que le contrat n'est pas signé ; consultation, PDF et signature inchangés.
- Commission initiale déjà à 15 % ; personnalisation par organisateur et par campagne existante, conservée.
- Modèle standard installé mais non activé par défaut : 5 mentions juridiques manquantes, non inventées.
- Contrats signés, campagnes, votes, paiements et retraits non modifiés. Contrôles : `node --check`, ESLint. Non testé : publication réelle.
