# Portail de documentation

La documentation se lit pour faire, pas pour admirer. Chaque écran doit répondre à trois questions : où suis-je, que puis-je faire, où est la suite ?

## Quand l'appliquer

Portail docs d'une API ou d'une bibliothèque, centre d'aide, guide produit (types `api` et `library`). Les fondations sont déjà posées : ce module les consomme.

## 1. Navigation

- Arborescence stable, groupée par tâche plutôt que par objet technique quand c'est possible.
- La position courante est visible (section ouverte, page surlignée, fil d'Ariane si profondeur > 2).
- Navigation repliable en mobile, sans perdre le contexte de la page.
- Liens précédent/suivant en bas d'article, dans l'ordre logique.

## 2. Recherche

- Champ visible, raccourci clavier indiqué, résultats groupés par section avec extrait.
- Aucun résultat : suggérer des termes proches ou des sections populaires, jamais un écran vide.
- La recherche ne remplace pas la navigation : les deux coexistent.

## 3. Article

- Titre clair, une courte intro qui dit ce qu'on va apprendre, puis le contenu.
- Sommaire du contenu long, ancres stables et partageables.
- Blocs de code : langue indiquée, bouton copier avec confirmation, retour à la ligne contrôlé, contraste vérifié.
- Encadrés utiles (note, avertissement, prérequis) distincts par le libellé et l'icône, pas seulement la couleur.
- Date ou version quand le contenu peut vieillir.

## 4. Lisibilité

- Largeur de lecture bornée ; pas de lignes de 200 caractères.
- Hiérarchie typographique constante dans tout le portail.
- Listes et tableaux préférés aux paragraphes denses.
- Liens externes signalés.

## 5. États et accessibilité

- Cible de focus visible, navigation clavier complète, skiplink vers le contenu.
- Chargement du sommaire/recherche avec squelette ; erreur de chargement avec réessai.
- Contrastes vérifiés dans les deux thèmes, y compris le code coloré.

## 6. Responsive

- En mobile : article plein écran, navigation en tiroir, sommaire replié mais accessible.
- Les tableaux de référence défilent horizontalement sans casser la page.

## Auto-contrôle

- Position, recherche et suite toujours visibles ou accessibles.
- Code copiable, contrasté, avec langue indiquée.
- Aucun écran vide sans explication.
