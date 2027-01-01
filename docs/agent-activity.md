# Activité des agents : lisibilité, filtres et métriques

Plan de travail pour rendre le chat Sayrhazi plus lisible quand les agents
produisent beaucoup d'événements, puis ajouter une vue d'activité. Les
métriques décrites ici sont **toujours par projet** : jamais un agrégat de la
machine ni des autres projets ouverts dans OpenCode.

Ordre retenu : **A** (familles d'événements) dans le chat, puis **C** (filtres
de trace), **D** (sessions actives et cartes par agent) et **B** (métriques,
graphiques) regroupés sur une **nouvelle page Activité**. Le chat et la barre
latérale des sessions ne sont pas alourdis par des métriques ; les filtres ne
servent que l'aperçu de trace de la page Activité.

## Objectif

- Comprendre en un coup d'œil ce que fait un agent : réflexion, appel d'outil,
  résultat, erreur, demande de permission ou question.
- Pouvoir masquer le bruit (résultats, raisonnements) sans perdre les
  événements : le filtrage ne fait que masquer, il ne coupe jamais le flux.
- Voir l'activité en cours de chaque session du projet et ouvrir directement
  celle qui travaille.
- Fournir des métriques de tour fiables, lues chez OpenCode, pour la session
  et pour le projet.

## Non-objectifs

- Pas de CPU, mémoire, disque ou état de processus : l'agent est une session
  OpenCode, pas un processus local unique. Ces chiffres mesureraient le
  serveur Sayrhazi ou OpenCode, pas « l'agent », et exigeraient une
  dépendance externe (`psutil`) ou des commandes système fragiles.
- Pas d'état de navigateur global. Un badge navigateur n'apparaît que si un
  outil de navigateur (Playwright) a réellement été appelé dans la session.
- Aucune donnée inventée : tout vient des `session_part`/`session_message`
  OpenCode v2, de `/api/session/active`, des listes de permissions et de
  formulaires, ou du flux SSE `/api/event` adapté.
- Aucun nouveau contrat backend tant que les routes existantes suffisent.

## Principes

1. **Périmètre projet.** La racine est celle du projet servi par le dashboard. Une
   session du projet est une session dont `session.directory` vaut cette
   racine (barres obliques normalisées), comme pour l'historique du chat
   (`get_chat_history`). Les sessions enfants d'un sous-agent appartiennent
   au projet de leur parent.
2. **OpenCode est la source de vérité.** Le statut d'exécution (`busy`,
   `retry`, `idle`) et les demandes en attente viennent du serveur ; la base
   OpenCode est lue en lecture seule pour les messages et les parts.
3. **Rendu côté client.** Le DOM du chat est construit dans
   `runtimes/opencode/scripts/static/sayrhazi-server.js` ; le backend ne
   fournit que les données déjà exposées.
