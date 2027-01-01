# Chat du dashboard : streaming en direct

## Objetif

Afficher la réponse de l'agent **token par token** dans le chat du dashboard
(`http://localhost:8363/chat`), comme le fait la TUI OpenCode.

Ce document décrit l'état actuel du chat (ce qui fonctionne, ce qui ne
fonctionne pas encore) et le plan d'implémentation du streaming. Il est
volontairement ancré sur des faits vérifiés, pas sur des suppositions.

> Mis à jour le 2026-12-28 pendant la migration OpenCode v2
> (plan : `docs/opencode-v2-migration-plan.md`) : faits revérifiés sur
> OpenCode **2.7.0** (captures réelles dans `tests/fixtures/events-v2/`,
> OpenAPI relu via `GET /openapi.json`), implémentation côté
> serveur en TypeScript (`runtimes/opencode/server/sse-adapter.ts`,
> `opencode-client.ts`). Les sections datées 1.19 ci-dessous sont
> conservées comme historique du diagnostic, l'état actuel fait foi.

## État actuel

| Besoin | État | Comment |
|---|---|---|
| Créer une discussion | fait | `POST /api/chat/session` → `POST /api/session` avec `location.directory` explicite (v2) |
| Renommage automatique du titre | fait | agent natif `title` d'OpenCode ; titre lu via le flux de cycle de vie (`session.created`/`updated` adaptés) |
| Supprimer une discussion | fait | `DELETE /api/chat/session/:id` → `DELETE /api/session/{id}` pour la session et chacune de ses filles |
| Suivre le cycle de vie des discussions | fait | proxy SSE `GET /api/chat/session/event` → flux unique v2 `GET /api/event`, adapté (`adaptLifecycle`) vers les kinds internes hérités |
| Indicateur « l'agent est en cours de réponse » | fait | fin de tour = `session.execution.succeeded` (aucun `session.idle` émis en v2 dans les captures) + rafraîchissement de la discussion |
| **Affichage token par token** | **fait** | `GET /api/chat/stream?session_id=…` : le backend relie `/api/event`, filtre par session, traduit `session.text.delta` en `{kind:"text_delta", …}` et les événements d'outils (`session.tool.input.started` → `called` → `success`) en `{kind:"part", item}` via `buildToolItem` (`sse-adapter.ts`) ; le front-end remplit le bloc agent en place. `session.execution.succeeded` déclenche le rechargement complet (pied, durée de tour). |
| **Ouverture d'une longue discussion** | **fait** | `GET /api/chat/session/:id/messages?turns=N&before=<rowid>` : 4 tours complets par page, ligne « Afficher les anciens messages » pour charger les pages précédentes, position de lecture conservée. En revert, chargement complet. |

> Implémenté le 2026-11-12, réancré v2 le 2026-12-28. Le flux `/api/chat/stream` est techniquement identique à celui de la TUI (même source `GET /api/event`), la différence porte sur le format émis : Sayrhazi traduit les événements en un format interne stable (`runtimes/opencode/server/sse-adapter.ts`), pas en événements natifs bruts.

## Pagination de la discussion

L'ouverture d'une session ne lit plus tout le fil : `GET
/api/chat/session/:id/messages?turns=4&limit=60` renvoie les 4 derniers tours
complets (un tour commence à un message utilisateur) sans dépasser 60
messages, avec `has_more`, `next_before` et `total`. Le curseur `before` est
le `seq` du plus ancien message déjà chargé (exclu) ; chaque page ne lit les
`session_part` que de ses messages et calcule une séquence globale. La ligne
« ------- Afficher les anciens messages (N restants) ------- » charge la page
précédente en tête, en conservant la position de lecture. Le plafond de 60
messages garantit la pagination même quand un seul tour contient des
centaines de messages.

Une session en revert garde le chargement complet : la frontière et les
messages masqués doivent être connus avant de réécrire la saisie.

Réponse à un message aujourd'hui : le prompt est envoyé en asynchrone
(`POST /api/session/{id}/prompt`, réponse « enqueued » en v2) pendant que le
serveur attend la fin du tour (`POST /api/experimental/session/{id}/wait`) ;
le contenu arrive en direct par le flux SSE (`/api/chat/stream`), et la
discussion est **rechargée d'un bloc** à la fin du tour pour poser le pied
natif (durée de tour).

## Ce qui a changé avec OpenCode v2 (2.7.0, captures réelles)

### 1. Le format des événements

