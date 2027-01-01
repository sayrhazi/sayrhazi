# Plan : migration OpenCode v2 seule et passage TypeScript pour Sayrhazi 1.0.0

Statut : travail commencé le 2026-12-28 — phases 0–1 exécutées,
fondations TypeScript et tranches T0–T3, T4a, fondations T4b
(watcher) et T5 (CLI) en place et testées (dont le client de
transport v2, les rapports et le lecteur de base v2, le serveur
dashboard, le moteur du watcher, la CLI et la sélection de footer
des messages, vérifiés contre faux et vrais serveurs) ;
aucun runtime basculé, le Python reste la ligne publiée.
Le point de départ reste la version publiée au moment du démarrage
(aujourd'hui : **Sayrhazi 0.21.1**, dernière version Python).

## Décision

> Sayrhazi 1.0 ne prendra en charge qu'OpenCode v2. C'est un choix de
> périmètre produit — un seul contrat supporté, documenté et testé.

Précisions à conserver dans toutes les communications :

- la non-prise en charge de la v1 par Sayrhazi 1.0 est un **choix de
  périmètre produit** ;
- la ligne Sayrhazi **0.21.x reste compatible OpenCode v1** : la
  migration OpenCode devient un prérequis explicite du passage à 1.0,
  annoncé dans le changelog et la documentation d'installation.

La réécriture en TypeScript se fait **pendant** cette migration : la
couche v2 naît directement en TS, dans de nouveaux fichiers testés
tels quels, et chaque `.py` est retiré dès sa tranche validée (voir
« Stratégie TypeScript »).

## Glossaire rapide

- **Version de référence** : la dernière version 2.x.x publiée au
  démarrage du chantier (2.6.7 au 2026-12-28). C'est celle qu'on
  installe pour développer et tester ; Sayrhazi 1.0 annoncera la
  compatibilité à partir de cette version précise, pas « toutes les
  2.x » sans les avoir testées.
- **Capture figée** : fichiers sauvegardés tels quels à un instant
  donné pour servir de référence — la description OpenAPI de la
  version de référence, le schéma de sa base locale, quelques
  réponses exemples. Conservés dans les tests (une *fixture* :
  un fichier de référence pour tester sans relancer un serveur réel).
- **OpenAPI** : format JSON standard dans lequel un serveur décrit
  lui-même ses routes HTTP (adresses, méthodes, paramètres, forme
  des requêtes et des réponses). OpenCode expose le sien sur son
  serveur local (v1 : `GET /doc` ; v2 : `/docs/openapi.json`).
- **Contrat** (de Sayrhazi 1.0) : ce que la version garantit et qui
  a été testé — version OpenCode requise, formats de configuration
  pris en charge, règles de permissions, comportement des sessions
  et du dashboard.
- **Banc isolé** : copie d'un projet réel et installation v2
  séparée, pour essayer la migration sans toucher à la machine ni
  au projet de référence.
- **Tranche** : une partie du système qui bascule du Python vers le
  TypeScript en une fois, validée avant de retirer son Python
  (voir « Stratégie TypeScript »).
- **Test noir-boîte** : test qui vérifie le comportement visible
  (commandes, réponses HTTP, fichiers produits) sans connaître
  l'implémentation — le même test peut donc viser le Python ou le TS.
- **`tsc` / `dist/`** : `tsc` est le compilateur TypeScript officiel ;
  il produit le dossier `dist/` en JavaScript, qui est ce que le
  paquet npm embarque et exécute (voir « Outillage » plus loin).
- **`OPENCODE_PASSWORD`** : mot de passe local du serveur
  `opencode serve`, pas un compte OpenCode. En v2, sans cette
  variable, un mot de passe aléatoire est généré à chaque démarrage.

## Faits vérifiés (relevés le 2026-12-28)

- Installé ici : OpenCode **1.19.6** via npm `opencode-ai` (dernière
  1.x publiée). La v2 se distribue via `@opencode/cli` (**2.6.7** au
  relevé) ; `opencode upgrade --major` (présent dès 1.19.6) installe
  la v2 et **supprime la v1** : les deux ne cohabitent pas par défaut
  sous le même nom de commande.
- Le guide officiel de migration (opencode.ai/docs/migrate-v1)
  annonce **trois breaking changes** : API des plugins, **API
  serveur**, configuration du client terminal (`tui.json` → un seul
  `cli.json` global, migré automatiquement).
- Hors ces trois zones, les fichiers et la configuration v1 pris en
  charge (agents, commandes, skills, `mcp.servers`, etc.) sont
  **normalisés en mémoire par la v2 sans réécriture** ; la conversion
  au format natif v2 est **optionnelle**. La tolérance de lecture ne
  vaut pas compatibilité du client serveur de Sayrhazi.
- La référence API v2 (opencode.ai/docs/build/api, générée depuis
  `/docs/openapi.json`) expose des routes `/api/*` : sessions
  (`prompt` asynchrone avec attente par événements d'exécution),
  modèles (`/api/model`), fournisseurs (`/api/provider`), flux
  d'événements unique `/api/event`, revert en trois temps
  (`stage`/`commit`/`clear`), permissions (`/api/permission/...`) et
  formulaires (`form.*`, successeur probable de l'outil `question`).
- Les contrats **évoluent déjà dans la lignée 2.x** (la 2.1 a retouché
  SDK, messages et replay). « v2 » ne désigne donc pas un contrat
  figé : on prend **la dernière 2.x.x publiée au démarrage du
  chantier** (2.6.7 au relevé du 2026-12-28) comme version de
  référence réellement testée, et on conserve son OpenAPI capturé
  comme fixture de test — pas un numéro rond (« 2.0.0 ») ni une
  étiquette mouvante.

## État de départ Sayrhazi

- **0.21.0** (2026-12-22) : activité live des appels du watcher
  (publication dans `.opencode/state/running-calls.json`, association
  à la session par titre exact, fusion dans `/activity`), pagination
  du chat, heatmap d'activité.
- **0.21.1** (2026-12-26) : serveurs MCP du template sous
  `mcp.servers` (format v2 déjà accepté par OpenCode v1),
  validateur et `sayrhazi update` lisant **les deux formats** de
  permissions sans migration forcée, scanners MCP de sécurité pour
  Hifadhui.
- Le noyau (`core/`, rôles, workflow, formats de rapports) est
  indépendant d'OpenCode : il ne change pas. Le risque est concentré
  dans l'**adaptateur runtime** `runtimes/opencode/` et ses clients
  HTTP/SSE/base locale.

## Périmètre

Inclus :

- le client serveur du dashboard (`OpenCodeServer` et ses
  consommateurs dans `sayrhazi-serveur.py`), les flux d'événements
  adaptés et le rendu associé côté JS ;
- les lectures en lecture seule de la base OpenCode (sessions,
  messages, métriques, rotation du watcher) ;
- la forme native v2 des gabarits livrés : template
  `opencode.json`, frontmatter des fiches agents (via le renderer),
  et la conversion des projets existants par `sayrhazi update` ;
- la bascule des références de version et de la documentation
  (`manifest.yaml`, `bin/check-env.js`, docs ancrées « 1.19 ») ;
- la définition du contrat 1.0.0 : prérequis OpenCode v2 **précis**,
  formats de configuration pris en charge, règles de permissions,
  comportement des sessions — documenté et testé ;
- la réécriture en TypeScript de tout le code du noyau,
  **pendant** la migration, par tranches validées (voir « Stratégie
  TypeScript »), avec la structure cible découpée par responsabilités.

Exclus :

- le maintien d'un support dual v1+v2 dans le produit livré (une
  extraction temporaire du client v1 pendant le développement est
  un outillage interne, pas une compatibilité publiée) ;
- le renommage de `.opencode/agent/` en `.opencode/agents/` : la v2
  découvre toujours `agent/`, et ce changement de chemin (installateurs,
  checker, docs, tests) n'apporte rien à la migration ; il pourra être
  un chantier séparé après 1.0 ;
- le portage du front en TypeScript et le découpage du monolithe
  `static/sayrhazi-server.js` (~9 800 lignes) : chantier séparé,
  après la migration ; le front JS reste inchangé pendant la bascule
  du runtime ;
- les plugins OpenCode et `tui.json` : Sayrhazi n'en livre aucun
  (les plugins v1 d'un projet utilisateur ne tournent pas sous v2,
  c'est hors périmètre Sayrhazi) ;
- le renommage de version Sayrhazi avant la fin du chantier : les
  modifications s'accumulent sous `## Unreleased` (voir
  `engine/bump_version.py`), la 1.0.0 naît à la publication.

## Principes directeurs

1. **La dernière 2.x.x comme version de référence, et sa capture
   fait foi.** Au démarrage, installer la dernière version publiée
   de `@opencode/cli`, capturer son OpenAPI (`/docs/openapi.json`)
   et le schéma de sa base locale avant/après premier lancement.
   C'est cette capture — pas la documentation web du moment — qui
   sert de référence pour écrire le client et les tests.
2. **Une seule implémentation de transport**, derrière l'interface
   interne déjà stable (`create_session`, `prompt_async`,
   `revert_session`, …). Les handlers HTTP, le watcher et le JS ne
   changent pas de contrat ; seul le mapping vers `/api/*` change.
3. **Préserver le comportement de sécurité, pas seulement la forme.**
   La v2 n'interroge plus par défaut sur `external_directory` et
   renomme les actions (`bash`→`shell`, `task`→`subagent`,
   `write`/`patch`→`edit`). Les règles actuelles (refus globaux
   `playwright_*`/`security_*`, `external_directory: ask`,
   `question: ask`, `task: deny` des six agents) sont reportées en
   règles natives v2 ordonnées, jamais abandonnées en route.
4. **Prouver sur instance réelle, par scénarios séparés.** Aucun
   contrat (fin de tour, retry, erreur, interruption, attente) n'est
   déduit d'un nom d'événement : chaque état est exercé et observé.
5. **Les projets existants sont migrés, jamais écrasés.**
   `sayrhazi update` convertit la configuration v1 en natif v2 avec
   backup horodaté, sans écraser les valeurs du projet, comme il le
   fait déjà pour `mcp.servers`. Rapports et historiques intouchés.
6. **Règles du dépôt inchangées** : modifications propagées au
   modèle, au validateur et à la documentation ; entrée CHANGELOG
   par changement de comportement ; aucun commit sans accord
   explicite du propriétaire ; tests sur l'état courant, sans stash.
7. **Outil simple, outillage robuste mais léger.** Node ≥ 24,
   TypeScript compilé par `tsc` vers `dist/`, `node:sqlite` intégré
   pour la base locale, `@opencode/client` et `js-yaml` comme seules
   dépendances majeures ajoutées.

## Stratégie TypeScript (réécriture pendant la migration)

### Décision : réécrire pendant, par responsabilités

La correspondance **1 fichier `.py` → 1 fichier `.ts` est écartée** :
elle recopierait les monographies telles quelles au lieu de découper
par responsabilités. Les gros fichiers actuels sont donc redécoupés
dans la structure cible ci-dessous :

- `sayrhazi-serveur.py` (4 160 lignes : client OpenCode, handlers
  HTTP, adaptation SSE, catalogue de modèles, lecture de rapports)
  devient `opencode-client.ts`, `http.ts`, `sse-adapter.ts`,
  `project-data.ts`, `services.ts` (+ `shared/opencode-db.ts`) ;
- `watch-work.py` (2 855 lignes) devient `watcher/engine.ts`,
  `watcher/runner.ts`, `watcher/session-store.ts` ;
- `sayrhazi-modules.py` (partagé serveur/watcher) est réparti entre
  `shared/opencode-db.ts` et `server/project-data.ts` ;
- `engine/` et `cli/` (modules déjà par domaine) sont regroupés par
  responsabilité (`install/`, `check/`, `reports/`, `workflow/`,
  `skills/`, `config/`, `agents/`, `version/`, `commands/`).

Le **front** fait exception : `static/sayrhazi-server.js` (~9 800
lignes, tout le dashboard/chat/activité dans un seul script classique
à état global partagé) est un monolithe justifié par ses contraintes
actuelles — un fichier servi tel quel, zéro étape de build, et le
simulateur de test charge ce fichier unique. Le découper par
responsabilités est possible sans étape de build (modules ES natifs du
navigateur servis en statique), mais suppose d'expliciter l'état
partagé et de réécrire le harnais de simulation : **chantier séparé,
après la migration**. Pendant la bascule, le front JS reste inchangé ;
son contrat (HTTP + SSE internes adaptés) ne change pas par
construction.

### Oracle d'abord, tranches ensuite

Aucun portage ne commence par le code : il commence par la
preuve. Avant le premier fichier TS de production (phases 0–1),
mettre en place des **tests noir-boîte communs** — les mêmes
scénarios pointant indifféremment sur l'implémentation Python ou TS :

- commandes CLI sur projets temporaires (install, check, update,
  remove, conversion de configuration avec backups) ;
- endpoints HTTP du dashboard contre un **faux serveur OpenCode v2**
  construit depuis la capture figée de la phase 0 ;
- scénarios du watcher contre un faux `opencode run` (déclenchement,
  rotation de session, heartbeat, activité associée) ;
- renderer : sorties TS comparées **octet par octet** aux sorties
  Python sur les mêmes entrées `core/` (oracle parfait et gratuit).

Les tests Python d'implémentation ne sont pas portés tels quels —
surtout ceux qui encodent le contrat OpenCode 1.19 : les tests de
transport sont réécrits depuis la capture v2, seuls les comportements
agnostiques au protocole (workflow, rapports, updater non-destructif)
servent d'oracle repris à l'identique en noir-boîte.

Ordre des tranches (frontières de processus, pas ressemblance de
fichiers) :

| Tranche | Contenu | Pourquoi cet ordre |
|---|---|---|
| T0 | Capture du contrat + harnais noir-boîte + faux serveur v2 | L'oracle précède tout portage |
| T1 | Feuilles engine : `paths`, `permissions`, `renderer`, lectures du checker | Petits modules, oracle octet-par-octet pour le renderer |
| T2 | MCP `security` TS (stdio isolé) | Frontière nette, testable seul contre l'existant |
| T3 | Client de transport v2 TS + adaptateur SSE | Cœur nouveau de la migration, testé sur fixtures capturées |
| T4 | Serveur dashboard TS + watcher TS, **ensemble** | Indissociables aujourd'hui (le serveur importe le watcher dans le même processus) |
| T5 | Le reste : CLI complète, installateur, updater, état, skills, archivage, version | Le plus couplé au contrat de fichiers, couvert par l'intégration |

Critères de bascule d'une tranche, tous requis : (1) les tests
noir-boîte communs passent sur le TS ; (2) la checklist du banc réel
de la surface concernée est verte (phases 1–6) ; (3) le Python de la
tranche est supprimé dans le même mouvement — pas de stock mort, pas
d'implémentation livrée en double. Le chantier se déroule sur une
branche dédiée ; `main` reste la ligne 0.21.x Python publiable tant
que la bascule n'est pas mergée, et le tag `v0.21.1` demeure le
dernier Python restaurable.

### Outillage

Sayrhazi reste un outil local simple, sans backend : un seul paquet
npm, un seul `package.json`, aucune infrastructure de publication
supplémentaire. Gestion des paquets en développement : **Yarn
Classic** (`yarn.lock` fait foi ; le paquet publié reste un tarball
npm). Choix retenus :

- **Node ≥ 24** (`engines` du paquet ; poste de référence : 24.22.1) —
  c'est aussi ce qui rend `node:sqlite` disponible sans drapeau ;
- **compilation `tsc` vers `dist/`** (robustesse : syntaxe TypeScript
  complète, erreurs attrapées à la compilation, artefact prévisible),
  plutôt que le strip-types natif de Node 24 limité à un sous-ensemble
  erasable ; `dist/` est gitignoré mais embarqué dans le paquet npm,
  le lanceur `bin/sayrhazi.js` (inchangé dans sa forme) pointe alors
  sur `dist/cli/main.js` au lieu de spawner Python ;
- **SQLite via `node:sqlite` intégré**, en lecture seule comme
  aujourd'hui — aucune dépendance native à compiler chez l'utilisateur ;
- dépendances ajoutées, et seulement celles-ci : `@opencode/client`
  (transport v2 typé, version alignée sur celle de référence OpenCode)
  et `js-yaml` (analyse robuste des configurations/rapports, plutôt que
  porter les parseurs maison actuels) ; l'analyse des arguments CLI
  utilise `node:util` (`parseArgs`), intégré ;
- tests : `node --test` sur les tests TS compilés (projet `tsconfig`
  dédié produisant `dist-tests/`, hors paquet publié), plus le
  typecheck dans la compilation.

### Structure cible des fichiers

Les dossiers existants sont conservés (`cli/`, `engine/`, `core/`,
`runtimes/`, `tests/`, `docs/`) : seuls le langage, les extensions et
le découpage interne changent. Pas de `src/` plaqué d'un modèle étranger.

```text
Sayrhazi/
├── bin/
│   ├── sayrhazi.cjs           # lanceur Node → dist/cli/main.js
│   └── check-env.cjs          # vérifie Node ≥ 24 + OpenCode v2
├── cli/                       # dispatch des commandes (ex : cli/*.py)
│   ├── main.ts
│   └── commands/              # install.ts, check.ts, tunda.ts, update.ts,
│                              # remove.ts, info.ts, server.ts, upgrade.ts,
│                              # mcp.ts, skills.ts
├── core/                      # INCHANGÉ — données uniquement (trios d'agents,
│                              # workflow, schémas, skills, models.yaml)
├── docs/                      # INCHANGÉ (+ ce plan)
├── engine/                    # logique métier TS, par responsabilité
│   ├── paths.ts               # le contrat de chemins .opencode, en un endroit
│   ├── config/                # permissions.ts, models.ts
│   ├── agents/                # renderer.ts (core → fiches), sync.ts (~/.opencode/agent)
│   ├── install/               # installer.ts, updater.ts, backup.ts
│   ├── check/                 # checker.ts (cœur de tunda)
│   ├── reports/               # report.ts, archive.ts, state.ts
│   ├── workflow/              # workflow.ts (transitions déclaratives)
│   ├── skills/                # registry.ts
│   └── version/               # bump.ts (ex : bump_version.py)
├── runtimes/
│   └── opencode/
│       ├── manifest.yaml      # minimum = dernière 2.x.x de référence
│       ├── agents/            # fiches générées livrées aux projets (inchangées)
│       ├── commands/          # commandes .md livrées (inchangées)
│       ├── instructions/      # inchangés
│       ├── templates/         # opencode.json NATIF v2, AGENTS.md, workflow.yaml…
│       ├── server/            # ex sayrhazi-serveur.py, découpé :
│       │   ├── main.ts              # entrée `sayrhazi server`
│       │   ├── http.ts              # routes du dashboard + service des statiques
│       │   ├── opencode-client.ts   # transport v2 (@opencode/client, mot de passe généré)
│       │   ├── sse-adapter.ts    # événements v2 → kinds internes du front
│       │   ├── project-data.ts      # lecture resume/, history/, état pour /api/data
│       │   └── services.ts          # processus dev du projet (ex : services.py)
│       ├── watcher/           # ex watch-work.py, découpé :
│       │   ├── engine.ts            # machine à états des transitions
│       │   ├── runner.ts            # `opencode run` + running-calls/heartbeat
│       │   └── session-store.ts     # réutilisation/rotation de sessions
│       ├── mcp/
│       │   └── security.ts      # ex security-mcp.py (serveur stdio)
│       ├── shared/
│       │   └── opencode-db.ts   # lectures SQLite (node:sqlite, lecture seule)
│       └── static/              # front JS INCHANGÉ au départ
├── tests/
│   ├── unit/                  # ex test_core.py, découpé par domaine
│   ├── integration/           # ex test_integration.py / test_cli.py
│   ├── e2e/
│   │   ├── fake-opencode.ts   # faux serveur OpenCode v2 (tests dashboard/watcher)
│   │   └── dashboard.test.ts  # HTTP, SSE, revert contre le faux serveur
│   ├── fixtures/              # capture figée : openapi-v2.json, événements, projets types
│   └── chat_frontend_sim.cjs  # conservé tel quel (déjà en JS)
├── dist/                      # produit par tsc — gitignoré, embarqué dans le paquet npm
├── package.json               # engines: node>=24 ; deps : @opencode/client, js-yaml
├── tsconfig.json
└── SUPPRIMÉS : pyproject.toml, les fichiers .py (cli, engine, scripts,
                tests), bin/clean-pycache.cjs
```

## Inventaire d'impact (à confirmer contre l'OpenAPI de la version de référence)

Le tableau ci-dessous a été confirmé contre le contrat capturé en
phase 0 (`@opencode/cli` 2.6.7, fixtures `tests/fixtures/openapi-v2.json`
et `opencode-db-schema-v2.sql`) ; les comportements marqués « à prouver
en réel » restent à exercer sur le banc (phase 1), pas seulement dans
le schéma.

### Client serveur — `runtimes/opencode/scripts/sayrhazi-serveur.py`

| Appel v1 actuel | Candidat v2 | Vigilance |
|---|---|---|
| `POST /session` | `POST /api/session` | le répertoire passe par l'objet `location` du corps (création) / le paramètre `location[directory]` (listes), plus `?directory=` ; réponse enveloppée `{data: Session.Info}` (confirmé) |
| `GET /session/{id}`, `DELETE`, `PATCH` | `/api/session/{id}` | `PATCH` v2 répond **204 sans corps** : les appelants actuels doivent tolérer l'absence de JSON |
| `GET /session` (liste) | `GET /api/session` | pagination par curseur, réponse `{data: [...], cursor: {previous, next}}` (confirmé) ; filtres `directory`, `parentID`, `search`, `archived` en query |
| `GET /session/{id}/children` | `GET /api/session?parentID=` | pas d'endpoint enfants dédié |
| `GET /session/status` (map `{id: {type}}`) | `GET /api/session/active` | **forme différente confirmée** : `{data: {<sessionID>: {type: "running"}}}` — absente = pas en cours ; plus d'états `idle`/`retry` dans ce polling, à suivre par les événements |
| `POST /session/{id}/message` (synchrone) | `POST /api/session/{id}/prompt` | retourne « enqueued », pas la réponse : attente par `POST /api/experimental/session/{id}/wait` ou événements `session.execution.*`, puis relecture |
| `POST /session/{id}/prompt_async` | idem (`POST /api/session/{id}/prompt`) | **corps confirmé** : `{text (requis), files: [{uri, source, name, mention{start,end,text}}], agents, skills, metadata, delivery, resume}` — **ni `agent` ni `model`** : l'agent et le modèle se posent à la création ou via les routes `agent`/`model` avant l'envoi ; les mentions `@fichier` deviennent des attachments `uri` |
| `GET /session/{id}/message` | `GET /api/session/{id}/message` | existe en v2 ; vérifier la structure des parts renvoyées |
| `POST /session/{id}/revert` + `/unrevert` (l'aperçu actuel joue revert puis unrevert) | `POST /api/session/{id}/revert/stage`, `.../commit`, `DELETE .../revert` | l'aperçu devient natif : stage sans effet, commit ou clear |
| `POST /session/{id}/abort` | `POST /api/session/{id}/interrupt` (**confirmé**) | paramètre `resume` optionnel ; réponse `{interrupted: boolean}` ; fin réelle par l'événement `session.execution.interrupted` — comportement du bouton stop à prouver en phase 3 |
| `POST /permission/{id}/reply`, `GET /permission` | `POST /api/session/{id}/permission/{requestID}/reply` ; listes `GET /api/session/{id}/permission` et `GET /api/permission/request` (**confirmés**) | corps confirmé : objet `{decision: "once"\|"always"\|"reject", message?}` (`Permission.Reply` est la chaîne enum de `decision`) ; `permission.asked`/`permission.replied` subsistent comme événements |
| `POST /question/{id}/reply`\|`reject`, `GET /question` | `POST /api/session/{id}/form/{formID}/reply`, annulation `DELETE .../form/{formID}?message=` ; listes `GET /api/session/{id}/form` et `GET /api/form` (**confirmés**) | corps confirmé : `{answer: Form.Answer}` (objet champ → valeur) ; annuler = `DELETE` avec message optionnel (équivalent du reject v1, le tour se termine) |
| `GET /event`, `GET /global/event` | `GET /api/event` (flux unique, `server.connected` donne l'id de flux) | anciennes routes SSE du dashboard à rebrancher |
| `GET /provider`, `GET /config/providers` | `GET /api/provider`, `GET /api/model`, `GET /api/config` | l'alignement de `.opencode/models.yaml` au démarrage et le sélecteur de modèles du chat lisent ces réponses : formes à re-cartographier |
| `POST /api/session/{id}/model` (déjà au format `/api` en v1) | `POST /api/session/{id}/model` | **corps confirmé** : `{model: Model.Ref}` avec `{id, providerID, variant?}` — l'enveloppe actuelle de Sayrhazi (`{model: {...}}`) est donc déjà la bonne forme |
| lancement `opencode serve --hostname 127.0.0.1 --port 4096` | `opencode serve` autonome subsiste en v2 (mêmes flags hostname/port) | **auth nouvelle à brancher** : sans `OPENCODE_PASSWORD`, la v2 génère un mot de passe aléatoire à chaque démarrage (affiché sur stdout, que Sayrhazi envoie en `DEVNULL`) et l'API exige une auth Basic `opencode:<mot de passe>` ; Sayrhazi devra donc définir lui-même `OPENCODE_PASSWORD` (secret généré au lancement, gardé en mémoire) et envoyer l'en-tête dans `_request`. Aucun compte utilisateur OpenCode n'est requis : c'est le mot de passe local du serveur, pas un login |

### Événements — adaptateur serveur et `static/sayrhazi-server.js`

- `message.part.delta` / `message.part.updated` → `session.text.*`,
  `session.tool.*`, `session.step.*` : le streaming token par token
  (conversion `{kind:"part"}` côté serveur, rendu par `partID`) doit
  être réécrit sur les nouveaux événements, avec la même règle
  d'idempotence (remplacement par identifiant, jamais ajout).
- `session.idle` et `session.status` **subsistent** dans la v2
  publique, mais ne pas en déduire la couverture des états :
  `session.execution.started/succeeded/failed/interrupted`,
  `session.retry.scheduled` existent aussi. Fin de tour, retry en
  cours, erreur définitive et interruption sont **quatre scénarios
  testés séparément** (phase 3), y compris le nettoyage de l'indicateur
  et du bouton stop observé en 0.19.1.
- l'événement **OpenCode v1** `session.updated` (titre auto-généré,
  lu par le chat actuel) a pour candidat v2 l'événement
  **`session.renamed`** de la référence API v2 — changement de nom
  côté OpenCode, sans rapport avec les versions Sayrhazi ; l'association watcher↔session par titre exact
  (0.21.0) et le renommage automatique du chat en dépendent.
- `question.asked/replied/rejected` → `form.created/replied/cancelled` :
  la modale de question et la reprise de flux après refus (le tour
  se termine) sont à re-prouver.
- `session.error` : vérifier son équivalent v2 (`execution.failed`
  porte-t-il le même détail fournisseur ?) avant de rebrancher le
  bandeau d'erreur et la modale quota.

### Base locale lue en lecture seule

Sayrhazi ouvre `~/.local/share/opencode/opencode.db` en lecture
(`sayrhazi-modules.py` : sessions par répertoire/agent, dernier
message assistant et ses tokens, `time_compacting` ; `sayrhazi-serveur.py` :
métriques, enfants, activité). **Confirmé en phase 0 sur une base v2
neuve** (capture `tests/fixtures/opencode-db-schema-v2.sql`, 106
objets) : **le schéma est entièrement nouveau** — tables `session_v2`,
`session_message`, `session_part`, `event`, `event_sequence`,
`session_inbox`, `blob_v2`… ; les tables v1 `session`/`message`/`part`
et la colonne `time_compacting` n'existent plus. Les requêtes SQL
actuelles sont donc incompatibles telles quelles. Reste à prouver en
phase 1 ce que la v2 fait d'une **base v1 existante** à son premier
lancement sur une machine réelle (copie de la base d'abord : toute
conversion par la v2 lui serait irréversible, et le schéma capturé
ici est celui d'une base neuve dans un HOME isolé). D'ici cette
preuve, basculer les lectures sur les endpoints v2 adéquats (liste de
sessions filtrée, statistiques `/api/experimental/session/stats`,
export de session) plutôt que deviner le nouveau schéma SQL.

### Activité du watcher (livrée en 0.21.0)

Nouvelle surface de test obligatoire, au même titre que le chat :

- le watcher publie chaque run (`opencode run`) dans
  `running-calls.json` avec heartbeat ; le serveur associe la session
  **par titre exact** et fusionne dans `/activity` (badge `watcher`,
  ligne « association… », alerte si heartbeat figé) ;
- sous v2 : vérifier que `--title` de `opencode run` est toujours
  honoré, que le titre reste relu tel quel au moment de l'association
  (le renommage auto peut intervenir après le premier message), que
  la liste des sessions utilisée pour l'association a la forme
  attendue, et que les indicateurs « agent actif » des cartes
  (y compris avant association) et la sélection par défaut à
  l'ouverture restent justes.

### CLI `opencode run` (watcher et repli du serveur)

`build_command` (`watch-work.py`) et le lancement de repli du
serveur utilisent `opencode run --agent --session|--title --model`.
La commande `run` n'est pas dans les breaking changes annoncés, mais
flags, intitulé de session et codes de sortie doivent être vérifiés
sur la version de référence retenue — la rotation de session du watcher
(`decide_session`) et la détection d'échec en dépendent.

### Configuration livrée et fiches agents

- **Template `opencode.json`** : passer de l'objet `permission` v1 au
  tableau ordonné natif `permissions`
  (`{action, resource, effect}`, dernière règle gagnante), en
  reportant à l'identique : refus globaux `playwright_*` et
  `security_*`, `external_directory: ask`, `question: ask`. Les
  serveurs restent sous `mcp.servers` (déjà fait en 0.21.1) ; les
  timeouts v2 se séparent en `catalog`/`execution` (optionnel).
- **Fiches agents** : le frontmatter v1 (`permission:`) est encore
  converti par la v2, mais un fichier qui adopte un champ v2 (`permissions`,
  `system`, `disabled`…) est lu **entièrement** en v2 et ignore ses
  champs v1 — conversion tout-ou-rien par fichier. Le renderer
  (`engine/renderer.py`) émettra la forme native :
  `permissions: [{action: subagent, resource: "*", effect: deny}, …]`
  depuis la sémantique neutre de `core/agents/*/agent.yaml`
  (`task: deny` devient une règle `subagent`). `mode: primary`,
  `model:` et `color:` sont inchangés.
- **Validateur et update** : `engine/permissions.py` et
  `engine/updater.py` lisent déjà les deux formats (0.21.1) ; il
  reste à lire la forme *fiche* native (liste YAML) dans
  `agent_permissions`, et à faire convertir les projets existants
  (objet `permission` → règles natives, backup, valeurs du projet
  préservées) plutôt que de signaler indéfiniment un format v1.
- **Skills/commands/instructions** : découverts comme avant
  (`.opencode/skills/`, `.opencode/commands/`, `AGENTS.md`) ; les
  skills Sayrhazi sont lues par les agents via `instructions.md`,
  pas par la découverte native — vérifier seulement que rien ne
  casse la lecture aujourd'hui pratiquée.
- **Todos** : désactivés par défaut en v2 (`experimental.todo` pour
  réactiver). Vérifier qu'aucune fiche ni le watcher n'en dépend
  avant de décider de les réactiver ou non.
- **Modèles** : les identifiants de fournisseurs legacy sont
  canonisés en v2 (`azure-cognitive-services`→`azure`,
  `google-vertex-anthropic`→`google-vertex`) et les variantes se
  joignent au modèle (`provider/model#variant`). Le registre
  `.opencode/models.yaml` continue d'être aligné au catalogue via la
  nouvelle route modèles.

### Version et documentation

- `runtimes/opencode/manifest.yaml` : `minimum: "1.x"` devient la
  borne v2 de référence supportée — la dernière 2.x.x testée au
  démarrage (2.6.7 au relevé), pas une plage 2.x non testée.
- `bin/check-env.js` : le message d'installation ne doit plus
  recommander `npm install -g opencode-ai` (v1).
- Docs à ré-ancrer sur la v2 de référence : `docs/chat-streaming.md`,
  `docs/revert.md`, `docs/installation.md`, `docs/automation.md`,
  `docs/watcher-sessions.md`, prérequis du `README.md`. Les faits
  « vérifiés sur 1.19.0 » y sont explicitement datés : ils ne doivent
  pas survivre comme référence implicite.

## Phases de travail

Chaque phase se termine par ses critères de sortie ; aucune phase
suivante ne commence sur un critère non tenu. Pas de publication
intermédiaire « v2 » : le produit reste la ligne 0.21.x tant que la
phase 8 n'est pas atteinte.

Les phases 2 à 6 écrivent directement les fichiers TS de la structure
cible ; les tranches restantes
(T1, T5) avancent en parallèle selon « Stratégie TypeScript », chacune
avec ses mêmes critères de sortie.

### Phase 0 — Prendre la dernière 2.x.x et capturer le contrat

- Installer la dernière version 2.x.x publiée de `@opencode/cli`
  (2.6.7 au relevé du 2026-12-28 ; si une version plus récente est
  sortie au démarrage, c'est elle) sur un poste ou un PATH isolé,
  **sans** désinstaller la v1 de la machine de référence tant que
  le banc n'est pas prêt.
- Capturer : OpenAPI complet, schéma de la base avant/après premier
  lancement v2, et réponses réelles des routes listées dans
  l'inventaire (sessions, prompt, permissions, formulaires,
  modèles). Consigner les écarts avec les candidatures du tableau.
- Sortie : tableau d'inventaire confirmé ou corrigé, routes
  « à identifier » (interruption, réponse permission, réponse
  formulaire) levées ou explicitement marquées bloquantes.

#### Résultats de la capture (2026-12-28, `@opencode/cli` 2.6.7)

- Banc : paquet installé en local dans un dossier temporaire
  (le paquet publié fournit `bin/opencode.exe` et les paquets de
  plateforme `@opencode/cli-windows-x64…`), serveur lancé avec un
  `HOME` isolé et `OPENCODE_PASSWORD` fourni ; l'installation globale
  v1 (1.19.6) est restée intacte, revérifiée après arrêt du banc.
- Le serveur v2 sert son OpenAPI sur `GET /openapi.json` (**3.1,
  174 routes, 642 schémas**, 589 Ko) — sauvegardé en fixture
  `tests/fixtures/openapi-v2.json` ; `/doc` sert l'interface web.
  Auth Basic vérifiée en réel : `GET /api/info` répond 200 avec
  `opencode:<mot de passe fourni>`.
- Réponses enveloppées `{data: ...}` (listes de sessions
  `{data, cursor}`, actives `{data: {<id>: {type: "running"}}}`,
  agent/model/provider `{location, data}` — vides sur HOME isolé
  sans configuration, ce qui est normal à ce stade).
- Inconnues levées depuis le schéma réel : interruption
  (`POST .../interrupt`), réponse permission (`{decision}`),
  réponse/annulation de formulaire, corps du prompt **sans**
  `agent`/`model`, corps `{model: Model.Ref}` pour le changement de
  modèle, attente par `POST /api/experimental/session/{id}/wait`.
- Base neuve v2 capturée (`tests/fixtures/opencode-db-schema-v2.sql`) :
  schéma entièrement nouveau (voir « Base locale ») ; la migration
  d'une base v1 existante par la v2 au premier lancement n'a **pas**
  été testée (HOME du banc vide).

### Phase 1 — Banc isolé

- Copier un projet complet (instance de test `sayrhazi.yaml`
  remplie, rapports, historique) ; y faire pointer un `opencode`
  v2 au moyen d'un dossier placé en tête du PATH (prioritaire sur
  l'installation globale), la machine gardant sa v1.
- Procédure d'installation/rollback écrite dans cette phase
  (désinstaller le paquet v2 puis réinstaller `opencode-ai@1.19.6`
  restaure l'état initial ; les configurations converties en natif
  v2 ne sont **pas** relisibles par la v1 — d'où la copie).
- Sortie : smoke test manuel — agents listés et joignables,
  `opencode/big-pickle` résolu, MCP Playwright et `security`
  connectés, refus `task` effectif (aucun sous-agent via l'outil
  Task), `external_directory` toujours en `ask`.

#### Résultats du banc (2026-12-28)

- **Conversion de base (copie synthétique)** : une petite base v1
  créée par la 1.19.6 en HOME isolé (1 session, 0 message) a été
  copiée, puis ouverte par la v2.6.7. Résultat observé : la v2
  démarre, la session est visible via `GET /api/session` (id, titre
  et horodatages préservés) ; la conversion est **additive** —
  les tables v1 (`session`, `message`, `part`) sont conservées,
  `session_v2` est créée en miroir (1 ligne), les lignes de la table
  `migration` passent de 38 à 80 ; le fichier principal de la base
  est inchangé à l'arrêt forcé (les changements sont dans le WAL non
  checkpointé). **Retour arrière vérifié sur cette copie** : la v1
  redémarre dessus et reliste la session. Limites : base synthétique
  minimale, et la base réelle de la machine de développement
  (~6 Go, historique riche) n'a pas été testée — la sauvegarde avant
  premier lancement réel reste obligatoire.
- **Projet banc** : installé par l'installateur 0.21.1 actuel dans un
  dossier temporaire (configuration encore au format v1 : objet
  `permission` + `mcp.servers`), puis servi par la v2.6.7 avec un
  HOME isolé sans aucun credential.
- **Smoke test vert** : les 6 agents Sayrhazi sont présents
  (ali, bamse, hadji, hifadhui, nasuya, zawadi) ; le modèle
  d'ali se résout en `opencode/big-pickle` ; `/api/model` liste
  9 modèles dont `big-pickle` sans credential ; les MCP `playwright`
  et `security` sont `connected` ; la configuration v1 est normalisée
  par la v2 (`external_directory: ask`, `question: ask`, refus
  globaux `playwright_*`/`security_*` conservés) ; les permissions
  effectives d'ali montrent `playwright_*: allow` (après le refus
  global, dernière règle gagnante) et `task: deny` converti en
  **`subagent: deny`**.
- **Écart observé, résolu en T3** : le paramètre explicite
  `location[directory]` encodé à la main avait renvoyé une liste
  d'agents vide, alors que la localisation par défaut fonctionnait.
  Avec le client généré `@opencode/client`, les deux formes
  (défaut et `location.directory` explicite) renvoient les 13 agents
  sur le serveur réel — l'écart venait de l'encodage manuel en phase 1
  (et d'une course au premier chargement de la localisation, le
  registre pouvant être vide aux toutes premières secondes).
- Serveurs de banc arrêtés, installation globale v1 revérifiée
  intacte (`opencode --version` → 1.19.6) après chaque arrêt.

#### Procédure banc / bascule / retour (vérifiée le 2026-12-28)

Banc isolé — ne jamais toucher l'installation globale pendant la
validation :

1. installer la v2 **en local** dans un préfixe dédié
   (`npm install --prefix <banc> @opencode/cli@<dernière 2.x.x>`) —
   le paquet publié fournit le binaire de la plateforme sous
   `node_modules/@opencode/cli-<os>-<arch>/bin/` ;
2. lancer le serveur avec `HOME`, `USERPROFILE`, `XDG_DATA_HOME` et
   `XDG_CONFIG_HOME` pointés sur le HOME du banc, et
   `OPENCODE_PASSWORD` fourni (sinon mot de passe aléatoire à chaque
   démarrage) ; les appels exigent l'auth Basic `opencode:<secret>` ;
3. arrêter par l'arbre de processus du PID lancé.

Bascule d'une machine réelle (uniquement après les portes des phases
2–8) : sauvegarder d'abord la base
(`~/.local/share/opencode/opencode.db`), la configuration globale
(`~/.config/opencode`) et s'appuyer sur les backups horodatés que
`sayrhazi update` crée déjà pour chaque projet ; ne lancer la v2 sur
la machine qu'après cette sauvegarde.

Retour arrière : réinstaller `opencode-ai@1.19.6` restaure le binaire
v1. La conversion de base observée sur copie est additive (anciennes
tables conservées, v1 relit la copie), mais la sauvegarde pré-bascule
reste la référence en cas de doute ; les configurations de projet
converties au natif v2 ne sont pas relisibles par la v1 — restaurer
les backups de `sayrhazi update`.

### Phase 2 — Client serveur v2

- Implémenter l'unique client de transport v2 (nouveau fichier TS
  `server/opencode-client.ts`, adossé à `@opencode/client`) derrière
  les signatures internes actuelles : sessions (création, liste,
  enfants par `parentID`, suppression, renommage tolérant au 204),
  prompt asynchrone + attente + relecture, statut par
  `/api/session/active`, catalogue modèles/fournisseurs, changement
  de modèle de session.
- Brancher la route d'interruption confirmée en phase 0
  (`POST .../interrupt`, réponse `{interrupted}`) ; tester le bouton
  stop (arrêt réel, retour idle, outil abandonné en état terminal).
- Sortie : le dashboard crée une session, envoie, reçoit et répond
  via la v2 sans aucun appel v1 résiduel (journal des requêtes à
  l'appui).

### Phase 3 — Événements et streaming

- Rebrancher le flux unique `/api/event` ; réécrire l'adaptation
  serveur sur `session.text.*`/`session.tool.*`/`session.execution.*`
  vers les `kind` internes existants ; aligner le JS sur les mêmes
  identifiants (remplacement, jamais ajout).
- Modales questions/formulaires et permissions rebranchées sur les
  routes confirmées en phase 0, avec relecture des demandes en
  attente à la (re)connexion SSE.
- Scénarios **séparés et observés** : streaming texte, outil
  long en cours, retry puis reprise, erreur définitive (message
  fournisseur réel), interruption manuelle, compaction pendant un
  tour, question avec réponse, question refusée (le tour se
  termine), permission `ask` puis allow/deny.
- Sortie : parité fonctionnelle du chat avec le comportement 1.19
  documenté en 0.19.1 (`docs/chat-streaming.md`), chaque état de fin
  de tour ayant été vu en réel.

#### Résultats (2026-12-28)

- Captures réelles 2.6.7 via `client.event.subscribe()` pendant deux
  prompts du banc (texte seul, puis lecture d'outils) :
  `tests/fixtures/events-v2/prompt-basic.json` (26 événements) et
  `prompt-tool.json` (49 événements).
- Faits établis : enveloppe client `{id, created, type, data,
  durable?}` ; **aucun `session.idle`/`session.status` émis** dans ces
  flux — la fin de tour est `session.execution.succeeded` ;
  `session.text|reasoning.delta|ended` portent
  `{assistantMessageID, ordinal, delta/text}` ; les outils arrivent en
  `session.tool.input.started {id, name}` → `input.ended {text JSON}` →
  `called {input}` → `success {content[]}`.
- Adaptateur livré (`server/sse-adapter.ts`) : kinds internes
  inchangés (`busy`, `message`, `text_delta`, `part`, `idle`, `retry`,
  `error`), items text/reasoning/tool compatibles avec le front actuel,
  et synthèse d'événements hérités pour les flux globaux. Rejoué sur
  les captures réelles et sur le flux SSE du faux serveur (e2e).
- Non capturés, lus de façon défensive et **à prouver en réel en
  phase 4/T4** : `session.retry.scheduled`, `session.execution.failed`,
  `permission.asked`, `form.*` — aucun scénario réel ne les a encore
  déclenchés sur le banc.
- Aucun runtime basculé.

### Phase 4 — Revert natif en trois temps

- Remplacer l'aperçu actuel (revert puis unrevert) par
  `stage` → confirmation → `commit`, avec `clear` pour abandonner.
- Re-tester le scénario multi-agents déjà identifié comme risque
  (`docs/revert.md`) : un revert ne doit pas restaurer silencieusement
  des fichiers touchés entre-temps par un autre agent.
- Sortie : revert d'un message restauré les fichiers, remet le
  message en zone de saisie, et l'annulation d'un revert non committé
  est sans effet de bord.

### Phase 5 — Base locale et activité

- Comparer le schéma réel post-upgrade aux requêtes actuelles
  (sessions, messages, `time_compacting`, tokens). Adapter les
  lectures ou les remplacer par les endpoints v2 confirmés.
- Prouver l'association watcher↔session par titre, le heartbeat et
  l'alerte de heartbeat figé, l'activité pré-association et la
  sélection par défaut du run watcher le plus récent dans
  `/activity`.
- Prouver la rotation de session du watcher (conditions de
  réutilisation, compaction, `session.max_usage`) sur la nouvelle
  lecture des métriques.
- Sortie : cartes d'activité, heatmap et compteurs par agent
  identiques à comportement v1 sur le même corpus de sessions.

### Phase 6 — Configuration native et conversion des projets

- Template livré en `permissions[]` natif (report intégral des
  règles, cf. principe 3) ; renderer émettant le frontmatter natif
  depuis `core/agents/` inchangé dans sa sémantique ;
  `agent_permissions` lisant la forme fiche native.
- `sayrhazi update` convertit un projet 0.21.x (objet `permission`
  v1, fiches v1) vers le natif v2 avec backup, sans écraser les
  valeurs existantes ; `tunda` signale un projet non encore converti
  comme action requise (pas comme erreur opaque du runtime).
- Vérifier les points de périphérie : todos (décision explicite),
  découverte des skills, identifiants de fournisseurs canonisés dans
  les fiches et le registre de modèles.
- Sortie : projet neuf créé sous v2 conforme ; projet 0.21.x migré
  par `update` retrouve exactement ses règles et ses serveurs MCP.

### Phase 7 — Version, documentation, changelog

- `manifest.yaml` et `bin/check-env.js` alignés sur le prérequis v2
  de référence ; messages d'erreur quand OpenCode v1 est détecté
  (renvoyer vers la procédure d'installation v2, pas échouer en
  pleine session).
- Règles du dépôt et CI basculées sur l'outillage Node : la
  validation minimale d'`AGENTS.md` (build `tsc`, tests `node --test`),
  `.github/workflows` (setup-node, plus de Python), `bin/check-env.js`
  (Node ≥ 24 + OpenCode v2, plus de Python ≥ 3.10) ;
- Docs ré-ancrées sur les faits observés en phases 0–6 ; les
  documents « 1.19 » (`chat-streaming.md`, `revert.md`) réécrits ou
  explicitement historisés.
- Entrées `## Unreleased` au fil des phases (règles du dépôt) ;
  renommage en `## 1.0.0 - date` uniquement à la publication, puis
  `python engine/bump_version.py`.
- Sortie : un lecteur peut installer la dernière OpenCode v2
  (version de référence), Sayrhazi 1.0 et migrer un projet 0.21.x
  sans lire le code.

### Phase 8 — Porte de publication 1.0.0

Validation minimale du dépôt, dans cet ordre :

1. `yarn build` (`tsc` — échoue si les types ne tiennent pas)
   puis `yarn test` (`node --test` sur les tests compilés : unitaires
   par domaine, intégration install/update/check, e2e dashboard et
   watcher contre le faux serveur v2) — les doubles de test rejouent
   le contrat **v2 de référence retenue** (remplacer les doubles
   « contrat OpenCode 1.19 » et les fixtures d'événements) ;
2. le checker compilé (`node dist/cli/main.js check`) sur une
   instance de test complète migrée, plus le contrôle du renderer
   (sorties TS identiques aux fiches de référence) ;
3. parsing JSON de tous les gabarits livrés ; `bash -n` sur les
   scripts shell touchés ;
4. parcours bout-en-bout observé sur le banc : chat manuel complet
   (streaming, permissions, question, interruption, revert),
   chaîne automatique du watcher (build → review → security → QA,
   reworks), activité `/activity` (run watcher associé, heartbeat,
   cartes), modèles du sélecteur alignés au catalogue v2 ;
5. contrôle qu'aucun client, gabarit ou test « v1 », **ni fichier
   `.py`**, ne subsiste dans le produit livré, et que les
   installateurs ne suppriment jamais rapports ni historique.

Sortie : le contrat 1.0.0 (prérequis OpenCode v2 précis, formats
pris en charge, permissions, sessions, dashboard) est documenté et
testé — c'est cette preuve qui autorise le numéro 1.0.0.

## Registre de risques et d'inconnues

| Point | Statut | Traitement |
|---|---|---|
| Route d'interruption v2 (bouton stop) | confirmée en phase 0 | `POST /api/session/{id}/interrupt` ; comportement à prouver en phase 3 |
| Routes de réponse permission / formulaire et leurs corps | confirmées en phase 0 | permission : `{decision, message?}` ; formulaire : `{answer}` ; à prouver en réel en phases 2–3 |
| Flags `serve`/`run` et codes de sortie v2 | `serve` confirmés en pratique (démarrage banc) ; `run` à confirmer | phase 1 |
| Forme de la base locale après upgrade | schéma entièrement nouveau confirmé sur base neuve ; conversion additive observée sur copie synthétique (v1 relit la copie), base réelle non testée | sauvegarde de la base réelle avant tout premier lancement v2 sur une machine ; adaptation phase 5 |
| Couverture réelle de `session.idle`/`session.status` (retry, erreur, interruption) | écart probable avec la v1 | scénarios séparés phase 3, sur événements d'exécution |
| Forme des réponses liste/modèles v2 (curseurs, `/api/session/active`) | différente de la v1 | re-cartographie phases 0 et 2 |
| Dérive des contrats dans les 2.x suivantes | avérée (2.1) | version minimale annoncée = dernière 2.x.x testée au démarrage ; toute montée de borne exige de repasser les phases 0 et 8 |
| Divergence des deux implémentations pendant le chantier | réelle sur la branche de dev | jamais livrées ensemble ; Python supprimé tranche par tranche dès parité prouvée ; `main` reste la 0.21.x Python publiable jusqu'à la bascule |
| Oracle noir-boîte insuffisant pour les monolithes serveur/watcher | à construire en phases 0–1 | tests communs avant tout portage de ces modules ; tranche T4 seulement quand le harnais couvre HTTP, SSE, revert et activité |
| Exigence Node ≥ 24 chez les utilisateurs | décision assumée | `engines` du paquet ; `check-env` signale avant tout lancement ; poste de référence en 24.22.1 |
| Projet utilisateur avec plugin v1 ou `tui.json` local | hors périmètre | mention dans la documentation d'installation 1.0 ; Sayrhazi n'en livre aucun |
| Aller-retour v2→v1 sur un projet converti | impossible (config native illisible en v1) | copie de banc phase 1, backups `update` phase 6, rollback documenté phase 7 |

## Alternatives écartées

- **Support dual v1+v2 publié** : deux clients, deux doubles de
  test, deux gabarits à maintenir indéfiniment pour une transition
  dont la durée n'est pas bornée. Écarté au profit du contrat unique
  ci-dessus ; si une fenêtre de double support devenait nécessaire,
  elle serait une décision produit explicite et datée, pas un effet
  de bord de l'implémentation.
- **Viser « 2.0.0 » par principe** : la lignée 2.x a déjà bougé
  (2.6.7 au relevé, contrats retouchés en 2.1) ; on prend la
  dernière 2.x.x publiée au démarrage plutôt qu'un numéro rond
  déjà dépassé.
- **Conversion de toute la configuration d'emblée** : la v2 lit la
  v1 en mémoire, l'essai ne coûte rien ; la bascule native se fait
  en phase 6, une fois le transport prouvé, pour ne pas confondre
  deux changements dans les diagnostics.
- **Correspondance 1 `.py` → 1 `.ts`** : recopierait les monolithes
  tels quels au lieu de découper par responsabilités. Écarté : la
  structure cible redécoupe serveur et watcher (le front JS, lui,
  est un chantier séparé ultérieur).
- **Faire coïncider migration et 1.0.0 par principe de numéro** :
  si les phases 0–6 révèlent un écart durable, la 1.0.0 attend ; une
  0.22.x « compatible v2, contrat pas encore figé » reste préférable
  à une 1.0.0 non prouvée.

## Historique

- 2026-12-28 — Décision actée par le propriétaire : Sayrhazi 1.0 ne
  prendra en charge qu'OpenCode v2 (choix de périmètre produit).
  Cadrage initial
  confronté à un avis externe (Manus) : corrections intégrées
  (activité watcher = 0.21.0 ; contrat SSE/permission/interruption/
  revert à prouver sur l'OpenAPI de la version de référence retenue, par
  scénarios séparés ; pas de double client publié par défaut).
- 2026-12-28 (suite) — Réécriture TypeScript pendant la migration,
  par tranches validées sur tests noir-boîte communs, retrait des
  `.py` tranche par tranche. Découpage par responsabilités ; front
  JS inchangé pendant la bascule (chantier séparé). Outillage :
  Node ≥ 24 + `tsc` vers `dist/` + `node:sqlite`. Structure cible
  inscrite ci-dessus.
- 2026-12-28 (phase 0) — Contrat capturé sur `@opencode/cli` 2.6.7 en
  banc isolé (HOME séparé, v1 globale intacte) : OpenAPI (174 routes,
  642 schémas) et schéma de base v2 sauvés en fixtures
  (`tests/fixtures/`) ; interruption, permissions, formulaires et
  corps du prompt confirmés depuis le schéma réel ; schéma de base
  entièrement nouveau (`session_v2`, `session_message`,
  `session_part`…), conversion d'une base v1 existante non encore
  testée à ce stade. Aucune implémentation commencée.
- 2026-12-28 (phase 1) — Banc projet complet sous v2.6.7 (HOME isolé,
  projet installé par le 0.21.1 actuel, configuration encore v1) :
  6 agents présents, `big-pickle` résolu, MCP playwright+security
  connectés, config normalisée (`external_directory: ask`, refus MCP,
  `task`→`subagent: deny`). Conversion de base testée sur copie
  synthétique : additive, session préservée, retour v1 sur la copie
  vérifié ; base réelle (~6 Go) non testée, sauvegarde obligatoire
  avant bascule.
- 2026-12-28 (T0+T1) — Fondations TS en place : `tsconfig.json`,
  scripts npm (`build`/`typecheck`/`test`), exceptions ESM
  (`type: module`, lanceurs et simulation renommés `.cjs`),
  dépendances `@opencode/client@2.6.7` + `js-yaml`, `engines: >=24`.
  Feuilles portées avec tests de parité (`yarn test` : 10 verts) :
  `engine/paths.ts`, `engine/config/permissions.ts` (formes v1 et
  native v2 des fiches), `engine/agents/renderer.ts` (sortie v1
  octet-identique au Python vérifiée, format v2 disponible) ; faux
  serveur OpenCode v2 pour les tests e2e (`tests/e2e/fake-opencode-v2.ts`).
  Aucun runtime basculé : le Python reste la ligne publiée.
- 2026-12-28 (T2) — Gestion des paquets basculée sur Yarn Classic
  (`yarn.lock` fait foi, `package-lock.json` retiré, CI en Node 24
  avec étape `yarn test`). Serveur MCP `security` porté en TS
  (`runtimes/opencode/mcp/security.ts`, stdio fidèle au Python :
  confinement, refus des configs distantes, masquage des secrets,
  repli WSL) avec runner injectable ; parité stdio TS/Python vérifiée
  en noir-boîte (initialize, tools/list, ping identiques). Suite
  `yarn test` : 23 verts. Le gabarit de projet continue de lancer la
  version Python du MCP tant que la CLI TS n'existe pas (tranche T5).
- 2026-12-28 (T3) — Client de transport v2 en TS
  (`runtimes/opencode/server/opencode-client.ts`, adossé à
  `@opencode/client` 2.6.7) : sessions, prompt+attente, interruption,
  permissions/formulaires, revert trois temps, catalogues ; secret
  fourni par l'appelant en en-tête Basic (le client généré ne propage
  pas toujours le statut HTTP — normalisation au meilleur effort,
  corps d'erreur conservé). Vérifié contre le faux serveur (e2e) **et
  contre le serveur réel du banc** (test conditionné par variables
  d'environnement) : l'encodage `location` du client généré fonctionne
  en explicite comme en défaut — l'écart de phase 1 venait de
  l'encodage manuel. Corrections de capture au passage : réponse de
  permission = `{decision, message?}`, changement de modèle =
  `{model: Model.Ref}` (forme   déjà utilisée par Sayrhazi), attente et
  revert-commit en 204. Aucun runtime basculé.
- 2026-12-28 (phase 3) — Événements v2 capturés en réel sur le banc
  (26 + 49 événements, fixtures `tests/fixtures/events-v2/`) :
  pas de `session.idle`/`session.status` émis, fin de tour par
  `session.execution.succeeded`, deltas texte/raisonnement par
  ordinal, outils en séquence input.started→ended→called→success.
  Adaptateur SSE TS livré (`server/sse-adapter.ts`) vers les kinds
  internes inchangés + synthèse héritée pour les flux globaux ;
  rejoué sur captures et sur le faux serveur SSE. Retry, échec
  d'exécution, permissions et formulaires restent défensifs (formes
  non capturées, à prouver en T4). Aucun runtime basculé.
- 2026-12-28 (T1 suite + fondations phase 5) — `engine/reports/report.ts`
  porté (parse tolérant et validations rapport/tâche/transition,
  messages identiques au Python, tests miroirs de la suite Python) et
  `runtimes/opencode/shared/opencode-db.ts` : lectures en lecture seule
  du schéma v2 vérifié sur données réelles du banc (`session_v2`,
  `session_message`+`session_part` — le contenu d'un assistant vit dans
  les parts, pas dans le message ; répertoires stockés en `/`).
  Testé sur base synthétique construite depuis les `CREATE TABLE`
  capturés. Suite `yarn test` : 49 verts (+1 réel conditionnel).
- 2026-12-28 (T4a) — Serveur dashboard TS (`server/http.ts`,
  `server/main.ts`, `server/project-data.ts`,
  `server/messages-transform.ts`) : statiques du front inchangé,
  `/api/data` (rapports + base v2), agents, historique, sessions,
  messages (base v2 paginée par tours sur `seq`, repli API), prompt,
  SSE chat via l'adaptateur, flux lifecycle synthétisés en formes
  héritées, permissions/formulaires, revert preview/commit,
  fournisseurs et modèle courant. Le serveur lance `opencode serve`
  avec un secret généré pour la session et l'attend avant d'écouter.
  Vérifié contre le faux serveur (e2e) et en réel sur le banc
  (données, création, prompt, réponse relue depuis la base).
  Watcher et agrégats fins d'activité : tranche T4b (routes worker
  en 501 explicite pour l'instant). Aucun runtime basculé.
- 2026-12-28 (T4b-1) — Fondations du watcher portées :
  `engine/workflow/workflow.ts` (parseur tolérant + validation,
  messages identiques), `engine/state/state.ts` (état YAML +
  réconciliation complète), `watcher/session-store.ts` (appels
  publiés/heartbeat, `watcher-state.yaml`, seuils et décision de
  rotation de session), `watcher/runner.ts` (`opencode run` avec
  timeout tuant l'arbre, annulation des appels actifs) et
  `watcher/engine.ts` (boucle minimale : réconcilie, choisit la
  première étape courante éligible, déclenche via le lanceur,
  enregistre la session, journalise, persiste). Routes worker du
  serveur branchées (start/stop/status réels). Suite `yarn test` :
  74 verts (+1 réel conditionnel). Reste de la sémantique fine du
  Python (compteurs de rework, registre de consommation/reprise,
  rejeux, parallélisme borné) : tranche T4b-2, parité de tests à
  l'appui. Aucun runtime basculé.
- 2026-12-28 (T5) — CLI TypeScript complète : `cli/main.ts` +
  `cli/commands/*` (install, check/tunda, update, remove, info,
  server, upgrade, skills, mcp), adossées aux ports
  `sayrhazi-config` (parseur YAML minimal + validation schéma),
  `installer`/`updater` (migration douce avec backups, modèle du
  projet préservé, nettoyage legacy), `checker`, `tunda`,
  `agent-sync`, registre de skills complet, `fullstack`, `archive`,
  `gitignore`, version/résolution/bannière. Le lanceur `bin/sayrhazi.cjs`
  exécute la CLI compilée par défaut (repli `SAYRHAZI_IMPL=py` vers le
  Python pendant la transition) et refuse de démarrer sans `dist/`
  compilé. Vérifié de bout en bout par tests e2e du binaire compilé
  (install, préservation du modèle custom, tunda A_COMPLETER puis
  VALIDE, update, info, skills, remove simulation/réel, MCP stdio
  via la CLI) : suite `yarn test` à 85 verts (+1 réel conditionnel).
  Aucun runtime basculé : le paquet publié reste la ligne Python tant
  que la bascule (phase 8) n'est pas décidée et committée.
- 2026-12-28 (phase 6 + CI) — Gabarits basculés au natif v2 : template
  `opencode.json` en `permissions[]` ordonné, renderer TS en format
  v2 par défaut (fiches régénérées, `task`→`subagent` etc.),
  conversion des projets existants dans l'updater (`permission` v1 →
  règles natives avec backup, valeurs préservées, actions renommées,
  motifs imbriqués dépliés ; idempotent). `bump-version.ts` porté
  (cibles `VERSION`, `package.json`, template, bannière — `yarn.lock`
  ne contient pas le paquet racine, `pyproject.toml`/`package-lock.json`
  seulement s'ils existent encore). `.github/` adapté : CI sur
  Node 24 + Yarn (`yarn install --frozen-lockfile`, `yarn test`,
  simulation, cohérence renderer/bump en Node ; Python conservé
  uniquement pour le test de parité stdio pendant la transition),
  publish en Yarn pour l'installation/build (publication npm
  inchangée), validation minimale d'`AGENTS.md` alignée. Suite
  `yarn test` : 89 verts (+1 réel conditionnel). Aucun runtime basculé.
- 2026-12-28 (T4b-2) — Sémantique fine du watcher portée dans
  `watcher/decisions.ts` (helpers de rapports, snapshot des
  déclencheurs avec synthèse fullstack et blocage checklist,
  conditions réelles plan/config, prune des déclencheurs périmés,
  éligibilité complète : séquence review→security→QA, reroutage
  rework par la décision du plan ou l'état de reprise persistant,
  verrou QA frontend, lecture fullstack ; rejeux par contrôle,
  registre de consommation borné à 3 tentatives, compteurs de rework
  persistants avec empreintes de sources, validation de l'état de
  reprise — aussi branchée dans `tunda`). Le moteur (`engine.ts`)
  exécute la boucle complète : snapshot → éligibilité →
  consommation → branches bornées en parallèle → enregistrement des
  tentatives et consommations → acquis/backoff/quota. Vérifié par
  tests de parité portés des cas Python (chaîne de contrôles,
  reroutage, consommation, reprise livrée, conditions hiérarchiques)
  et le tick moteur de bout en bout avec lanceur injecté.
  Suite `yarn test` : 100 verts (+1 réel conditionnel).
- 2026-12-28 (T4b-2 suite : activité + raccord) — Agrégats d'activité
  portés dans `shared/opencode-db.ts` sur le schéma v2
  (`projectDailyActivity` : messages utilisateur par jour/agent ;
  `sessionHourlyActivity` sur `session_part` ; `sessionTokenTotals`
  depuis le champ `tokens` des messages assistant) et exposés par le
  serveur (`/api/chat/activity-stats` enrichi de `daily`,
  `/api/chat/hourly`, `/api/chat/session-tokens`, enveloppe messages
  avec `hourly` et `tokens_breakdown_total` réels). Le serveur
  démarre et arrête le watcher avec son cycle de vie
  (`main.ts` : start après le listen, stop avant la fermeture).
  Piège attrapé au passage : `COUNT(*)` sans alias est exposé par
  `node:sqlite` sous le nom littéral `COUNT(*)` — alias `AS n`
  partout. Suite `yarn test` : 101 verts (+1 réel conditionnel).
- 2026-12-28 (footer) — Sélection du footer agent portée dans
  `messages-transform.ts` (reproduction ko/To/Mo du Python, y compris
  fidélité aux cas limites : parent consommé même sans fin valide,
  exclusion synthétique+bash ineffective telle quelle côté Python).
  Le tour d'un assistant est désormais déduit du dernier message
  utilisateur vu (le schéma v2 ne porte pas de `parentID` sur les
  assistants) ; `_format_ms` porté à l'identique. Suite `yarn test` :
  105 verts (+1 réel conditionnel). Aucun runtime basculé.
- 2026-12-28 (phase 7, docs) — Ré-ancrage documentaire : `chat-streaming.md`
  et `revert.md` réécrits sur les faits v2.6.7 capturés (flux unique
  `/api/event`, `session.execution.*`, voie staged seule) ; `installation.md`,
  `watcher-sessions.md`, `automation.md`, `agent-activity.md`,
  `architecture.md`, `reports.md`, `skills.md`, `agents.md` et `README.md`
  alignés (Node >= 24, OpenCode v2, chemins TS, commandes compilées,
  permissions natives `permissions[]`, suppression des références Python
  et des endpoints/message parts v1 hors notes historiques datées).
  Vérification par grep résiduel + existence des chemins cités ; suite
  `yarn test` toujours verte. Aucun runtime basculé.
- 2026-12-28 (phase 8, préparation) — Sur décision du propriétaire :
  sources Python supprimées (40 `.py` suivis : `cli/`, `engine/`,
  `runtimes/opencode/scripts/`, tests Python, plus `pyproject.toml` et
  `bin/clean-pycache.cjs`) ; références runtime Python retirées (lanceur
  `bin/sayrhazi.cjs` sans repli `py`, `bin/sayrhazi.cmd`/`.ps1` et profils
  `Sayrhazi-Profile.ps1`/`.sh` repointés sur `dist/cli/main.js`, CI sans
  `setup-python`, test MCP stdio devenu TS-only, message `tunda` aligné) ;
  installeurs `Install-Sayrhazi.ps1`/`install-sayrhazi.sh` adaptés en
  natif (`.gitignore` + sync `~/.opencode/agent` sans Python) ;
  `bin/check-env.cjs` aligné (Node >= 24, OpenCode v2 requis).
  Validation complète verte après suppression (build, 105 tests, sim,
  renderer/bump `--check`, installeur testé sur projet temporaire).
  **En attente de la revue du propriétaire : bump 1.0.0 et commit(s)
  interdits sans accord explicite — aucun commit ni push effectué.**
  Fixtures tranchées sur décision du propriétaire : captures d'événements
  (chemin du banc nettoyé) et schéma SQL OpenCode versionnés (consommés
  par les tests, ~70 Ko), `openapi-v2.json` (576 Ko, lu par aucun test)
  gitignoré et régénérable.
- 2026-12-30 (alignement 2.7.0) — Sur décision du propriétaire, la
  référence passe de 2.6.7 à **2.7.0** (dernière publiée, installée
  globalement). Banc isolé 2.7.0 : OpenAPI comparé (175 paths / 216
  opérations / 643 schémas ; +3 opérations expérimentales
  `session/{id}/side`, −1 `POST /experimental/location/scratch` inutilisé,
  0 opération commune modifiée), schéma DB comparé (sur-ensemble strict :
  +`tool_blob`, +`tool_state`, tables lues inchangées), captures SSE
  rejouées (formes consommées inchangées). Fixtures recapturées en 2.7.0
  (chemin du banc et nom d'agent nettoyés), `@opencode/client` monté en
  `^2.7.0`, client réel validé contre serveur réel 2.7.0, banc arrêté.
  Aucun commit ni push.
- 2026-12-31 (retours de test réel Avipoul) — Correctifs du premier usage
  du dashboard v2 : le watcher ne démarre plus avec le serveur (parité
  Python vérifiée dans Git) et son arrêt est étanche (génération de tick :
  appels en cours interrompus, aucun lancement postérieur du tick) ;
  sessions `lawibrahim` rattachées à Nasuya par alias ; pied de bulle
  `<agent> · <modèle> · <durée> · <tok/s>` ; anneau du composer enrichi du
  `% cached` ; fin de tour resynchronise les blocs sur l'état stocké
  (spinners d'outils figés supprimés). Aucun commit ni push.
