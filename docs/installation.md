# Installer Sayrhazi

## Prérequis

L'installation nécessite uniquement un projet existant, Git est recommandé, et PowerShell sous Windows ou Bash sous Linux. Sayrhazi ne nécessite pas Docker. Docker n'est ajouté que si le projet applicatif en a besoin.

Depuis la migration 1.0 (en cours, voir `docs/opencode-v2-migration-plan.md`) : **Node.js >= 24** requis (la CLI et le serveur sont compilés en TypeScript puis exécutés par Node), et OpenCode **v2** (dernière version publiée `2.x.x`, par exemple `npm install -g @opencode/cli`). La ligne publiée reste pour l'instant la 0.21.x (Python) tant que la 1.0.0 n'est pas publiée.

## Depuis n'importe quel projet (recommandé)

Via npm (pas de clone requis) :

```powershell
npm install -g sayrhazi
```

Puis, depuis le projet cible :

```powershell
sayrhazi .
```

Depuis un clone du dépôt (`https://github.com/lawibrahim/sayrhazi.git`), le script retrouve sa source tout seul :

```powershell
& "<clone>\runtimes\opencode\scripts\Install-Sayrhazi.ps1" -ProjectPath "."
```

Le dashboard web (`sayrhazi server`) est l'interface principale : état du workflow, rapports d'agents détaillés, création et suppression de discussions (titre renommé automatiquement par OpenCode, synchronisé - sessionID réel), streaming token par token avec indicateurs d'activité, pied de bulle agent (modèle + durée de tour), bouton de copie sous le message utilisateur. Il s'ouvre sur `http://localhost:8363`.

## Référence des commandes `sayrhazi`

Toutes les commandes s'utilisent sous la forme **`sayrhazi <commande>`** - cela
fonctionne **identiquement** sur Windows (PowerShell) et Linux (bash), sans
profil à sourcer.

| Commande | Description | Alias |
|---|---|---|
| `sayrhazi` | Installe Sayrhazi dans le dossier courant (ou chemin donné) | `sayrhazi .` |
| `sayrhazi install` | Installe explicitement | - |
| `sayrhazi check` | Vérifie la configuration du projet (tunda) | `sayrhazi tunda` |
| `sayrhazi tunda` | Alias de `check` | `sayrhazi check` |
| `sayrhazi info` | Affiche version noyau, version projet, agents, rapports | - |
| `sayrhazi update` | Met à jour le projet vers la version noyau | - |
| `sayrhazi remove` | Supprime les fichiers noyau (simulation sans `--yes`) | - |
| `sayrhazi server` | Lance le serveur web (dashboard + watcher, port 8363) | - |
| `sayrhazi --version` | Affiche la version du noyau | - |

**Options communes** :

| Option | Commandes concernées | Effet |
|---|---|---|
| `--project <chemin>` | `check`, `tunda`, `info`, `update`, `remove` | Projet cible (défaut : dossier courant) |
| `--yes` | `remove` | Supprime sans confirmation |
| `--version` | `sayrhazi` | Affiche la version |

**Règle d'or** : utilisez toujours **`sayrhazi <commande>`**. Cela fonctionne
**identiquement sur Windows (PowerShell) et Linux (bash)**, sans profil à
sourcer. Le binaire `sayrhazi` n'a aucune dépendance au profil de terminal.

## Machine de développement du noyau vs machines npm

Sur la machine où le noyau est développé (`SAYRHAZI_HOME` défini et
`<dépôt>\bin` en tête du PATH), le **dépôt est canonique** : `sayrhazi`
exécute le noyau du dépôt en PowerShell (fonction de profil) comme en CMD
(`bin\sayrhazi.cmd`) — `--version` affiche donc la version du dépôt. Sans
`SAYRHAZI_HOME`, repli sur le shim npm installé.