OpenCode v2 émet `{id, type, data: {data: {…}}}` sur un **flux unique**
`GET /api/event` (plus de séparation `/event` vs `/global/event` ; le premier
événement `server.connected` donne l'identifiant du flux). Exemple réel
(`tests/fixtures/events-v2/prompt-basic.json`) :

```json
{"id":"evt_…","type":"session.text.delta",
 "data":{"data":{"sessionID":"ses_…","messageID":"msg_…","partID":"prt_…",
                 "text":"Bonjour"}}}
```

L'adaptateur (`sse-adapter.ts`) déballe l'enveloppe et traduit vers les kinds
internes historiques du dashboard (`busy`, `message`, `text_delta`, `part`,
`idle`, `retry`, `error`, `permission_asked`, `form_*`) : le front n'a pas
eu à changer.

### 2. Fin de tour et statut

Dans les captures v2, **aucun** `session.idle` ni `session.status` n'est
émis : la fin de tour est `session.execution.succeeded` (échec :
`session.execution.failed`), le début `session.execution.started`. Le
statut courant se lit par `GET /api/session/active`. Le retry interne
apparaît sous la forme `session.retrying` (lue défensivement par
l'adaptateur).

> Historique 1.19 : le diagnostic initial (format `{id, type, properties}`,
> événements `message.part.delta`/`message.part.updated` sur `/event`
> distinct de `/global/event`) est reproduit dans l'historique Git ; il ne
> décrit plus le contrat actuel.

## Les événements natifs à consommer (v2)

Extraits de l'OpenAPI du serveur local (`GET /openapi.json`, 175 paths ;
capture locale gitignorée `tests/fixtures/openapi-v2.json`) et des captures
réelles.

| Événement | Charge utile (`data`) | Usage |
|---|---|---|
| `session.text.delta` | `{messageID, partID, text}` | **le token** |
| `session.text.started` / `session.text.ended` | `{messageID, partID}` | ouverture/fermeture d'un part texte |
| `session.tool.input.started` / `.input.ended` | `{messageID, partID, callID, tool, input}` | saisie de l'appel d'outil |
| `session.tool.called` | `{messageID, partID, callID, tool, input}` | l'outil démarre |
| `session.tool.success` / `session.tool.progress` / `session.tool.failed` | `{…, output?, metadata?}` | l'outil se termine / progresse |
| `session.created` / `session.updated` | `{sessionID, …}` | cycle de vie d'une discussion (déjà utilisé) |
| `session.execution.started` | `{sessionID, messageID}` | début de tour |
| `session.execution.succeeded` | `{sessionID, messageID}` | **fin de tour** : l'agent a fini |
| `session.execution.failed` | `{sessionID, messageID, error}` | erreur définitive du tour |
| `session.retrying` | `{sessionID, attempt, error, next}` | retry interne (forme défensive dans l'adaptateur) |
| `permission.asked` / `permission.replied` | `{…, action/permission}` | demandes de permission (voir section dédiée) |

Le flux `/api/event` est **global** (pas par session) : le relais filtre par
session avant d'émettre, sinon le dashboard reçoit le bruit des autres
sessions du projet.

## La structure des parts (v2)

Un part est une ligne de la table `session_part` (colonne `data`, JSON) de la
base OpenCode v2, ordonnée par `ordinal` dans sa session.

| `type` | Contenu |
|---|---|
| `text` | `text` : le texte de la réponse |
| `reasoning` | `text` : le raisonnement (« Thought » de la TUI) |
| `tool` | `state` = `{status: pending\|running\|completed\|error, input, output, metadata, time{start,end}, error}` (forme v2 : `input`/`output` imbriqués) |
| `step-start` / `step-finish` | marqueurs d'étape, à ignorer |
| `file` | pièce jointe |
| `retry` | RetryPart : `attempt`, `time`, `error` (name/data) — relayée pour le bandeau d'erreur transitoire |

C'est **exactement** la structure que le backend convertit déjà en `items`
(`kind: reasoning` / `text` / `tool`) quand il relit une session
(`transformStoredMessages` dans `messages-transform.ts`, conversion
partagée avec le flux via `buildToolItem`).

### Les erreurs upstream relayées

Le relais distingue deux cas pour alimenter le bandeau au-dessus du composer :

- **Retry transitoire** (`session.retrying`, ou part `type:"retry"`) :
  `{kind:"retry", sessionID, attempt, message, next}` — `next` est un epoch ms.
  L'agent travaille encore ; le bouton Stop reste actif pour couper la boucle.
  Le bandeau disparaît dès la reprise (premier `part`/`text_delta`).
- **Erreur définitive** (`session.execution.failed`, ou message assistant
  portant `error`) : `{kind:"error", sessionID, name, statusCode,
  message, isRetryable, responseBody}`. Le tour est fini : le bandeau rouge s'affiche
  avec un bouton `(i)` qui ouvre la modale des détails (nom d'erreur, statusCode,
  message, `responseBody` brut en `<pre>`). Le tour est fini : le bouton d'envoi
  redevient immédiatement Envoyer (`↑`), comme la TUI qui rend le prompt - le
  bouton stop n'est conservé que pendant un retry. Persiste jusqu'au prochain message envoyé
  et réapparaît au rechargement de la discussion si le dernier message assistant
  porte `error`.

Piège connu : un `file` part de média texte (`text/markdown`, `text/plain`, ...)
présent n'importe où dans l'historique de la session fait échouer la requête upstream
(`AI_UnsupportedFunctionalityError: 'file part media type ...' functionality not
supported`) sur les modèles qui n'acceptent que texte/image/PDF - même si le message
courant est du texte simple. Sayrhazi envoie donc les contenus texte en `text`
part (seuls image et PDF restent des `file` parts) ; les anciennes sessions qui en
contiennent doivent être revertées ou remplacées.

## Permissions et questions : cycle de vie

Le comportement natif d'OpenCode v2 (capture 2.7.0) sert de référence à
l'interface Sayrhazi.

| Demande | Événements / résolution |
|---|---|
| Permission | `permission.asked` / `permission.replied` ; résolution par `POST /api/session/{id}/permission/{requestID}/reply` (`once` / `always` / `reject`, message de correction optionnel en cas de refus) |
| Question (outil `question`, rendue comme formulaire) | `POST /api/session/{id}/form/{formID}/reply` transmet les réponses et l'agent continue ; le rejet fait échouer l'outil `question`, donc **le tour se termine** |

Les demandes en attente sont relues par session (`permission.list`) et pour
les formulaires après une reconnexion SSE ou un redémarrage du serveur :
c'est la source de vérité. Une session interrompue (bouton stop → v2
`POST /api/session/{id}/interrupt`, abort TUI) termine le tour ; le message
assistant est finalisé et les parties d'outils abandonnées passent en
`error`.

Côté Sayrhazi :

- `session.execution.succeeded` / `session.execution.failed` terminent le tour
  dans l'interface : indicateur « en cours », bouton stop, modal de permission et
  bandeau de question sont retirés, et la partie d'outil `question` encore
  `running` passe en état terminal.
- Une erreur d'interruption (annulation) est silencieuse ; une autre
  erreur affiche le bandeau rouge et rend le bouton Envoyer.
- Au rechargement, le statut d'exécution d'OpenCode (`GET /api/session/active`)
  fait foi : un dernier message incomplet ne suffit plus à rallumer
  l'indicateur après un abort.
- À la reconnexion du flux SSE (serveur redémarré, onglet réveillé), le statut et
  les demandes en attente sont relus pour aligner l'interface sur la TUI.

## Deux architectures possibles

### A - le front-end consomme les événements natifs

Le proxy `/api/chat/session/event` relaie déjà le flux : il suffirait
d'écrire un routeur d'événements v2 en JavaScript (`session.text.delta` →
concaténer le delta dans le nœud du part ; `session.tool.called` → créer ou
remplacer l'item ; `session.execution.succeeded` → retirer l'indicateur),
plus un index `partID → nœud DOM`.

### B - le backend traduit vers un format « dashboard » (retenu, implémenté)

Le backend relaie `/api/event`, filtre sur la session demandée et réémet des
événements internes (`{kind:"text_delta", partID, delta}`,
`{kind:"part", item}`, `{kind:"idle"}`) que le front-end sait déjà
consommer. Implémenté dans `runtimes/opencode/server/sse-adapter.ts`.

**Pourquoi B :** la conversion `part → item` existe déjà côté backend
(`messages-transform.ts` pour la relecture, `buildToolItem` pour le flux).
En A, il faudrait la réécrire en JavaScript et on aurait **deux
implémentations du rendu** susceptibles de diverger : le DOM « live »
(événements) et le DOM « après rechargement » (relecture des parts en base).
En B, les deux passent par le même code de conversion. Le format de
transport reste aussi indépendant des révisions d'OpenCode.

## Implémentation (option B, livrée)

1. **Backend** - conversion d'un part en item factorisée : relecture
   (`messages-transform.ts`) et flux (`buildToolItem` dans
   `sse-adapter.ts`) partagent la même logique.
2. **Backend** - handler SSE `GET /api/chat/stream?session_id=…` : s'abonne
   à `GET /api/event` via le client (`subscribeEvents`), filtre sur la
   session et ne relaie que les événements utiles.
3. **Backend** - les deltas `session.text.delta` sont relayés tels quels
   (`{kind:"text_delta"}`), les outils passent par les événements
   `session.tool.*` convertis en items complets.
4. **Front-end** - un `EventSource` sur `/api/chat/stream`, un handler qui
   **remplace** l'item correspondant (jamais d'ajout), et à
   `session.execution.succeeded` (kind `idle`), le rechargement pose le
   footer avec la **durée de tour** (sélection portée dans
   `selectAssistantFooters`).
