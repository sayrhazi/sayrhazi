# Architecture de Sayrhazi

## Rôle du système

Sayrhazi est un workflow multi-agents portable. Il organise le cycle de développement autour de rôles spécialisés, de rapports courts et d'un historique local au projet. Sayrhazi n'est pas une application métier ni un service métier ; son serveur web (tableaux de bord, conversations) est un outil de travail indépendant, démarré par `sayrhazi server`. Sayrhazi n'impose ni base de données côté projet, ni Docker.

Le noyau est versionné séparément des applications qui l'utilisent. Une application installe une copie locale des agents dans son propre dossier `.opencode/`. Le runtime (watcher, serveur unifié, dashboard web et ses assets) vit dans le noyau Sayrhazi installé et n'est pas copié dans le projet ; `sayrhazi server` le lance depuis le noyau avec le projet cible.

## Deux niveaux

Le dépôt Sayrhazi contient les éléments réutilisables : agents, modèles, schéma, scripts et documentation. Le projet utilisateur contient son code, ses règles locales, sa configuration `sayrhazi.yaml`, ses rapports et son historique.

```text
Sayrhazi/
├── core/           concepts (agents, workflow, schemas, rules, templates)
├── runtimes/       adaptateur opencode (agents .md, templates, scripts)
├── engine/         opérations (installer, checker, updater, renderer, resolver, state, agent_sync)
├── cli/            commandes (install, check, update, remove, info, server)
├── tests/          non-régression stdlib
├── docs/           documentation
├── AGENTS.md       règles de contribution au noyau
├── CHANGELOG.md    versions
└── VERSION         version courante

Projet/
├── AGENTS.md
└── .opencode/
    ├── agent/             6 agents installés
    ├── sayrhazi.yaml      configuration locale
    ├── opencode.json      permissions locales
    ├── workflow.yaml      parcours déclaratif piloté par le watcher
    ├── models.yaml        fenêtres de contexte connues (dashboard)
    ├── .gitignore         entrées OpenCode + Sayrhazi (state/, backup/, pycache)
    ├── resume/
    ├── history/
    ├── features/
    ├── state/             local à la machine (à ignorer par git)
    └── backup/            backups de config (à ignorer par git)
```

Le runtime (watcher, serveur unifié, dashboard web et ses assets) vit dans le
noyau Sayrhazi installé : `sayrhazi server` le lance avec le projet cible.

## Interfaces du projet

* **Dashboard web** (serveur TypeScript du noyau, port **8363**) - état du workflow, rapports d'agents détaillés, conversations avec les agents via l'API native d'OpenCode v2 (création/suppression/renommage automatiques du titre, streaming token par token, indicateurs d'exécution, copie du message utilisateur).
* **Watcher** (`runtimes/opencode/watcher/engine.ts`) - pilote le parcours déclaratif décrit par `workflow.yaml` (déclenchements automatiques selon les rapports produits).

Les rapports des agents, l'historique et la configuration restent dans le projet : le noyau ne lit ni n'écrit ailleurs.

## Rôles

Nasuya clarifie le besoin et consigne les décisions validées. Ali possède le frontend : il maquette l'UI quand la tâche est visuelle et l'implémente, en création comme en modification. Bamse possède le backend : il implémente et vérifie le serveur, l'API, les données et les migrations. Hadji contrôle la qualité générale, sans remplacer l'audit sécurité. Hifadhui examine les risques de sécurité. Zawadi vérifie le comportement réel et l'expérience visuelle lorsqu'un navigateur ou des captures sont disponibles, et seule émet le verdict QA.

Les rôles sont séparés pour éviter l'auto-validation. Les agents de review, sécurité et QA analysent et rapportent ; ils ne modifient pas le code source.

## Projet courant

Le nom du projet n'est jamais codé dans les agents. Il est lu dans `.opencode/sayrhazi.yaml`. Les règles techniques et métier spécifiques restent dans le `AGENTS.md` du projet utilisateur.
