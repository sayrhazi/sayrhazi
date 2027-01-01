# Sessions OpenCode du watcher — contrat actuel

OpenCode est l'unique autorité sur les métriques du contexte. Sayrhazi ne
calcule, ne reconstruit et ne déduit aucune métrique déjà fournie par
OpenCode. Sayrhazi consomme exclusivement les données exposées par OpenCode
pour appliquer sa propre politique de rotation des sessions.

Si OpenCode ne fournit pas une donnée, Sayrhazi ne l'invente pas : il signale
que l'information est indisponible et applique une politique de sécurité
définie (rotation conservatrice), plutôt que de prendre une décision sur une
valeur estimée.

## Séparation des responsabilités

| Élément | Responsabilité |
|---|---|
| OpenCode | Fournir l'utilisation réelle du contexte (tokens, limites, usage %, compaction, sessions) |
| Sayrhazi | Définir sa propre politique de rotation (seuil configurable) |
| watcher (`runtimes/opencode/watcher/engine.ts`) | Décider quand créer une nouvelle session et l'exécuter |

## Ce que Sayrhazi ne doit surtout pas faire

- Recalculer les tokens utilisés.
- Recalculer la fenêtre contextuelle.
- Déduire la limite du modèle.
- Estimer le pourcentage d'utilisation.
- Reproduire la logique de compaction d'OpenCode.
- Inventer une interprétation des données internes du modèle.

Même si ces calculs semblent simples, ils risquent de diverger de ceux
d'OpenCode.

## Ce que Sayrhazi doit faire

OpenCode expose les données natives (tokens, limites, usage %, compaction,
sessions). Sayrhazi les consomme via les fonctions du module partagé
`runtimes/opencode/shared/opencode-db.ts` (lecture seule de la base v2 :
`session_v2`, `session_message`, `session_part`) :

- `lastAssistantMessage` — dernier message assistant avec tokens
- `messageContextTokens` — calcul `input + output + reasoning + cache.read + cache.write`
  (miroir exact de la formule d'OpenCode, consommation et non invention)
- `loadModelLimits` (`engine/config/models.ts`) — fenêtre de contexte depuis le registre `models.yaml`
  (config statique Sayrhazi, pas une métrique OpenCode)

Sayrhazi compare le résultat au seuil configurable et décide de la rotation.
Le moteur du watcher (`watcher/engine.ts`, décision dans
`watcher/session-store.ts`) exécute la décision.

## Stratégie de rotation

Seuil initial : 85 % (configurable via `session.max_usage` dans
`sayrhazi.yaml`). Deux mécanismes indépendants, l'un ou l'autre déclenche
la rotation :

1. Primaire : `time_compacting` change chez OpenCode → nouvelle session
   (compaction détectée, le contexte a été résumé).
2. Secondaire : usage ≥ 85 % → nouvelle session (sécurité, avant que la
   compaction n'intervienne).

La compaction d'OpenCode est une information secondaire, non une condition
nécessaire à la rotation. Sayrhazi n'attend pas la compaction d'OpenCode pour
tourner.

## Règle effective de réutilisation

- Une session par (tâche, agent), réutilisée tant qu'elle ne nécessite pas
  de rotation.
- Première invocation pour un couple (tâche, agent) : ouverture d'une session
  neuve (pas de `--session`).
- Invocations suivantes : réutilisation via `--session <id>` tant que l'usage
  reste sous le seuil et que `time_compacting` n'a pas changé.
- Rotation déclenchée après la fin de l'appel (opencode run est synchrone) :
  le watcher mesure la session à ce moment et marque une rotation en attente
  si nécessaire ; la prochaine invocation démarre alors une nouvelle session.
- Un autre agent ou une autre tâche ne récupère jamais cette session.
- Si les métriques OpenCode sont indisponibles (base inaccessible, fonctions
  de lecture absentes ou calcul renvoyant `pct=None`), rotation conservatrice :
  ouverture d'une nouvelle session.

## Gestion de l'agent en cours de travail

La rotation ne se décide jamais pendant l'exécution (l'agent est synchrone
via `opencode run`), mais après que l'agent a terminé. Deux conditions
cumulatives :

1. L'agent doit avoir terminé (pas dans le registre des appels en cours
   `running-calls.json`, pas de session active chez OpenCode via
   `GET /api/session/active`).
2. ET le dernier message assistant montre ≥ 85 % OU `time_compacting` a
   changé depuis la dernière vérification.

Si l'agent est encore en cours → on ne touche à rien, même si l'usage dépasse
85 %. On attend qu'il finisse, puis on vérifie.

## Fichier `watcher-state.yaml`

`.opencode/state/watcher-state.yaml` — état des sessions réutilisées par le
watcher (interne, ignoré par git). Réinitialisé automatiquement quand la
tâche change.

```yaml
watcher:
  task_id: "FEATURE-008"
  sessions:
    nasuya:
      session_id: "ses_..."
      created_at: "2026-11-14T17:30:12+01:00"
      last_usage_pct: "42 %"
      last_checked: "2026-11-14T17:32:05+01:00"
      rotation_pending: false
```

Champ `rotation_pending` : après la fin de l'appel, si l'usage atteint le seuil
ou si les métriques sont indisponibles, on marque `rotation_pending: true`
sans interrompre l'appel (opencode run est synchrone). La prochaine
invocation utilise alors une nouvelle session et remet `rotation_pending: false`
avec le nouvel `session_id`.

## Ce qui ne change pas

Le dashboard, les rapports, les métriques, le principe « mémoire dans les
rapports » — tout reste comme maintenant. Le fichier n'est qu'un pointeur
« dernière session connue par agent ».

## Statut

Implémenté et validé (0.17.0, porté en TypeScript pendant la migration v2).
Le moteur du watcher réutilise `--session` par (tâche, agent) avec rotation
sur `session.max_usage` (défaut 85 %) ou changement de `time_compacting` ;
état dans `.opencode/state/watcher-state.yaml`, appels en cours dans
`running-calls.json`.