5. **Nettoyage** - l'adaptateur est le seul moteur d'événements côté
   serveur ; le front consomme uniquement les kinds internes.

## Pièges à anticiper

- **Coût du markdown** : re-parser le markdown à chaque token est coûteux →
  debounce (`requestAnimationFrame` ou ~100 ms) et ne re-parser que le bloc
  concerné.
- **Idempotence** : à la reconnexion SSE, OpenCode rejoue l'état → les mises à
  jour doivent être des **remplacements** par `partID`, pas des ajouts.
- **Outils** : un même part passe par `pending` → `running` → `completed` (et
  parfois `error`) ; `state.output` peut arriver après coup. Sans remplacement,
  la liste des outils grossit à chaque mise à jour.
- **Raisonnement** : les parts `reasoning` arrivent eux aussi en deltas.
- **Défilement** : ne pas forcer le scroll si l'utilisateur est remonté.
- **Charge** : `/api/event` est un flux global ; le relais doit rester filtré.
- **Reprise** : en cas de reconnexion, repartir d'un instantané - l'endpoint
  `GET /api/chat/session/:id/messages` existe déjà et fait foi.

## Granularité : deux niveaux possibles

- **(i) token par token strict** : on consomme `session.text.delta` et on
  n'affiche que le delta. C'est ce que fait la TUI. (**Retenu.**)
