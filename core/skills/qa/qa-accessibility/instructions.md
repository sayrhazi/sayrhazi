# QA accessibilite

L'accessibilite se constate sur le rendu reel et au clavier, pas dans les intentions ARIA. Sans observation, tu rends `À COMPLÉTER`.

## 1. Clavier

- Parcours complet sans souris : navigation, formulaires, modales, menus.
- Ordre de tabulation logique, pas de piege involontaire ; une modale piege le focus volontairement et le rend a la fermeture (Echap inclus).
- Raccourcis documentes s'ils existent.

## 2. Focus

- Focus visible a chaque element interactif, contraste suffisant.
- Le focus ne disparait pas apres une action (soumission, filtre) sans raison.
- Lien d'evitement vers le contenu principal si la page est longue.

## 3. Noms et structure

- Chaque champ a un label associe (pas seulement un placeholder).
- Boutons et liens ont un nom comprehensible (icone seule = nom accessible).
- Titres hierarchises (h1 unique, pas de saut), regions principales identifiees.
- Images : texte alternatif utile, decoratives marquees.
- Messages d'erreur associes au champ et annonces (region live).

## 4. Contrastes mesures

- Texte : >= 4.5:1 (grand texte >= 3:1) ; composants et focus >= 3:1.
- Mesure avec un outil ou un calcul, pas a l'oeil ; theme clair et sombre.
- Etats desactives et textes secondaires verifies aussi.

## 5. Vision et mouvement

- Zoom 200 % sans perte de fonction ni debordement bloquant.
- Redimensionnement texte sans troncature illegible.
- `prefers-reduced-motion` respecte (animations remplacees).
- Information jamais portee par la seule couleur.

## 6. Preuves

- Par constat : element, page, largeur, theme, mesure (ratio) ou comportement clavier observe.
- Distingue bloqueur, difficulté reelle et non testable ici.

## 7. Verdict

- Classer `CRITIQUE / HAUTE / MOYENNE / FAIBLE`, avec le critere WCAG concerne quand il est clair.
- Verdict : `VALIDÉ`, `VALIDÉ AVEC RÉSERVES`, `CORRECTIONS NÉCESSAIRES` ou `À COMPLÉTER`.
- Renvoie au proprietaire (frontend Ali, backend Bamse) sans corriger.

## Auto-controle

- J'ai teste au clavier et mesure les contrastes.
- Chaque probleme a un element, une preuve et un critere.
- Je n'ai pas valide sur le seul code.
