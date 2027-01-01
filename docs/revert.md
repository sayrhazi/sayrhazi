# Revert / Undo natifs d'OpenCode

> Mis à jour le 2026-12-28 pendant la migration OpenCode v2 : la voie
> « staged » est retenue et implémentée (banc OpenCode 2.7.0, OpenAPI relu
> via `GET /openapi.json`). Sayrhazi expose
> `/api/chat/session/:id/revert/stage`, `/clear` et `/commit` en
> pass-through via `runtimes/opencode/server/opencode-client.ts`. La voie
> « legacy » décrite plus bas n'existe plus en v2. Vérification TUI réelle
> toujours à compléter.

## Mission

Retrouver dans Sayrhazi le comportement natif « Revert - undo messages and
file changes » d'OpenCode.

Scénario : une conversation contient A, B, C, D, …, K. Cliquer sur Revert sur
C doit, conformément à la TUI :

- annuler les échanges postérieurs (D, E, …, K) ;
- retirer ces messages de la conversation active ;
- restaurer les fichiers modifiés par ces échanges ;
- remettre le message C dans la zone de saisie (éditable, configurable) ;
- OpenCode reprend alors la conversation depuis ce point.

Sayrhazi orchestre par HTTP, OpenCode gère la mécanique. Sayrhazi n'écrit pas
SQLite, n'invente pas de snapshots, ne restaure pas les fichiers.

## Contraintes architecturales

- OpenCode est la source de vérité (sessions, messages, snapshots, fichiers, snapshots).
- Sayrhazi = HTTP orchestration + présentation.
- Pas d'ajout de snapshots parallèles à Sayrhazi.
- Pas d'écriture directe dans la base OpenCode par Sayrhazi.
- Pas de Revert manuellement reprogrammé côté Sayrhazi (ni repli, ni raccourci).

## Endpoints natifs en OpenCode v2 (2.7.0)

(Vérifiés par inspection de `/openapi.json` sur le banc v2, 2026-12-28 ;
le serveur exige l'authentification Basic `opencode:<mot de passe>` et le
répertoire explicite `location.directory`.)

### Voie "legacy" : supprimée en v2

En 1.19.0, un seul POST `/session/{sessionID}/revert` (body `messageID`)
appliquait directement le revert. Cet endpoint n'existe plus en v2 : seule
la voie staged ci-dessous subsiste, ainsi que `/unrevert` legacy absent —
le redo naturel est `clear` avant `commit`.

### Voie "staged / v2", deux temps (retenue)

Un Revert se fait en deux temps : `/stage` (annule rien, affiche le plan) puis
`/commit` (applique vraiment). Un `/clear` avant `commit` annule la mise en
scène, équivalent possible d'un « Redo ».

```
POST /api/session/{sessionID}/revert/stage
  body : { "messageID": "msg_...", "files?": bool }
  réponses : 200 OK + { "data": RevertState } | 400 / 401 / 404 / 500
  description : "Stage or move a reversible session boundary and optionally
                apply its file changes."
```

```
POST /api/session/{sessionID}/revert/clear
  body : (vide)
  réponses : 204 No Content | 400 / 401 / 404 / 500
  description : "Clear staged revert"
```

```
POST /api/session/{sessionID}/revert/commit
  body : (vide)
  réponses : 204 No Content | 400 / 401 / 404
  description : "Commit staged revert"
```

Un seul genre de session ne peut avoir qu'un seul revert staged à la fois
(State unique). Le marqueur de revert en scène est porté par l'état de la
session (`RevertState` ci-dessous).

### Undo / redo express

- `/api/session/{sessionID}/revert/clear` (v2) - annule la mise en scène (pas de commit).
- `/api/session/{sessionID}/revert/commit` (v2) - valide l'opération.

Aucun endpoint `/redo` textuel - la voie de redo naturelle est `commit`.
Aucun `/unrevert` en v2 : une fois commité, le revert suit le parcours
natif d'OpenCode.

## `RevertState` schéma observable