`sayrhazi upgrade` ne confond jamais les deux : il lit la version du
**package npm installé** (`npm root -g`) et la dernière version du
**registre npm**, et ne propose rien si l'installé est déjà à jour (aucun
downgrade vers une version inférieure au dépôt).

Sur une autre machine, `sayrhazi` est le package npm publié : `sayrhazi
upgrade` pour le noyau, puis `sayrhazi update` par projet.

Règle de bac à sable : un projet dédié (ex. `Task`) suit le canal dépôt
pendant le développement ; les autres projets suivent le canal npm publié.
Ne pas alterner les canaux sur un même projet : un noyau plus ancien ne doit
pas réécrire des fiches produites par un noyau plus récent.

## Dashboard web

Le dashboard web (serveur unifié TypeScript du noyau, `runtimes/opencode/server/`, compilé dans `dist/`)
s'ouvre sur **`http://localhost:8363`** via `sayrhazi server` (avec `--root <projet>`
si la racine n'est pas détectée). C'est l'interface graphique de Sayrhazi : état
du workflow, rapports des agents, création et suppression de discussions avec les
agents via l'API native OpenCode (renommage automatique du titre, synchronisé -
sessionID réel), streaming token par token avec indicateurs d'activité, pied de
bulle agent (modèle + durée de tour) et bouton de copie sous le message utilisateur.

Le watcher est piloté par les boutons Démarrer/Arrêter du dashboard ; il n'y a
plus de script à lancer manuellement dans `.opencode/`. Les modules TypeScript
du noyau (`engine/`, `runtimes/opencode/shared/`) sont partagés par le dashboard
web (et les tests) pour tout ce qui concerne les données coordination, rapports
et métriques OpenCode ; la lecture de la base v2 passe par `node:sqlite` natif,
sans dépendance externe.

Pour recharger proprement après mise à jour, faire un Ctrl+F5 ; les assets sont
servis avec `Cache-Control: no-store`.


## Depuis le dépôt Sayrhazi

```powershell
cd <clone>
.\runtimes\opencode\scripts\Install-Sayrhazi.ps1 -ProjectPath "C:\chemin\vers\MonProjet"
```

## Linux

Le lanceur npm exécute le code compilé (`dist/`) sous Node.js, identiquement sur Windows et Linux. Une différence avec le PATH système mérite d'être connue, rencontrée à l'usage :

**`yarn add` n'installe pas la commande sur le PATH.** `yarn add` place le binaire dans `./node_modules/.bin`, qui n'est pas dans le PATH : `sayrhazi` reste « commande introuvable ». Seul `npm install -g sayrhazi` installe réellement la commande. De même, `yarn remove -r sayrhazi` est une erreur - `-r` signifie *recursive* et attend des workspaces ; la commande est `yarn remove sayrhazi`.

Rendre le script exécutable puis l'appeler avec la racine du projet :

```bash
chmod +x runtimes/opencode/scripts/install-sayrhazi.sh
./runtimes/opencode/scripts/install-sayrhazi.sh /chemin/vers/MonProjet
```

Sous Linux, seules les commandes du binaire npm sont nécessaires (`sayrhazi`). Elles n'ont pas besoin d'être sourcées dans `~/.bashrc` et ne rencontrent pas de conflit avec les commandes système `info` ou `update`.

## Ce que fait l'installation

Le script crée `.opencode/agent/`, `resume/`, `history/`, `features/`, `state/` et `backup/`, puis copie les six agents génériques et `models.yaml` (fenêtres de contexte connues). Le runtime (watcher, serveur unifié, dashboard web et ses assets statiques) vit désormais dans le noyau Sayrhazi installé et n'est plus copié dans le projet : `sayrhazi server` le lance depuis le noyau avec le projet cible. `.opencode/state/` (`workflow-state.yaml`, vue de coordination) est local à la machine : ajoutez-le au `.gitignore` du projet. Il crée `AGENTS.md`, `sayrhazi.yaml` et `opencode.json` uniquement lorsqu'ils sont absents. Il ne supprime ni ne remplace les rapports, historiques, décisions ou configuration déjà présents. Le dossier personnel OpenCode (`~/.opencode/agent/`) est aussi synchronisé avec les fiches par défaut du noyau (installateurs shell et PowerShell idem) : c'est la configuration globale lue par OpenCode hors projet. Les choix de modèles faits dans un projet restent dans son `.opencode/agent/` et n'écrasent jamais ce dossier global ; les sessions déjà créées gardent leur propre modèle, que la TUI OpenCode et la GUI Sayrhazi suivent.

