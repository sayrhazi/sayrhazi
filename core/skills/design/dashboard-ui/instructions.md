# Interface de dashboard

Un dashboard sert à décider vite dans un espace dense. La densité est maîtrisée, jamais subie : chaque élément gagne sa place par l'usage.

## Quand l'appliquer

Écrans d'application avec navigation, données, filtres et actions (type `application`). Les fondations sont déjà posées (`design-foundations`) : ce module les consomme.

## 1. Hiérarchie

- Trois niveaux au maximum par écran : zone (navigation, en-tête, contenu), bloc (carte, tableau, formulaire), élément (ligne, action, badge).
- Une action principale par zone ; les actions secondaires sont discrètes, les actions destructives éloignées et confirmées.
- L'œil suit : contexte -> état -> action. Pas de couleur d'accent sur tout.

## 2. Structure

- Coquille stable : navigation persistante, en-tête avec le contexte (projet, page, compte), contenu qui défile seul.
- La position courante est visible dans la navigation, à tout moment.
- Les zones sont alignées sur une grille commune ; un bloc ne change pas de largeur au fil des pages sans raison.
- Espace vide assumé : un écran dense n'enlève pas la respiration entre les blocs.

## 3. Tableaux

- Chaque colonne est justifiée par un usage ; l'identifiant principal reste visible en premier.
- Alignement par type : texte à gauche, nombres à droite, dates selon la convention locale.
- Tri indiqué, sélection lisible, actions de ligne regroupées et accessibles au clavier.
- Troncature explicite (ellipsis + infobulle ou détail), jamais un texte coupé au hasard.
- Pagination ou chargement progressif : dire combien et où.
- États obligatoires : chargement (squelette de la vraie forme), vide (message + action), erreur (cause + réessayer), partiel (signalé).

## 4. Indicateurs

- Un chiffre par carte, son unité, sa période et une variation si elle a un sens.
- Jamais de chiffre inventé : source réelle ou placeholder marqué (`{{...}}`).
- La couleur sémantique dit le sens (succès, alerte, erreur), pas la décoration.

## 5. Dates

- Stockage et échange : `AAAA-MM-JJ` uniquement.
- Affichage par défaut : `JJ-MM-AAAA` (forme longue ou courte selon l'espace) ; `MM-JJ-AAAA` seulement si un contexte américain explicite est déclaré dans le plan. Ne jamais mélanger les deux ordres dans une même interface.
- Année < 1000 à l'affichage : rembourrer sur 4 chiffres (`0039`, `0099`) pour éviter l'ambiguïté avec une année tronquée ; au-delà, 4 chiffres naturels.
- Une échéance se compare en composantes calendaires (jour, mois, année), jamais via `new Date(AAAA-MM-JJ)` relu en heure locale : minuit UTC décale le jour dans les fuseaux négatifs. Teste hier / aujourd'hui / demain, le 29 février bissextile et le 30 février invalide.
- Par défaut, une échéance passée est refusée ou signalée selon la règle du projet ; aujourd'hui et le futur sont acceptés.

## 6. Filtres et recherche

- Visibles quand ils changent la lecture, repliés au-delà de trois.
- Les filtres appliqués sont lisibles et réinitialisables en une action.
- La recherche se distingue du filtre ; son résultat vide explique pourquoi.

## 7. Formulaires

- Labels persistants, champs groupés par intention, validation au bon moment (à la sortie ou à la soumission, pas à chaque frappe).
- Erreurs en clair, près du champ, avec quoi faire.
- Annulation claire ; brouillon préservé si perte risquée.

## 8. Responsive

- Contenu prioritaire sur la décoration ; navigation repliée en menu accessible.
- Tableaux : scroll horizontal délimité, colonnes masquées explicitement, ou vue carte en dessous d'un seuil.
- Actions principales atteignables au pouce ; aucune cible < 44 px.

## 9. Accessibilité

- Focus visible, ordre logique, libellés explicites, contrastes vérifiés.
- Pas d'information portée par la seule couleur.
- Messages d'erreur annoncés (région live) sans climat dramatique.

## Auto-contrôle

- Chaque zone a une hiérarchie claire et une action principale.
- Tous les états de données sont couverts.
- Tableaux utilisables au clavier, responsive sans débordement.
- Dates en `AAAA-MM-JJ` échangées, `JJ-MM-AAAA` affichées, comparées en composantes calendaires.
- Aucun chiffre ou contenu inventé présenté comme vrai.