- **(ii) rafraîchissement simple** : on renvoie le texte complet à chaque
  événement de part (c'est déjà ce que produit le rechargement, mais en
  direct). Beaucoup moins risqué, et l'essentiel du confort.

## Tests

- rejeu des captures réelles : `tests/unit/sse-adapter.test.ts` rejoue
  `tests/fixtures/events-v2/prompt-basic.json` et `prompt-tool.json`
  (busy → message → deltas → part → idle, outil pending → running →
  completed) ;
- simulation front-end (Node, sans dépendance) :
  `tests/chat_frontend_sim.cjs` — le texte apparaît progressivement, un
  outil ne duplique pas, le footer est posé une fois ;
- bout en bout contre le faux serveur v2 (`tests/e2e/`) : prompt → le texte
  arrive en plusieurs fragments dans l'ordre, `session.execution.succeeded`
  termine le tour ;
- non-régression : le DOM « live » et le DOM « rechargé » sont identiques ;
  le watcher, les six agents, les rapports et l'historique ne bougent pas.

## Comment reproduire les faits de ce document

- Spécification locale : `GET /openapi.json` sur un serveur OpenCode v2
  renvoie l'OpenAPI 3.1 (175 paths en 2.7.0) ; la capture complète
  (`tests/fixtures/openapi-v2.json`) est locale et gitignorée, régénérable
  en une requête. Les paths utiles : `/api/session`,
  `/api/session/{id}`, `/api/session/{id}/message`, `/api/session/{id}/prompt`,
  `/api/event`, `/api/session/active`.
- Code natif : le paquet npm `@opencode/cli` (2.7.0) contient le bundle ;
  la sélection de footer reproduit la logique historique ko/To/Mo portée
  depuis l'implémentation Python précédente.
- Base locale : `~/.local/share/opencode/opencode.db` (tables v2
  `session_v2`, `session_message`, `session_part` ; schéma capturé dans
  `tests/fixtures/opencode-db-schema-v2.sql`).

## Fichiers concernés

- `runtimes/opencode/server/sse-adapter.ts` (adaptation v2 → kinds internes, conversion d'outils)
- `runtimes/opencode/server/opencode-client.ts` (transport SSE via `@opencode/client`)
- `runtimes/opencode/server/messages-transform.ts` (relecture des messages, sélection de footer)
- `runtimes/opencode/scripts/static/sayrhazi-server.js` (réception, rendu)
- `runtimes/opencode/scripts/static/style.css` (indicateur d'activité)
- `tests/chat_frontend_sim.cjs` (simulation front-end, sans dépendance)
