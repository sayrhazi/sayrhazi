# Modelisation de donnees

Le code passe, les donnees restent. Un modele juste evite les bugs que le code devra compenser pendant des annees.

## 1. Modele

- Une table = une entite claire, un nom au pluriel, une cle primaire stable.
- Colonnes typées au plus juste (entier, texte borne, date, boolean, enum contraint), nullables seulement si l'absence a un sens.
- Dates seules en type DATE au format `AAAA-MM-JJ` (sans heure ni fuseau) ; la regle passe/futur d'une echeance est applicative, pas un `CHECK` dependant de la date courante.
- Horodatages de creation et de mise a jour quand ils servent (audit, tri).
- Pas de colonne « fourre-tout » JSON sans raison ecrite ; si JSON, documenter sa forme.

## 2. Relations et contraintes

- Cles etrangeres explicites avec la regle de suppression voulue (`restrict` par defaut, `cascade` seulement si justifie).
- Unicite en base (email, slug...), pas seulement dans le code.
- Contraintes `not null`, `check`, `default` coherents avec la validation applicative : la base est la derniere defense.
- Proprietaire d'une ressource lisible par jointure, jamais dupliquee sans raison.

## 3. Index

- Un index par requete reelle (liste filtree, jointure, recherche), pas par champ « au cas ou ».
- Index composites dans l'ordre des colonnes filtrees puis triees.
- Un index a un cout d'ecriture : justifie-le ou retire-le.

## 4. Migrations

- Versionnees, ordonnees, rejouables en local.
- Additives par defaut : ajouter une colonne nullable, remplir, contraindre ensuite.
- Jamais de suppression ou de renommage brutal sans etape de transition ni sauvegarde.
- Testees sur une base avec donnees existantes, pas seulement une base vide.
- Reversible quand c'est raisonnable ; sinon documente pourquoi.

## 5. Integrite

- Transaction pour toute ecriture multiple.
- Idempotence des scripts de seed : rejouer ne duplique pas.
- Donnees de test separees des donnees reelles.

## 6. Documentation

- Schema lisible (diagramme texte ou SQL commente) avec relations et contraintes.
- Toute decision de denormalisation ou de suppression en cascade est ecrite avec sa raison.

## Auto-controle

- Contraintes en base en plus de l'application.
- Migration testee avec donnees existantes.
- Index justifies par des requetes reelles.
- Aucune operation destructive non documentee.
