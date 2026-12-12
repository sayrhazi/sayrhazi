# Playground

Un playground laisse essayer sans casser : l'exemple minimal, la sortie visible, l'erreur comprise. C'est une interface de démonstration, pas un IDE.

## Quand l'appliquer

Démonstration interactive d'une bibliothèque ou d'une API, exemples exécutables, éditeur de configuration (types `library` et `api`). Les fondations sont déjà posées : ce module les consomme.

## 1. Isolation

- L'exécution d'un exemple ne peut pas corrompre l'état global de la page ni du projet.
- Réinitialisation à un état connu en une action.
- Aucune donnée sensible dans un exemple : pas de clé réelle, pas de secret, pas d'identifiant de production.

## 2. Exemple

- Minimal et complet : il tourne tel quel, il illustre une idée.
- Plusieurs variantes lisibles (simple, avec options) plutôt qu'un exemple monstre.
- Le code affiché est copiable, la sortie est séparée et étiquetée.
- Entrées contrôlées : chaque champ a un label, une valeur par défaut valide et une validation utile.

## 3. Sortie et erreurs

- La sortie se voit sans scroll caché ; elle est reproductible.
- Une erreur est affichée en clair (ce qui a échoué, où, quoi corriger) sans fuite de secret ni de trace serveur.
- Les états chargement/ vide / erreur existent aussi ici.

## 4. Partage et reprise

- L'état d'un exemple peut être encodé dans l'URL si le partage est utile ; versionner le format.
- Retour arrière possible ; un rechargement ne perd pas le travail si l'état est partagé.

## 5. Responsive et accessibilité

- Éditeur et sortie empilés en mobile, côte à côte sur grand écran.
- Éditeur utilisable au clavier ; sortie annoncée pour les lecteurs d'écran.
- Contrastes du code et des messages vérifiés dans les deux thèmes.

## Auto-contrôle

- Chaque exemple tourne et se réinitialise.
- Aucun secret dans les exemples.
- Erreurs lisibles, sans fuite.
- Mobile lisible, clavier complet.