Le template `opencode.json` du noyau range les serveurs MCP sous `mcp.servers` et les permissions sous `permissions` (tableau natif OpenCode v2 ; Sayrhazi 1.0 ne prend en charge que v2). Il déclare par défaut `question` et `external_directory` en mode `ask` (les modals natives d'OpenCode s'ouvrent pour ces deux actions) et refuse globalement `playwright_*` et `security_*` ; les autres actions (shell, edit, read, grep, webfetch, …) restent à leur valeur par défaut d'OpenCode. En projet existant, `sayrhazi update` ajoute les règles par défaut manquantes (`question`/`external_directory` en `ask`, refus globaux des MCP) et les serveurs MCP du template absents, avec backup et sans écraser les valeurs déjà présentes (un serveur déclaré, même désactivé, reste tel quel) : le bloc serveurs est normalisé sous `mcp.servers` (`enabled: false` devient `disabled: true`, sans perte) et l'ancien objet `permission` est converti au format natif `permissions[]` (renommages `bash`→`shell`, `task`→`subagent`, `write`/`patch`→`edit`, motifs imbriqués dépliés), de façon idempotente.

Les fichiers d'agents sont les fichiers fournis par Sayrhazi et peuvent être actualisés par une future version. Pour un projet existant, effectuer un commit ou une sauvegarde avant toute mise à jour et relire les différences.

## Après installation

Compléter `.opencode/sayrhazi.yaml`, notamment `project.name`, les commandes réelles et les options de QA. Vérifier les règles locales dans `AGENTS.md` (§4), puis lancer le check depuis le projet :

```powershell
sayrhazi tunda
# ou sans alias : sayrhazi check --project .
```

Ouvrir ensuite OpenCode depuis la racine du projet utilisateur, pas depuis le dépôt Sayrhazi.

## Mise à jour (`update sayrhazi`)

Quand le noyau évolue, mettre à jour depuis un projet déjà intégré :

```powershell
sayrhazi update
```

Cela réinstalle les agents (mis à jour avec `-Force`), aligne la configuration, supprime les anciens fichiers runtime/dashboard copiés par les versions précédentes (migration vers le noyau installé), affiche `version projet -> noyau`, signale les fichiers `agent/*.md` inconnus du noyau (suppression manuelle), puis relance le check. Configuration, rapports, historiques, décisions, `models.yaml` et `AGENTS.md` ne sont jamais écrasés. Le runtime (watcher, serveur, dashboard) est désormais servi depuis le noyau installé : mettez d'abord le noyau à jour avec `sayrhazi upgrade` (ou `npm install -g sayrhazi@latest`), puis `sayrhazi update` dans chaque projet.

Migration douce de la config : les clés manquantes du template sont ajoutées à `sayrhazi.yaml` (ex. nouvelle section `agents:`, `database:` legacy migrée vers `database_type/driver/name` avec reprise de l'ancien nom), backup horodaté dans `backup/` (les anciens backups restés dans `history/` ne sont pas déplacés), valeurs existantes et `version:` alignée sur le noyau. Vérifier les valeurs migrées après coup.

## Mise à jour prudente

Ne jamais déplacer l'historique d'un projet sans sauvegarde. Pour une migration, conserver les rapports et décisions, comparer les agents existants avec la version Sayrhazi, puis intégrer les changements par commit identifiable.
