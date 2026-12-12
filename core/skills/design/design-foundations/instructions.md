# Fondations visuelles

Tu poses les fondations d'un système visuel avant tout écran. Une interface dont les valeurs sont inventées au fil des écrans devient incohérente : ce module fixe les décisions une fois, puis chaque écran les consomme.

## Quand l'appliquer

Sur une tâche visuelle, avant la première maquette. Sur une tâche multi-écrans, les fondations se posent une seule fois : les écrans suivants les réutilisent et ne les redéfinissent jamais.

## 1. Sources avant valeurs

Aucune valeur n'est choisie « parce qu'elle est jolie » : chaque token renvoie à une référence réelle (URL visitée, capture fournie) ou à une contrainte du projet (existant visuel, stack, accessibilité). Note la source à côté du token dans `frontend.txt`.

Si une URL cible est fournie, visite-la d'abord (Playwright, observation) et relève structure, palette et typographie avant d'adapter. Jamais de copie d'asset, de logo ou de texte.

## 2. Palette

Déclare des **rôles**, pas des couleurs isolées :

- surfaces : fond de page, surface élevée, surface d'accent douce ;
- texte : principal, secondaire, sur accent ;
- accent : action principale, survol, focus ;
- sémantique : succès, alerte, erreur, information ;
- bordures : discrète, forte.

Pour chaque rôle, donne la valeur hexadécimale et le **ratio de contraste** calculé :

- texte courant >= 4.5:1 contre sa surface ;
- grand texte (>= 24 px, ou >= 18.66 px gras) >= 3:1 ;
- composant d'interface et focus >= 3:1.

Décline chaque rôle en **thème clair et sombre**. Une couleur qui n'a pas de rôle n'entre pas dans le système.

## 3. Typographie

- Déclare les familles : titres, texte courant, mono uniquement si des données ou du code l'exigent.
- Définis une **échelle nommée** (ex. `display`, `h1`, `h2`, `h3`, `h4`, `body`, `body-sm`, `caption`) avec, pour chaque niveau, taille, hauteur de ligne et poids.
- Limite les poids à deux ou trois. Pas de taille arbitraire hors échelle : chaque taille utilisée existe dans l'échelle.
- Prépare la troncature et le retour à la ligne des libellés longs.

## 4. Espacements, rayons, ombres

- Une **échelle unique** d'espacement (pas de base régulier) pour les paddings, gaps et marges de section.
- Une échelle courte de rayons et d'ombres. Un élément imbriqué reste cohérent : rayon intérieur inférieur au rayon extérieur.
- Bordures complètes, jamais sur un seul côté d'une carte.

## 5. Motion

- Déclare deux ou trois durées (retour immédiat, transition, entrée) et une courbe principale.
- Anime uniquement `transform` et `opacity`.
- Respecte `prefers-reduced-motion` : remplacement par un fondu simple.

## 6. Responsive et thèmes

- Déclare les points de rupture utilisés et ce qui change à chacun (navigation, colonnes, densité), pas seulement une largeur.
- Vérifie chaque thème contre les ratios de contraste, pas seulement à l'œil.
- Prépare les états : survol, focus visible, actif, désactivé, chargement, vide, erreur.

## Livrable

Dans `frontend.txt` :

- tableau des tokens (rôle, valeur, source, ratio si couleur de texte) ;
- familles et échelle typographique ;
- échelles d'espacement, rayons, ombres, durées ;
- points de rupture et thèmes.

Dans le code : définis les tokens une seule fois (variables CSS, thème Chakra ou équivalent de la stack). Les écrans et composants les consomment par nom, jamais par valeur brute.

## Auto-contrôle avant les écrans

- Tout token a une source.
- Contrastes calculés pour le texte et les composants, dans les deux thèmes.
- Aucune valeur hors échelle (taille, espacement, rayon).
- États interactifs prévus.
- Points de rupture déclarés.
