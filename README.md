# Sayrhazi

<div align="center">

```text
╔═══════════════════════════════════════════════════╗
║                                                   ║
║     ____                   _                 _    ║
║    / ___|  __ _ _   _ _ __| |__   __ _ ____ (_)   ║
║    \___ \ / _` | | | | '__| '_ \ / _` |_  / | |   ║
║     ___) | (_| | |_| | |  | | | | (_| |/ /__| |   ║
║    |____/ \__,_|\__, |_|  |_| |_|\__,_/_____|_|   ║
║                 |___/  v1.0.0 - sayrhazi         ║
║                                                   ║
╚═══════════════════════════════════════════════════╝
```

</div>

**Sayrhazi** est un workflow multi-agents portable pour structurer le développement logiciel, orchestré via [OpenCode](https://opencode.ai). Il peut être installé dans une application, un site web, une API ou tout autre projet technique. Chaque agent a un rôle précis et cloisonné.

### Origine du nom

**Sayrhazi** (prononcé *Sayrazi*, le « h » restant muet) fusionne deux racines :
- **Sayr** (سير), terme arabe désignant le cheminement, le déroulement d'un processus.
- **Hazi**, mot comorien signifiant le travail.

## Vue d'ensemble

```mermaid
flowchart TD
    User["Utilisateur"] <-->|discussion itérative| Nasuya["Nasuya<br/>Discussion & architecture"]
    Nasuya -->|classe scope + contrat| plan[(".opencode/resume/plan.txt")]
    plan -->|scope: frontend| AliF["Ali<br/>Interface frontend"]
    plan -->|scope: backend| BamseB["Bamse<br/>Backend / serveur"]
    plan -->|scope: fullstack| AliFS["Ali<br/>Section frontend d'abord"]
    AliFS -->|section frontend TERMINÉ| BamseFS["Bamse<br/>Section backend ensuite"]
    AliF --> frontend[(".opencode/resume/frontend.txt")]
    BamseB --> backend[(".opencode/resume/backend.txt")]
    AliFS & BamseFS --> fullstack[(".opencode/resume/fullstack.txt")]
    fullstack --> contrôles["Contrôles requis<br/>(Zawadi, Hifadhui, Hadji)"]
    contrôles -->|KO| rework["Rework ciblé<br/>(agent responsable)"]
    contrôles -->|OK global| Hadji["Hadji<br/>Verdict qualité final"]
    Hadji -->|OK| NasuyaA["Nasuya<br/>Archivage idempotent"]
    NasuyaA -->|task_id unique| features[(".opencode/features/<nom>.md")]
```

Tous les agents respectent les règles communes (`AGENTS.md` du projet) : lire `.opencode/sayrhazi.yaml` comme seule source de vérité, ne jamais supposer le nom du projet, se présenter avec nom + type + stack (ouverture ou demande uniquement), répondre en français avec typographie correcte, emojis proscrits dans le travail.

## Les agents

| Agent | Fichier | Rôle | Modèle | Couleur |
|---|---|---|---|---|
| **Nasuya** | `agent/nasuya.md` | Partenaire de réflexion - clarifie le besoin, classe le scope (`frontend`, `backend`, `fullstack`), déclare les contrôles requis et le contrat d'échange. N'implémente et ne review jamais. Archive les features bouclées dans `.opencode/features/`. | `opencode/big-pickle` | `#8B5CF6` |
| **Ali** | `agent/ali.md` | Interface frontend - maquettes, écrans, composants, responsive, thèmes et implémentation frontend. Écrit `frontend.txt` (scope `frontend`) ou sa section de `fullstack.txt` (scope `fullstack`, d'abord, avant Bamse). Possède le frontend : crée et modifie l'interface, jamais le backend ni les règles métier. Auto-évalue son travail (`PROPOSÉ` / `CONFORME`) ; Zawadi seule émet le verdict QA (`VALIDÉ`). | `opencode/big-pickle` (vision) | `#3B82F6` |
| **Bamse** | `agent/bamse.md` | Backend et logique serveur - implémente à partir de `plan.txt`, vérifie, écrit `backend.txt` (scope `backend`) ou sa section de `fullstack.txt` (scope `fullstack`, après Ali seulement). Possède le backend : seul à modifier le serveur, l'API, les données, les migrations et les scripts serveur. | `opencode/big-pickle` | `#22C55E` |
| **Hadji** | `agent/hadji.md` | Reviewer qualité - bugs, régressions, architecture, performance. Rend le verdict qualité final (`VALIDÉ` / `VALIDÉ AVEC RÉSERVES` / `CORRECTIONS NÉCESSAIRES`). **Ne couvre pas la sécurité.** | `opencode/big-pickle` | `#F59E0B` |
| **Hifadhui** | `agent/hifadhui.md` | Spécialiste sécurité - injections, auth/sessions, secrets, dépendances, contrôle d'accès. Son verdict KO bloque la clôture et l'archivage. | `opencode/big-pickle` | `#EF4444` |
| **Zawadi** | `agent/zawadi.md` | Testeuse QA visuelle et fonctionnelle - rendu réel, responsive, modes clair/sombre, parcours. Teste après Ali (frontal) et/ou après Bamse (parcours intégré) selon le plan. Ne déduit jamais un rendu du seul code. | `opencode/big-pickle` (vision) | `#14B8A6` |

Tous en `mode: primary` - on parle à un seul agent à la fois. Flux par scope : `frontend` → Nasuya → Ali → Zawadi (si requis) → Hadji ; `backend` → Nasuya → Bamse → Hifadhui (si requis) → Zawadi (si requis) → Hadji ; `fullstack` → Nasuya → Ali (section frontend) → Bamse (section backend, après Ali TERMINÉ) → contrôles requis → Hadji (verdict final) → archivage par Nasuya après OK global. Hifadhui sur les zones à risque. Les noms d'affichage sont modifiables par projet via `agents:` dans `sayrhazi.yaml` (fichiers et rôles stables).

## Routage des agents

Un livrable appelle son contrôleur ; une anomalie passe par une seule porte, Nasuya.

| Événement | Condition | Agent appelé | Suite |
|---|---|---|---|
| Ali termine le frontend | `frontend_qa: avant_backend` et interface testable | Zawadi (`visual_qa`) | Bamse attend un verdict QA accepté (`VALIDÉ` ou `VALIDÉ AVEC RÉSERVES`) |
| Ali termine le frontend | QA reportée (`apres_integration`) ou `non_requise` | personne | La QA n'est jamais comptée comme réussie |
| Bamse termine le backend | - | Hadji (`review`) | Verdict qualité |
| Bamse termine le backend | audit sécurité requis | Hifadhui (`security`) | Verdict sécurité |
| Bamse termine le backend | QA intégrée requise et parcours observable modifié | Zawadi (`visual_qa`) | Verdict intégré |
| Verdict non conforme (`CORRECTIONS NÉCESSAIRES`, `À COMPLÉTER`) | plan sans décision fraîche | Nasuya (triage) | Consigne `next_agents` + `controls_to_replay` dans `plan.txt` |
| Décision de reprise consignée | plan plus récent que le verdict | Ali ou Bamse (décidé) | Correction ciblée, puis contrôles affectés rejoués |
| `qa.txt À COMPLÉTER` | - | Nasuya | Termine le contrôle ou maintient l'étape bloquée |
| Contrôles requis acceptés | réserves non bloquantes consignées | clôture | Archivage par Nasuya |

Règles : le `next_agents` d'un rapport de contrôle est une **suggestion** - seul le plan route. Un point de checklist obligatoire `KO` fait compter un `TERMINÉ` comme `BLOQUÉ`. Après une correction, seuls les contrôles affectés sont rejoués. Un `VALIDÉ AVEC RÉSERVES` n'est accepté à la clôture que sur décision explicite de Nasuya. Détail : `docs/automation.md` et `docs/reports.md`.

## Les fichiers de suivi

### État courant (`.opencode/resume/`)

Chaque fichier est **remplacé** à chaque passage - il ne contient que le dernier état, pour rester rapide à lire.

| Fichier | Écrit par | Lu par |
|---|---|---|
| `plan.txt` | Nasuya | Bamse, Ali |
| `frontend.txt` | Ali | Hadji, Zawadi |
| `backend.txt` | Bamse | Hadji, Hifadhui, Zawadi |
| `review.txt` | Hadji | Bamse (si corrections), Zawadi |
| `security.txt` | Hifadhui | Bamse (si corrections) |
| `qa.txt` | Zawadi | Bamse (si corrections signalées) |
| `frontend.txt` | Ali | Hadji, Zawadi |
| `backend.txt` | Bamse | Hadji, Hifadhui, Zawadi |
| `fullstack.txt` | Ali (section frontend), Bamse (section backend) | Hadji, Hifadhui, Zawadi |

Chaque rapport contient : date système réelle, projet, tâche (`task_id:` stable, ex. `FEATURE-001`), auteur (`agent:`, rôle stable), horodatage (`completed_at:`, ISO 8601), résumé (`summary:`), `status:`, vérifications, problèmes classés `CRITIQUE / HAUTE / MOYENNE / FAIBLE`, limites, suite et verdict du rôle (`TERMINÉ` = achèvement, `VALIDÉ` = verdict). Aucun secret dans les rapports. Référence : `docs/reports.md`, validateur : `engine/reports/report.ts`.

### Historique (`.opencode/history/`)

Avant de remplacer son fichier `resume/`, chaque agent archive l'ancien contenu ici : `build-log.md`, `design-log.md`, `review-log.md`, `security-log.md`, `qa-log.md`, `frontend-log.md`, `backend-log.md`. `plan.txt` reste cumulatif jusqu'à l'archivage explicite d'une feature dans `.opencode/features/<nom>.md`. L'artefact `fullstack.txt` est archivé dans `history/fullstack-log.md` (une entrée cumulative par `task_id`, après OK global uniquement).


## Comment ça se déroule concrètement

1. **Discussion** - avec Nasuya. Il classe la tâche par scope (`frontend`, `backend` ou `fullstack`), déclare les contrôles requis et le contrat d'échange dans `plan.txt` (`À IMPLÉMENTER`, `INFORMATIF`, puis `VALIDÉ` quand la décision est prise), uniquement après confirmation explicite.
2. **Implémentation** - scope `frontend` : Ali écrit `frontend.txt` (`EN COURS`, `TERMINÉ` ou `BLOQUÉ`). Scope `backend` : Bamse écrit `backend.txt`. Scope `fullstack` : Ali écrit sa section de `fullstack.txt` **d'abord**, puis Bamse écrit sa section de `fullstack.txt` uniquement quand la section frontend est `TERMINÉ`.
3. **Vérifications** - selon les contrôles déclarés dans le plan : Zawadi (QA frontend après Ali, QA intégré après Bamse si requis), Hifadhui (audit sécurité si requis), Hadji (review qualité globale).
4. **Review qualité** - Hadji lit le rapport d'implémentation (`frontend.txt`, `backend.txt` ou `fullstack.txt` selon le scope), inspecte le code, écrit `review.txt` (`VALIDÉ`, `VALIDÉ AVEC RÉSERVES` ou `CORRECTIONS NÉCESSAIRES`). Déclenchable auto via le moteur du watcher (`runtimes/opencode/watcher/engine.ts`).
6. **Rework** - si un contrôle est KO, la correction revient à l'agent responsable (Ali pour le frontend, Bamse pour le backend, Nasuya pour le contrat d'échange). Les contrôles affectés sont rejoués.
7. **Archivage** - lorsque tous les contrôles requis sont OK et que Hadji a rendu son verdict final OK, Nasuya archive l'artefact complet dans `history/fullstack-log.md` (scope `fullstack`) ou dans l'historique correspondant (scopes simples). L'archivage est idempotent (clé : `task_id`).
8. **Terminé** - la tâche est clôturée et l'artefact courant peut être réinitialisé uniquement après vérification que l'archive est complète.

## Docker est-il nécessaire ?

**Non, pas par défaut.** Le fichier `.opencode/sayrhazi.yaml` est uniquement un fichier de configuration : nom, stack, commandes, exigences qualité. Un YAML ne lance aucun conteneur.

Docker devient utile uniquement si le projet applicatif l'exige (PostgreSQL, Redis, environnement reproductible...). Dans ce cas, Docker appartient au projet applicatif, pas au noyau Sayrhazi.

## Architecture

Sayrhazi est séparé du code de chaque projet :

```text
Sayrhazi/      # noyau : core, runtimes/opencode, engine, cli, tests, docs
MonProjet/     # projet : code + .opencode/ + AGENTS.md
```

Chaque projet possède sa propre copie de `.opencode/agent/` (`sayrhazi.yaml`, `workflow.yaml`, `opencode.json`, `resume/`, `history/`, `features/`, `state/` local à ignorer par git). Le runtime (watcher, serveur, dashboard) est servi depuis le noyau Sayrhazi installé. `.opencode/workflow.yaml` décrit le parcours déclaratif (étapes `build-back`, `build-front`, `qa_frontend`, `review`, `security`, `visual_qa`, `rework`, `rework_qa`, `rework_front` ; déclencheurs et conditions) : la construction reste orchestrée par l'humain, les transitions de review, sécurité, QA et reprise sont automatiques. Les rapports et historiques ne sont jamais partagés entre projets. Les agents ne supposent jamais le nom du projet : ils lisent `.opencode/sayrhazi.yaml`.

Par défaut, `opencode.json` (serveurs sous `mcp.servers`, permissions au format natif `permissions` d'OpenCode v2) demande `question` et `external_directory` en mode `ask` (modals natives d'OpenCode) ; `sayrhazi update` ajoute les règles manquantes et convertit l'ancien objet `permission` au format natif (sans écraser vos valeurs), puis crée `opencode.json` selon le template du noyau.

## Installation dans un projet

Prérequis : Node.js ≥ 24 et OpenCode v2 (dernière version publiée `2.x.x`) pour la ligne 1.0 ; la ligne publiée reste la 0.21.x (Python ≥ 3.10) tant que la 1.0.0 n'est pas publiée — voir `docs/opencode-v2-migration-plan.md`.

```powershell
npm install -g sayrhazi
```

Puis, depuis n'importe quel projet :

```powershell
sayrhazi .
```

L'installation globale place le binaire `sayrhazi` (ou `sayrhazi.cmd` sous Windows) dans le `PATH` de npm. Aucun script de profil n'est à sourcer : les commandes `sayrhazi info`, `sayrhazi check`, `sayrhazi tunda`, `sayrhazi update`, `sayrhazi remove` et `sayrhazi --version` fonctionnent immédiatement.

Sans npm, depuis un clone du dépôt (`https://github.com/lawibrahim/sayrhazi.git`) :

```powershell
& "<clone>\runtimes\opencode\scripts\Install-Sayrhazi.ps1" -ProjectPath "."
```

Le script ne supprime ni ne remplace rapports, historiques, décisions ou configuration existants. Après installation, compléter `.opencode/sayrhazi.yaml`, renseigner les règles locales (`AGENTS.md` §4), puis vérifier avec `sayrhazi tunda`.

Le dashboard **web** s'ouvre sur `http://localhost:8363` via `sayrhazi server` : état du workflow, rapports d'agents détaillés, conversations avec les agents (création/suppression de discussions, titre renommé automatiquement par OpenCode, streaming token par token).

## Commandes

Les crochets indiquent un argument optionnel : sans argument, la commande vise le dossier courant. Toutes s'invoquent comme `sayrhazi <commande>` et ne dépendent d'aucun profil de terminal.

| Commande | Usage | Effet |
|---|---|---|
| `sayrhazi [chemin]` | installe + contrôle | Agents recopiés, config créée si absente, état préservé |
| `sayrhazi check [chemin]` | diagnostic rapide | Vérifie que Sayrhazi est initialisé dans le projet (agents, dossiers, config) |
| `sayrhazi tunda [chemin]` | diagnostic détaillé | Checklist : structure, 6 agents, 0 `A_COMPLETER`, schéma, contrats des rapports + `workflow.yaml` (signalés, jamais bloquants), version vs noyau (exit 0/1/2) |
| `sayrhazi update [chemin]` | mise à jour | Agents recopiés, migration douce + backup (sayrhazi.yaml et opencode.json), nettoyage de l'ancien runtime copié, version alignée, check relancé |
| `sayrhazi upgrade` | mise à jour noyau | Met à jour le noyau Sayrhazi installé via npm (machine), puis aligner les projets avec `sayrhazi update` |
| `sayrhazi info [chemin]` | renseigne | Banner + versions noyau/installé, agents présents, rapports (lecture seule) |
| `sayrhazi remove [chemin] [--yes]` | retire prudemment | Simulation puis confirmation ; fichiers noyau seuls, jamais config/rapports/historique |
| `sayrhazi server [--port N] [--root chemin]` | dashboard web | Lance le serveur depuis le noyau installé : http://localhost:8363 par défaut (dashboard + conversations avec les agents) |
| `sayrhazi skills [--action list/info/enable/disable] [--id <skill>]` | skills | Catalogue, résolution et activation des skills du projet (`docs/skills.md`) |
| `sayrhazi --version` | version | Affiche la version du noyau |

## Zawadi et Playwright (optionnel)

Zawadi peut piloter un vrai navigateur via un serveur MCP Playwright :

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "playwright": {
      "type": "local",
      "command": ["npx", "-y", "@playwright/mcp@latest"],
      "enabled": true
    }
  },
  "permissions": [
    { "action": "playwright_*", "effect": "deny" }
  ]
}
```

Le `deny` global empêche les autres agents d'y accéder ; seuls `ali.md` (observation) et `zawadi.md` (tests) ont `playwright_*: allow`. Sans navigateur ni captures, Zawadi rend le verdict `À COMPLÉTER` au lieu d'inventer un rendu.

## Automatisation

Le cœur fonctionne manuellement ; le moteur du watcher (TypeScript, `runtimes/opencode/watcher/engine.ts`, dans le noyau installé et piloté par le dashboard) est piloté par `.opencode/workflow.yaml` : chaque étape `auto: true` déclenche l'agent du rôle si rapport, statut, condition et sortie le permettent (`review` toujours, `security`/`visual_qa` si requis, `rework` et `rework_qa` vers Bamse, `rework_front` vers Ali sur corrections d'interface ; la conception d'Ali reste manuelle). Pour le scope `fullstack`, Bamse ne démarre que quand la section frontend d'Ali est `TERMINÉ`. Les étapes éligibles ensemble partent en parallèle (bornées par `max_parallel_agents`), convergence journalisée, échec isolé. Les serveurs (`yarn dev`) vivent hors des agents via le module services du noyau (`start/stop/status/logs`) : les agents utilisent l'URL sans jamais la gérer. `tunda` affiche les agents requis par la configuration. Le reste du flux est prescrit par scope mais orchestré par l'humain. Il refuse les rapports incomplets (contrat `task_id` + `agent` + `status` + `completed_at`, voir `docs/reports.md`), empêche les doubles déclenchements et applique un timeout. `tunda` signale les rapports non conformes sans bloquer. Les retours automatiques existent pour les corrections ; l'acceptation finale reste humaine.

Limites connues : permissions en mode headless, fichiers créés hors projet (Bamse doit travailler dans le projet), sessions longues interrompues.

## Étendre le système

Pour ajouter un agent : créer `core/agents/<nom>/{agent.yaml,instructions.md,contract.yaml}` (sans nom de projet en dur), régénérer avec `yarn build && node dist/engine/agents/renderer.js` (vérifier avec `--check`), lui donner son fichier `resume/` + journal `history/`, ne lui faire lire que le nécessaire, mettre à jour engine/cli/validateurs, docs, templates et `CHANGELOG.md`.

## Versionnement

Le noyau est versionné séparément des projets (voir `CHANGELOG.md`, tags `v0.x.y`). Pendant le développement, les modifications s'accumulent sous `## Unreleased` sans changer la version ; la version n'est incrémentée qu'au moment de publier (`## Unreleased` renommé en `## X.Y.Z - AAAA-MM-JJ`, puis `yarn build && node dist/engine/version/bump-version.js`). Après modification des agents ou templates, déployer la nouvelle copie projet par projet (`Sayrhazi .` met à jour agents et watcher sans écraser la config).

## Intégration continue

`.github/workflows/tests.yml` s'exécute sur chaque pull request et sur `main` :

- **Ubuntu et Windows** : tests du noyau compilés (`yarn test` : compilation `tsc` + `node --test`), puis suite e2e rejouée deux fois (reproductibilité) ;
- **Ubuntu** : tests d'intégration et CLI, simulation front-end, cohérence `renderer`/versions, `npm pack --dry-run` (sans publication).

Un test en échec fait échouer le job ; ce workflow ne publie rien.