```
{ messageID: "msg_…",
  partID?: "prt_…",
  snapshot: "<snapshot-id>",
  diff?:    "<diff-…>",
  files?:   [FileDiff] }
```

## Événements SSE

Noms observés dans le schéma OpenAPI 1.19 (à revalider en v2) :

- `session.next.revert.staged`
- `session.next.revert.committed`
- `session.next.revert.cleared`
- `sync.session.next.revert.committed.1`

Sayrhazi ne consomme pas ces événements : après `stage`/`clear`/`commit`,
le front recharge la discussion (les messages masqués sont exclus par la
requête messages). Aucun événement de revert n'a été observé dans les
captures v2 (`tests/fixtures/events-v2/`).

## Décisions prises (2026-12-28, migration v2)

### Deux architectures possibles

Voie one-step (legacy) : supprimée en v2, abandonnée.

Voie staged (**retenue et implémentée**) :

- Sayrhazi appelle `/stage` pour détecter la cible et demander à OpenCode
  l'aperçu du Revert, via le `RevertState` retourné.
- Dit « Valider » → Sayrhazi appelle `/commit` (ou abandonne via `/clear`).
- Mieux adapté à la « Redo »/undo d'un revert non validé.

### Questions fermées

1. **Sayrhazi conserve-t-il le vrai `msg_…` OpenCode sur ses messages ?**
   Oui : `message_id` est l'identifiant réel de `session_message` (lu en
   base v2), et chaque part garde son `partID`.
2. **Voie legacy ou staged ?** Staged (seule disponible en v2).
3. **Quand restaurer les fichiers ?** L'option `files: bool` du `/stage`
   demande à OpenCode d'appliquer ou non les changements de fichiers ;
   Sayrhazi expose l'aperçu avant commit pour laisser l'utilisateur
   décider.
4. **Branchement sur les événements de revert ?** Non consommés (voir
   section Événements) : le front recharge après chaque opération.
5. **Sync avec la sidebar** : aucun effet annexe attendu ; le cycle de vie
   des discussions reste porté par le flux adapté.

Reste à valider en conditions réelles : parcours TUI complet sur une vraie
session (aperçu, commit, reprise de conversation).

## Risques identifiés (multi-agent)

Sayrhazi distribue six agents opencode sur le même répertoire et partage la
même base OpenCode. Revert sur un message écrit par agent A peut restaurer
des fichiers touchés entretemps par agent B si un snapshot OpenCode antérieur
a été pris avant que B n'intervienne.

Sayrhazi ne peut pas (et ne doit pas) gérer les conflicts multi-agents
au-delà de ce que fait OpenCode nativement - notamment si deux agents alternent
sur le même fichier dans la même session. Sayrhazi doit documenter la
contrainte : « en cas de travail concurrent, un Revert peut produire un état
partiellement cassé ; le snapshot natif ne sait pas séparer les agents. »

## État d'implémentation

1. Routes Sayrhazi livrées (proxy + pass-through) :
   `/api/chat/session/:id/revert/stage`, `/clear`, `/commit`, via
   `revertStage`/`revertClear`/`revertCommit` du client v2.
2. `message_id` réels repris de la base v2 (`session_message`) ;
   `seq`/`parent_id` dérivés comme avant (parent = dernier message
   utilisateur du tour).
3. En revert, le chargement des messages reste **complet** (frontière et
   messages masqués nécessaires avant de réécrire la saisie).
4. Actions GUI : menu contextuel sur message utilisateur → Copier /
   Revenir à ce message. Confirmation avec mention pertes potentielles.
5. Tests : couverture e2e sur faux serveur v2 (`tests/e2e/server.test.ts`
   couvre stage/commit/clear) ; reste le test réel TUI sur une vraie
   session.

## Historique

- 2026-11-13 - Investigation OpenAPI 1.19.0 (endpoints, schemas, events) consignée.
  Aucun changement Sayrhazi engagé.
- 2026-12-28 - Migration v2 : voie staged retenue et implémentée,
  endpoints revérifiés sur OpenAPI 2.7.0, voie legacy supprimée.