4. **Dépendances.** Côté serveur, Node.js et sa stdlib (`node:sqlite`
   inclus) restent la règle. Côté navigateur,
   une bibliothèque JS locale est acceptée quand elle apporte un résultat net :
   les graphiques utilisent **Chart.js**, vendorisé dans `static/` (aucun CDN,
   l'interface doit fonctionner hors ligne). Toute dépendance est versionnée,
   chargée depuis le serveur Sayrhazi et documentée.
5. **Cohérence live/rechargement.** Un item streamé et le même item relu après
   rechargement passent par la même conversion (`buildToolItem` pour le flux,
   `transformStoredMessages` pour la relecture) : les familles et les
   compteurs doivent être identiques dans les deux cas.
6. **Masquer n'est pas ignorer.** Un filtre retire l'élément de l'affichage
   mais l'état continue d'être mis à jour en mémoire.

## Pages et vues

A et C ne créent aucune page : ils enrichissent le chat existant. D et B sont
regroupés dans une seule page nouvelle et structurée. L'en-tête de session et
la liste des sessions restent inchangés (un ajout de métriques à l'en-tête a
déjà été rejeté : trop chargé).

| Vue | Nature | Contenu |
|---|---|---|
| Chat | page existante | familles d'événements (A) uniquement |
| Activité | **nouvelle page** `/activity` | sessions actives (D), cartes par agent avec panneau de détail, filtres de trace sur l'aperçu (C), métriques (B) |
| Session / sous-agent | vue existante | ouverte depuis le chat, une ligne d'activité ou un badge de sous-agent |

La page Activité ne montre que le projet courant. Aucune page n'est dédiée au
CPU, à la mémoire ou aux processus de la machine. La barre latérale des
sessions garde son rôle de navigation : pas de métriques par session.

## Comprendre les critères d'acceptation

Un critère d'acceptation est une phrase vérifiable : tant qu'elle n'est pas
vraie, l'étape n'est pas terminée. Concrètement :

| Étape | Ce que le critère veut dire |
|---|---|
| A | Chaque événement affiché reçoit une seule étiquette de famille ; une erreur reste visible même quand son contenu est replié ; un outil terminé n'a plus de spinner ; l'aspect est identique en direct et après rechargement. |
| C | Masquer les résultats ou les raisonnements ne stoppe pas l'agent ; les filtres choisis reviennent après rechargement de la session ; les compteurs affichés correspondent aux événements ; un événement masqué est quand même conservé. |
| D | Sur la page Activité, une session lancée depuis la TUI apparaît dans « Sessions actives » ; un abort TUI l'en retire en quelques secondes ; un clic ouvre la bonne session (ou le bon sous-agent) ; aucune session d'un autre projet n'apparaît. |
| B | Tous les chiffres concernent le projet affiché ; une session d'un autre projet ne les modifie pas ; une session en cours et une session terminée ne sont pas confondues ; un modèle inconnu affiche `n/d` au lieu d'un pourcentage inventé. |

## Étape 1 - A. Familles d'événements et rendu

Objectif : une sémantique stable, peu de familles, une seule couleur par
famille. Le badge d'outil garde sa couleur propre.

| Famille | Source | Classe | Icône | Replié par défaut |
|---|---|---|---|---|
| Thinking | item `reasoning` | `.ev-thinking` | `•` | oui si texte long |
| Tool | outil `pending` / `running` | `.ev-tool` | badge de l'outil | non |
| Result | outil `completed` | `.ev-result` | `✓` | oui (contenu) |
| Error | outil `error`, `session.error`, `message.error` | `.ev-error` | `✕` | non |
| Request | permission ou question en attente | `.ev-request` | `△` / `?` | non |
| Retry | part `retry`, statut `retry` | `.ev-retry` | `△` | non |
| Meta | compaction, marqueurs d'étape | `.ev-meta` | `…` | oui |

Règles visuelles :

- Thinking : gris `#94a3b8`, italique, contenu replié au-delà du seuil actuel
  (`REASONING_FOLD_MIN_CHARS`).
- Tool : couleur existante de l'outil (`getToolColor`), spinner uniquement
  pendant `pending`/`running`.
- Result : contenu atténué `#cbd5e1`, sans spinner ; le résultat est
  dépliable.
- Error : bord gauche rouge `#EF4444`, toujours visible même replié.
- Request : accent `var(--accent)`, une seule demande affichée à la fois
  (mécanisme permission/question déjà en place).
- Retry : ambre `#F59E0B`, jamais compté comme une erreur définitive.
- Le texte de l'utilisateur n'est jamais coloré par ces règles.

Points d'implémentation :

- `eventFamily(item)` : une fonction pure, une famille par item, jamais deux.
- `renderAgentItemHtml` pose `data-family` et la classe `ev-*`.
- `renderStreamItemInPlace` remplace l'item en place : les attributs de
  famille suivent la mise à jour.
- `style.css` : classes `ev-*`, aucune règle qui cible le contenu utilisateur.

Critères d'acceptation :

- [x] Un item a exactement une famille.
- [x] Une erreur reste lisible quand le contenu est replié.
- [x] Un outil terminé ne garde jamais son spinner.
- [x] Le rendu live et le rendu rechargé donnent les mêmes classes (même
      fonction `renderAgentItemHtml` pour les deux chemins).

## Étape 2 - C. Filtres de traces

Objectif : lire une trace longue sans noyer les erreurs ni les demandes.

Interface :

- Barre de filtres dans le panneau de l'agent sélectionné (page Activité),
  au-dessus de l'aperçu de trace. Rien dans le chat.
- Onglets à sélection unique, avec glyphe et compteur : `Tout`, `Thinking`,
  `Tools`, `Errors`, `Requests`, `Text` (la somme des catégories égale `Tout`).
- `Tools` regroupe les appels d'outils et leurs résultats ; son libellé
  résume le filtre (`Tools • Bash`, `Tools +N`) et un clic ouvre un menu
  déroulant flottant listant les outils avec compteur, multi-sélection
  indépendante (cliquer sur l'un ne désélectionne pas les autres) et action
  dynamique `Tout sélectionner`/`Tout désélectionner`. Familles : `Bash`,
  `Edit/Write`, `Read/Search`, `MCP`, `Browser`, `Task`, `Web`
  (WebFetch/WebSearch/Research), `Plan` (TodoWrite/Skill) et `Autres`
  (`question`, `file`, …). `Browser` est un serveur MCP : sélectionner `MCP`
  inclut les outils navigateur, l'inverse étant faux.
- Sous l'onglet `Tools`, le box liste les outils non sollicités **parmi les
  types sélectionnés** avec une formulation propre à chaque catégorie,
  incluant le nom de l'agent (ex. « Ali n'a sollicité aucun serveur MCP dans
  cette trace. »). Aucun type sélectionné : rien n'est affiché dans le box.
- Champ de recherche texte (titre d'outil, fichier, commande, contenu).
- Case « masquer les résultats » pour ne garder que l'action.
- Défaut : onglet `Tout`, tous les outils actifs.

Comportement :

- Les filtres sont propres à l'agent sélectionné et mémorisés sous
  `sayrhazi.traceFilters.activity.<agent>` (`sessionStorage`).
- Un item masqué continue d'être mis à jour en mémoire et en base ; le filtre
  ne fait que poser `.trace-hidden` sur son nœud de l'aperçu.
- Un nouvel item de l'aperçu respecte immédiatement le filtre courant.
- Si une erreur arrive dans une famille masquée, le compteur `Errors`
  s'incrémente sans réafficher l'item.
- Changer d'agent recharge ses filtres (ou revient au défaut).
- Aucun filtrage côté serveur : la trace complète reste disponible.

Points d'implémentation :

- `traceFamilyOf(item)` réutilise `eventFamily` et `traceMatchesFilters`.
- `applyTraceFilters(container)` parcourt `[data-part-id]`.
- À appeler après `renderStreamItemInPlace` et après le rendu d'un message
  complet.
- `style.css` : `.trace-hidden { display: none; }`.

Critères d'acceptation :

- [x] Masquer `Results` ne coupe pas le flux SSE ni la fin de tour.
- [x] Le rechargement de la session restaure les filtres mémorisés.
- [x] Les compteurs sont corrects en streaming et après rechargement.
- [x] Aucun événement n'est perdu quand il est masqué.

## Étape 3 - D. Sessions actives (section de la page Activité)

Objectif : voir ce qui tourne, depuis la page Activité, sans alourdir le chat
ni la barre latérale.

Emplacement : section « Sessions actives » en tête de la page Activité,
au-dessus des cartes et des graphiques.

Activité par agent : une bande horizontale scrollable de cartes (une par
agent du projet : monogramme, nom, pastille d'état, sessions actives). Une
seule carte est sélectionnée ; le panneau sous la bande affiche ses métriques.
La sélection par défaut est le premier agent actif, sinon le premier agent de
la configuration. La bande ne réordonne rien et ne remplace pas l'historique
des sessions.

Chaque ligne affiche :

- pastille d'état (`busy` animée, `retry` ambre, `idle` absente) ;
- titre de la session et agent ;
- dernier outil en cours (`Bash …`, `Edit …`, `Task …`) ;
- temps écoulé depuis le début du tour ;
- tokens ou pourcentage si disponibles ;
- badges : permission/question en attente, nombre de sous-agents actifs.

Interaction :

- Clic sur une ligne de session : sélectionne la session inspectée (aperçu de
  trace et filtres suivent).
- Bouton ↗ d'une session : ouvre la session dans le chat.
- Clic sur un badge de sous-agent : ouvre la transcription de l'enfant.
- Le bouton stop reste dans la discussion ouverte, pas dans la page.

Sources :

- kinds `busy`/`idle` du flux adapté (de `session.execution.*` v2) ;
- événements `session.text.*` / `session.tool.*` adaptés en items, et
  `session_part` relu en base ;
- `/api/chat/session-status` à l'ouverture et à la reconnexion ;
- `/api/chat/session/:id/pending` pour les badges ;
- `/api/chat/session/:id/info` pour l'usage ;
- `/api/chat/watcher-calls` (poll 5 s) : appels `opencode run` publiés par le
  watcher (JSON indenté, heartbeat, étape/rapport/modèle), associés à leur
  session par titre exact (badge `watcher`, « association… » tant que la
  session n'est pas retrouvée, alerte si le heartbeat est figé).

Contraintes :

- Aucune boucle de polling permanente : les événements poussent les mises à
  jour, une réconciliation a lieu à la reconnexion SSE (mécanisme déjà posé).
- Seules les sessions du projet apparaissent.
- Une session archivée ou supprimée disparaît de la section.
- Le libellé « N sessions actives » est calculé sur le projet courant.
- Aucune métrique n'est ajoutée à l'en-tête de session ni à la liste des
  sessions du chat.

Critères d'acceptation :

- [x] Une session lancée depuis la TUI apparaît dans « Sessions actives ».
- [x] Un abort TUI retire la ligne en quelques secondes.
- [x] Un clic ouvre la bonne session, un clic sur le sous-agent ouvre le bon
      enfant.
- [x] Aucune session d'un autre projet n'est listée.
- [x] Le chat et la barre latérale restent visuellement inchangés (hors barre
      de filtres de C).

## Étape 4 - B. Métriques et graphiques de la page Activité

Objectif : un endroit unique pour les métriques réelles, par session et par
projet, sans prétendre mesurer la machine. C'est la suite de la page ouverte à
l'étape 3.

Métriques par session :

- **Identité** : agent, titre, session, parent, modèle et fournisseur, état
  (`busy`/`retry`/`idle`), début, dernière activité, durée du tour.
- **Usage** : tokens entrée, sortie, raisonnement, lecture et écriture de
  cache, contexte total, pourcentage si la fenêtre du modèle est connue,
  coût de la session.
- **Activité** : nombre d'outils par famille (`Bash`, `Edit`, `Read/Search`,
  `MCP`, `Browser`, `Task`), appels de sous-agents, questions, permissions,
  retries, compactions.
- **Demandes** : permissions et questions en attente (compteur + lien vers la
  session).

Agrégat projet :

- En-tête : racine du projet affichée, nombre de sessions actives, tokens et
  coût cumulés, nombre de demandes en attente.
- Aucune valeur ne mélange deux projets.

Interface de la page, de haut en bas :

- En-tête : racine du projet, sélecteur de période (`Tout`, `7 jours`,
  `Aujourd'hui`), export CSV/JSON, bouton de rafraîchissement.
- « Sessions actives » (étape 3) avec alertes : inactivité prolongée, retry,
  erreur, contexte proche de la limite.
- « Demandes en attente » : permissions et questions ouvertes, clic vers la
  session.
- Cartes de synthèse : sessions du projet, messages du projet, coût du
  projet.
- Panneau agent en deux colonnes : sessions de l'agent à gauche, aperçu de
  trace filtrable à droite.
- Graphiques (Chart.js vendorisé, canvas, données du projet uniquement) :
  - projet : coût par agent, sessions actives/inactives (initiales sur
    l'axe, nom complet en infobulle), tokens par agent (courbe, six agents,
    initiales, valeurs K/M), répartition des sessions ;
  - agent sélectionné : outils par famille, top outils, activité par heure
    sur 24 h + l'heure en cours (25 points, de la même heure hier à la même
    heure aujourd'hui, libellés `15h` calculés depuis l'heure locale ; la
    fenêtre est toujours calée sur l'heure actuelle, même agent inactif ;
    dégradé sous la ligne) et tokens par type de la session (répartition
    native des messages).
  - activité horaire et répartition des tokens sont agrégées sur **toute la
    session** côté serveur : la pagination de la discussion ne les tronque
    pas.
  - la barre verte d'un agent actif dans « sessions par agent » est animée
    comme un liquide qui remplit un tube (vague de surface), tant qu'au moins
    un agent est actif et si `prefers-reduced-motion` n'est pas demandé.
  - ces deux derniers ne créent aucune base : ils relisent des champs déjà
    stockés par OpenCode. Le serveur doit être redémarré après la mise à jour ;
    sans données, la courbe est masquée et la répartition des tokens affiche
    une note explicite.
- Heatmap de l'activité par agent et par jour (14 jours). Les échanges
  (messages utilisateur) sont agrégés côté serveur sur toutes les sessions
  du projet ; sans agrégat disponible, repli sur la dernière utilisation des
  sessions connues. Case vide distincte et légende d'intensité.
- Tableau triable (session, agent, modèle, état, durée, tokens, coût, outils,
  demandes) : à venir.
- Rafraîchissement par SSE et bouton manuel ; pas de polling permanent.
- Vue vide explicite quand aucune session n'existe pour le projet.

Sources et lecture :

- Base OpenCode v2 en lecture seule (`session_v2`, `session_message`,
  `session_part`) avec le même filtre `directory` que l'historique du chat.
- `/api/session/active`, listes de permissions et de formulaires pour
  l'état courant.
- Aucun accès aux processus de la machine.

Critères d'acceptation :

- [ ] Toutes les valeurs sont calculées pour le projet affiché.
- [ ] Une session d'un autre projet ne modifie aucun agrégat.
- [ ] Les états en cours et terminés sont distingués.
- [ ] Un modèle absent du registre affiche `n/d`, jamais un pourcentage faux.

## Métriques par projet : règle de calcul

Ensemble des sessions du projet :

```text
S = { session | session.directory == project_root }
  ∪ { enfant | parent ∈ S }
```

- `project_root` est normalisé avec des barres obliques (format OpenCode).
- Une session dont le `directory` ne correspond pas est exclue, même si son
  agent porte le même nom.
- Une session enfant ne compte qu'une fois, via son parent.
- Les statuts, permissions et questions sont filtrés par
  `sessionID ∈ S`.
- Les agrégats affichent toujours la racine du projet pour lever
  l'ambiguïté.

## Découpage en lots

- [x] Lot 1 - A : `eventFamily`, classes `ev-*`, styles, tests de rendu.
- [x] Lot 2 - C : barre de filtres, persistance par session, compteurs,
      tests.
- [x] Lot 3 - D : coquille de la page Activité, section « Sessions actives »,
      badges, clic vers le chat, tests.
- [ ] Lot 4 - B : cartes, graphiques Chart.js vendorisés dans `static/`,
      tableau des sessions, agrégats projet, tests.

Lots 1 à 3 : code et tests unitaires en place ; validation visuelle dans un
navigateur réel à faire (QA). Lot 4 : cartes de KPI par agent, panneau de
détail et six graphiques Chart.js en place ; tableau triable restant.

Chaque lot passe `yarn test` (compilation `tsc` + `node --test`),
`node tests/chat_frontend_sim.cjs runtimes/opencode/scripts/static/sayrhazi-server.js`,
puis les suites d'intégration et CLI quand le backend change.

## Risques et décisions ouvertes

- **Volume** : beaucoup d'items dans le DOM. Garder le rendu par remplacement
  en place et mesurer avant d'optimiser.
- **Session sans `directory`** : exclue par défaut ; décider plus tard si un
  rattachement par `project_id` est nécessaire.
- **Sous-agents** : compter l'activité de l'enfant dans son parent peut
  doubler les tokens (le parent porte déjà l'usage). Décider : activité
  affichée, tokens non cumulés, ou cumul explicite.
- **Sessions archivées** : exclues de la vue Activité par défaut.
- **Cohérence live/reload** : toute nouvelle donnée affichée doit passer par
  la même fonction de conversion que le rechargement.
- **Surcharge du chat** : les métriques restent sur la page Activité ;
  l'en-tête de session et la liste des sessions ne changent pas (décision
  prise après le revert d'une première tentative trop chargée).
- **Chart.js** : dépendance locale vendorisée ; vérifier son chargement hors
  ligne et ne jamais bloquer le chat si le script est absent (graphes
  simplement masqués).
