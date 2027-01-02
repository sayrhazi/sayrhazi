## Unreleased

- Allègement de l'installation globale : `chart.js`, `marked`, `dompurify` et `highlight.js` passent en devDependencies (les vendors sont déjà livrés en copie statique) et `js-yaml` est retiré (inutilisé) — seule `@opencode/client` reste requise à l'exécution.
- CI : publication npm réparée (variable du token exposée à l'installation Yarn comme à la publication), CodeQL limité aux langages présents (`actions`, `javascript-typescript` — plus d'analyse Python sans code Python), et deux tests durcis pour les runners Ubuntu/Windows (séparateur PATH simulé, fins de ligne CRLF tolérées dans la parité du renderer).

## 1.0.0 - 2026-12-31

- Migration OpenCode v2 et passage TypeScript : Sayrhazi ne prend en charge qu'OpenCode v2 (dernière `2.x.x`, référence capturée 2.7.0). Le noyau est réécrit en TypeScript compilé par `tsc` vers `dist/` et exécuté par Node >= 24 (plus de Python dans le produit livré) ; Yarn Classic fait foi (`yarn.lock`). Le client passe par `@opencode/client` (auth Basic `opencode:<mot de passe>`, `location.directory` explicite), le flux SSE unique `GET /api/event` est adapté vers les kinds internes du dashboard (`sse-adapter.ts`, fin de tour `session.execution.succeeded`), la base v2 (`session_v2`/`session_message`/`session_part`) est lue en lecture seule via `node:sqlite`, et les permissions `opencode.json` passent au tableau natif `permissions[]` (conversion automatique de l'ancien objet `permission` par `sayrhazi update`). Le revert suit la voie « staged » v2 seule (`stage`/`clear`/`commit`). Les installeurs PowerShell et shell sont autonomes sans Python (`.gitignore` et synchronisation des fiches `~/.opencode/agent` en natif). Plan et historique : `docs/opencode-v2-migration-plan.md`.
- Modèles et questions : le sélecteur de modèle affiche les variantes v2 (ids plutôt que `[object Object]`) et le tooltip Entrées/Raisonnement réels du catalogue ; le choix de modèle (variante comprise) persiste via le modèle de la session ; les questions v2 (`form.created` imbriqué, précédées d'une permission `question`) ouvrent le bandeau avec les vraies options et la réponse est mappée par clé/valeur vers le formulaire ; en fin de tour ou à l'interruption, tous les outils en cours sont soldés (plus de spinner éternel ni de dump JSON de l'outil question).
- Renommage de l'agent architecte en **Nasuya** : dossier `core/agents/`, fiche générée, identifiants, listes de fichiers attendus et noms d'affichage par défaut alignés (rôle `architect` inchangé). Les projets existants conservent le nom configuré dans leur `sayrhazi.yaml` jusqu'à édition manuelle ; l'ancienne fiche `agent/lawibrahim.md` doit être retirée manuellement (signalée par `sayrhazi update`). L'identité GitHub du dépôt est inchangée.
- Fin de tour en direct : le pied de bulle agent (durée, tok/s) se pose dès la fin du tour sans rechargement (réessais si l'état stocké lagge derrière l'événement), et un tour interrompu ajoute « · Interrompu » au pied complet dès la fin.
- Watcher : un triage `rework_qa` déjà produit (plus récent que le verdict QA pour la même tâche) ne relance plus l'architecte, y compris quand le run précédent a été interrompu avant l'enregistrement de la consommation.
- Watcher : il ne démarre plus automatiquement avec `sayrhazi server` (bouton Démarrer du dashboard, comme l'ancien serveur) ; l'arrêt interrompt les appels d'agents en cours et empêche tout lancement ultérieur du tick en cours.
- Dashboard activité : les cartes et graphiques se chargent à nouveau — route `/api/watcher-logs` restaurée (capture des lignes du moteur) et `/api/chat/watcher-calls` renvoie un tableau filtré (PID vivant, âge borné par `call_timeout`) au lieu du fichier brut en double enveloppe qui faisait échouer le chargement de la page.
- Arrêt du serveur : Ctrl+C coupe `sayrhazi server` proprement (y compris pendant le démarrage et avec le dashboard ouvert), le second appui force la sortie, et le lanceur tue l'arbre si l'enfant ne répond plus après 6 s.
- Activité : les graphiques des sessions converties se remplissent à nouveau — l'historique par agent prend ses métriques au dernier assistant exploitable (les lignes terminales `system`/`idle` de la conversion n'ont ni texte ni tokens), l'activité horaire compte aussi l'ancienne table `part`, et les jours `lawibrahim` sont rattachés à Nasuya dans la heatmap.
- Dashboard : les conversations créées avant la migration OpenCode v2 affichent de nouveau leurs bulles agents — la conversion v1→v2 n'a pas copié les parts des anciens messages dans `session_part`, la lecture retombe alors sur l'ancienne table `part` (mêmes formes JSON) pour les assistants sans parts natives.
- Dashboard : les blocs de raisonnement ne tournent plus indéfiniment (durée recalculée depuis les temps de la part en base, drapeau terminé en flux live comme en base) ; l'anneau d'usage du composer affiche de nouveau les tokens et le pourcentage caché (`usage_pct` renvoyé en nombre ; tokens et cache visibles même sans limite de modèle connue).
- Dashboard : les sessions de l'ancien agent `lawibrahim` restent rattachées à Nasuya dans l'activité ; le pied de bulle agent affiche aussi la vitesse de génération (`<X> tok/s`, tokens du tour / durée du tour) et le libellé humain du modèle (« Big Pickle » plutôt que `opencode/big-pickle`) ; en fin de tour, les blocs agents sont resynchronisés sur l'état stocké (plus de spinner d'outil figé).
- Fix Windows : `sayrhazi server` lance OpenCode via son vrai binaire `.exe` (le shim npm `.cmd` n'est pas lançable par `spawn` Node) et échoue proprement avec la marche à suivre si OpenCode est introuvable, au lieu d'un crash `spawn opencode ENOENT`.
- Agents : corrections de cohérence des instructions (Ali ne liste plus un scope `design` inexistant ; Hadji et Zawadi citent le contrat canonique `agent: build-front` ; formulations de Zawadi clarifiées) et section Skills ajoutée aux cinq agents qui n'en avaient pas (Nasuya, Bamse, Hadji, Hifadhui, Zawadi), alignée sur celle d'Ali : lecture des skills actives et checklist machine le cas échéant. Modèles et permissions inchangés.

## 0.21.1 - 2026-12-26

- Configuration OpenCode : les serveurs MCP du template `opencode.json` passent sous `mcp.servers.<nom>` (format V2, accepté par OpenCode V1) et `enabled` disparaît (un serveur est connecté par défaut, `disabled: true` le désactive) - deux avertissements de schéma en moins. L'objet `permission` V1 est conservé : OpenCode V1 refuse les règles `permissions` V2 (« V2 permissions are not supported by OpenCode V1 ») ; le validateur et `sayrhazi update` lisent et complètent les deux formats, sans migration forcée ; l'update propage en plus les serveurs MCP du template absents du projet avec leur refus global et normalise le bloc serveurs sous `mcp.servers` (`enabled` → `disabled`, sans perte), sans jamais écraser une déclaration existante.
- Sécurité : Hifadhui reçoit trois scanners locaux en lecture seule via le MCP `security` (`security_semgrep`, `security_trivy`, `security_gitleaks`) - refus global `security_*: deny` maintenu, chemins confinés au projet, config Semgrep distante refusée, Trivy en `fs` sans image ni réseau, Gitleaks sur l'arbre de travail sans vérification et secrets masqués. `sayrhazi mcp security` sert le serveur (stdio sans écriture parasite), `security_versions` publie les versions des scanners et la fraîcheur de la base Trivy (aucun scan), et `tunda sayrhazi` connaît la permission attendue de Hifadhui. Versions de référence et provenance de la base `trivy-db:2` documentées dans `docs/security-scanners-plan.md` (Trivy 0.77.0, Gitleaks 8.30.1 et Semgrep 1.190.0 validés en conditions réelles ; sur Windows, débloquer le binaire Semgrep téléchargé et écrire les règles sans BOM - voir le plan ; repli WSL optionnel quand le binaire natif est absent ou bloqué par Device Guard, jamais requis ; règles Semgrep par défaut livrées dans le template (`.opencode/security/semgrep.yml`, installées seulement si absentes, jamais écrasées).
- Services : les processus détachés gardent leur référence `Popen` jusqu'à leur fin et `pid_alive` récolte le handle d'un service terminé - plus de `ResourceWarning` « subprocess still running » au démarrage, et l'arrêt n'attend plus un handle resté ouvert chez le parent.
- Tests : les connexions SQLite en mémoire des tests du noyau sont fermées via `addCleanup` - plus de `ResourceWarning` « unclosed database ».
- Dashboard : le pied « Interrompu » est construit avec `textContent` (nœuds créés par `createElement`) au lieu de concaténer les libellés d'agent et de modèle dans `innerHTML` - corrige les trois alertes CodeQL « DOM text reinterpreted as HTML » de `injectInterruptionFooter`.
- Composer : suppression d'un `replace(/\n$/, "\n")` sans effet dans la surbrillance des mentions (alerte CodeQL « Remplacement d'une chaîne par elle-même »).
- CI : `tests.yml` déclare `permissions: {}` au niveau global avec `contents: read` sur le seul job de tests ; les actions de `tests.yml` et `npm-publish.yml` sont épinglées par SHA, avec `persist-credentials: false` sur les checkouts et `package-manager-cache: false` sur les setup-node.
- Outillage : `cooldown.default-days: 7` ajouté aux deux écosystèmes Dependabot.
- Dépendances : highlight.js 11.13.0 et bundle régénéré - les plages de caractères trop larges de la grammaire PowerShell disparaissent ; TOML reste couvert par l'alias `toml` de la grammaire `ini`.

## 0.21.0 - 2026-12-22

- Next agent : l'en-tête précise le contrôle QA en attente (`qa (integrated)`, `qa (visual_qa)`) sans changer le rôle lancé ; consigne ajoutée pour que `next_agents` ne contienne que des rôles stables et que le contrôle aille dans `controls_to_replay`.
- Activité : la heatmap compte les échanges réels par jour et par agent (messages utilisateur agrégés côté serveur sur toutes les sessions, sans nouvelle base), avec repli sur la dernière utilisation des sessions - trois appels du même agent dans une session donnent bien trois activités.
- Chat : la pagination s'applique à toutes les sessions - `limit=60` plafonne chaque page quand un seul tour contient des centaines de messages (sinon la session était encore chargée en entier).
- Activité : les appels du watcher apparaissent en direct - le watcher publie chaque `opencode run` en cours (titre, PID, agent, étape, rapport, modèle) dans un `.opencode/state/running-calls.json` lisible (JSON indenté) avec heartbeat pendant le run, le serveur associe la session par titre exact et /activity la fusionne avec un badge `watcher` (ligne « association… » tant que la session n'est pas retrouvée, alerte si le heartbeat est figé), y compris dans les cartes et graphiques par agent. Aucune exécution n'est modifiée.
- Activité : un agent appelé par le watcher passe actif immédiatement sur sa carte (même avant l'association de session), et le rafraîchissement ne reconstruit plus l'interface à chaque heartbeat.
- Activité : à l'ouverture, l'agent en cours est sélectionné par défaut même s'il a été lancé par le watcher (le run watcher le plus récent compte comme actif), comme pour un appel manuel.
- Activité : chaque bloc chargé en asynchrone (graphiques du projet et de l'agent, sessions de l'agent, aperçu de trace, heatmap) affiche un placeholder `spinner + Chargement en cours…` tant que ses données ne sont pas arrivées, au premier chargement et au changement d'agent ; les rafraîchissements qui ont déjà du contenu ne clignotent pas.
- Outillage du dépôt : configuration de CodeRabbit (revue des PR en français, instructions par dossier), de Dependabot (npm et GitHub Actions lundi/mercredi/vendredi à 06:00 Indian/Comoro, mineures/correctives groupées), workflow zizmor (audit sécurité, permissions minimales, actions épinglées par SHA) et portée de commit ci.
- Sécurité : DOMPurify mis à jour de 3.4.17 à 3.5.2 (contournement de `SAFE_FOR_TEMPLATES` menant à une XSS, CVE-2026-140391 et CVE-2026-144292) et copie vendorée `static/purify.min.js` alignée - plus aucune alerte Dependabot npm.
- Tests : `test_version_partout` tolère le BOM UTF-8 du `CHANGELOG.md`, comme `engine/bump_version.py`.

## 0.20.0 - 2026-12-19

- Services : `stop_service` attend la libération effective du port avant de rendre la main - corrige l'échec intermittent `port_busy` sous Ubuntu en CI.
- Chat : familles d'événements (`data-family`, classes `ev-*`), code inline rendu sans balise `code` (même en streaming : le rôle `assistant` est traité comme `agent`) et styles Markdown alignés sur la TUI.
- Chat : ouverture d'une discussion paginée par tours complets (`?turns=N&before=<rowid>`, avec `has_more`/`next_before`/`total`), chargement des anciens messages avec spinner en conservant la position de lecture ; le mode revert charge la discussion en entier.
- Activité : nouvelle page `/activity` bornée au projet - sessions actives (état, outil courant, durée, contexte, demandes en attente, sous-agents) avec alertes, demandes en attente cliquables, cartes par agent et panneau de détail (KPI, sessions de l'agent, aperçu de trace). Le chat et sa barre latérale restent inchangés.
- Activité : filtres de trace en onglets (`Tout`, `Thinking`, `Tools`, `Errors`, `Requests`, `Text`) et menu d'outils flottant à sélection indépendante (`Bash`, `Edit`, `Read`, `MCP`, `Browser`, `Task`, `Web`, `Plan`, `Autres`), avec un message dédié quand un outil sélectionné n'a rien produit ; filtres mémorisés par agent, sans jamais interrompre le flux.
- Activité : graphiques Chart.js locaux (coût, sessions, tokens et outils par agent, top outils, activité horaire, tokens par type), heatmap des sessions créées sur 14 jours, sélecteur de période (`Tout`/`7 jours`/`Aujourd'hui`) et export CSV/JSON.
- Activité : agrégats horaires et de tokens calculés sur toute la session côté serveur (sans nouvelle base de données), rafraîchissement atomique de l'aperçu, tri des sessions comme dans le chat et sélection de la session inspectée ; les colonnes « Sessions de l'agent » et « Aperçu de trace » ont une hauteur fixe et le bloc heatmap/courbe des largeurs égales.
- Activité : demandes en attente et alertes par session (inactivité, retry, erreur, contexte), « Sessions actives » et « Demandes en attente » côte à côte, vague liquide animée sur les agents actifs (désactivée si `prefers-reduced-motion`).
- Navigation : une seule entrée active à la fois (chat, activité, vue d'ensemble).

## 0.19.1 - 2026-12-16

- CI : correction des deux échecs du workflow `tests` - sous Linux, un processus zombie n'est plus considéré vivant par `services.py` (le parent ne l'a pas encore reaped), ce qui faisait échouer `TestServices.test_cycle_complet` ; sous Windows, `log()` du watcher n'échoue plus sur un caractère non encodable (console cp1252, ex. `?`) en le remplaçant proprement.
- Chat : l'interface suit désormais le cycle de vie natif des permissions et questions d'OpenCode - `session.error`, `session.idle` et `session.status` idle terminent le tour (indicateur et bouton stop retirés, demandes en attente fermées, outil `question` plus jamais bloqué en spinner), une interruption TUI n'est plus silencieusement ignorée, et la reconnexion SSE relit le statut et les demandes en attente. Les réponses permission/question transmettent le répertoire de l'instance et les événements v2 (`permission.v2.*`, `question.v2.*`) sont reconnus. Documenté dans `docs/chat-streaming.md`.
- Chat : les blocs de code des bulles agents ne sont plus doublement encadrés - les wrappers `<pre><code class="language-* hljs">` sont remplacés après coloration par un simple conteneur `.chat-code-block` (contenu coloré conservé) et le style de code inline ne s'applique plus à l'intérieur d'un `<pre>`.
- Chat : les styles Markdown inline suivent la TUI OpenCode - le code inline est vert (rendu sans balise `code` dans les bulles agents, via `.md-code-inline`) et le gras jaune (bulles agents, utilisateur et raisonnement), y compris dans l'aperçu Markdown ligne par ligne.
- Modèles : le catalogue et les noms de modèles sont lus sur l'instance OpenCode du projet (`?directory=…`) ; sans ce paramètre le routage workspace répond 499 et la GUI affichait « OpenCode ne renvoie aucun modèle pour le moment ».
- Modèles : un choix explicite dans le box est désormais celui transmis au prompt - il n'est plus invalidé par la relance de résolution juste avant l'envoi - et le changement de modèle de session est attendu avant l'envoi du message ; le modal des modèles rafraîchit la fiche avant le choix.
- Chat : l'heure affichée dans la bulle utilisateur et les messages système est au format 24 h (`HH:MM`), sans AM/PM.

## 0.19.0 - 2026-12-15

- Hifadhui : en fullstack, il audite la section frontend d'Ali ET la section backend de Bamse, ainsi que leurs interactions, en concentrant l'effort frontend sur les surfaces sensibles ; son rapport liste les surfaces examinées et non couvertes. Son contrat d'entrée n'exige plus `backend.txt` : `backend.txt`/`frontend.txt`/`fullstack.txt` sont optionnels, le scope décide.
- Permissions MCP : `tunda` signale toute permission MCP accordée à un agent non prévu (seuls Ali et Zawadi peuvent recevoir Playwright) et tout refus global absent ; documenté dans `docs/agents.md` et `docs/automation.md`. Nouveau module `engine/permissions.py`.
- CI : workflow GitHub Actions sur pull requests et `main`, matrice Ubuntu + Windows (tests du noyau partout, `TestServices` rejoué deux fois), suites complètes, simulation front-end, contrôle renderer/versions et `npm pack --dry-run` sous Ubuntu - aucune publication.
- Bandeau d'erreur : le message réel du fournisseur remplace le libellé générique « Upstream request failed » ; les erreurs de quota sont libellées en français et ouvrent un modal Sayrhazi « Limite gratuite atteinte » (invitation OpenCode Go, lien opencode.ai/go, dédupliqué par tour), le détail brut restant dans le bouton info.
- Chat : un bloc collé multi-lignes (console, logs, code) est rendu en texte brut à espaces préservés, sans interprétation Markdown - fini le texte barré ou les listes involontaires des sorties terminal ; les mentions @fichier restent colorées. Une image sans URL affichable (`data:`/`http`) n'affiche plus d'`<img>` cassée. L'image jointe s'affiche dès l'envoi (URL et mime conservés dans la bulle live), dans l'ordre de lecture alignée à droite avec la bulle utilisateur et aux mêmes dimensions (64x64) que la vignette de saisie.
- Dashboard : favicon Sayrhazi (`assets/favicon.png` et `assets/favicon.ico`) référencé dans `index.html` et servi par le serveur sur `/assets/favicon.png`, `/favicon.ico` et `/assets/favicon.ico`.

## 0.18.1 - 2026-12-13

- Routage par livrable et séquence des contrôles : `qa_frontend` piloté par `frontend_qa` du plan (verrou de Bamse si `avant_backend`, report sans succès compté sinon), puis `review` -> `security` (si requise) -> QA intégrée ; un verdict bloquant arrête la chaîne au lieu de lancer les trois agents en parallèle.
- Triage Lawibrahim : tout verdict non conforme passe par l'architecte, qui consigne `reprise`, `next_agents` et `controls_to_replay` dans le plan - le watcher route depuis cette décision (le `next_agents` d'un rapport n'est qu'une suggestion), un seul lancement par agent et tâche, seuls les contrôles affectés sont rejoués, garde anti-boucle conservée.
- Mémoire d'état unique `.opencode/state/reprise-state.json` (schéma v2) : une reprise livrée n'est plus relancée au redémarrage (même après édition du plan), registre de consommation généralisée (empreinte par contenu significatif, 3 tentatives max puis escalade, livraison retrouvée = consommée même après coupure, at-least-once), rapports d'une autre tâche ou d'une tâche archivée ignorés, plan prioritaire sur `sayrhazi.yaml` ; un point de checklist obligatoire `KO` compte comme `BLOQUÉ` pour le watcher.
- Dashboard et chat : en-tête collant, cartes compactes (Contrôles, Archivé, Next agent), pastilles de message en deux colonnes (U / monogramme coloré), focus de saisie après chargement, boutons du watcher avec spinner, questions de l'agent sans doublon.
- Fiabilité : timeout d'appel tuant tout l'arbre de processus (`session.call_timeout`, 7200 s par défaut), `sayrhazi upgrade` sous Windows via `npm.cmd`, arrêt réel des agents par le dashboard, arrêt des services plus robuste, détection des outils inline réparée, test de parallélisme déterministe.

## 0.18.0 - 2026-12-09

- Contrats durcis : Ali possède le frontend (création et modification), Bamse le backend, frontière de couche (`modify-frontend`) ; identité canonique unique par rapport (`build-front`/`build-back`, alias de lecture pour les anciens rapports), un seul bloc machine, statuts d’avancement séparés de l’auto-évaluation (`CONFORME` pour Ali, `VALIDÉ` réservé aux verdicts des rôles de contrôle), étapes `build-back`/`build-front`, rework frontal et sections fullstack canoniques (en-têtes tolérants aux noms d’affichage).
- Skills Sayrhazi : contrat, catalogue et résolution explicite (`plan.txt`/`skills.enabled`, `disabled` absolu, `requires`/`conflicts`, suggestions par type), 20 skills couvrant les six agents avec checklists partagées (autorité QA, péremption par `task_id`, `KO` obligatoire bloquant `TERMINÉ`), commande `sayrhazi skills`, manifeste et mise à jour non destructive (`local/` préservé, copies non gérées déplacées jamais supprimées).
- Watcher : déclenchement fullstack complet (deux sections `TERMINÉ` = `backend.txt TERMINÉ`), rework routé par propriétaire (`next_agents`) avec garde anti-boucle persistante (3 vacations stériles puis escalade), timeout d’appel tuant l’arbre de processus (`session.call_timeout`, défaut 7200 s), arrêt dashboard réellement interrompant les agents, durées `XhYmZs`.
- Dashboard : balayage `--success` sur le lien d’un agent manuel en cours, focus automatique de la saisie après chargement (annulé à l’envoi), boutons watcher avec spinner et désactivation pendant les transitions, paramètres d’outils `[limit=…, offset=…]`.
- Installation/upgrade : npm résolu sous Windows via `cmd /c` (corrige « npm introuvable »), invite `[O/N]`, version courante = paquet npm installé (jamais le dépôt, aucun downgrade). Sur la machine de développement du noyau, `SAYRHAZI_HOME` + `bin/` en tête du PATH rendent le dépôt canonique en PowerShell comme en CMD ; ailleurs, repli sur le shim npm.
- Dates dans les skills : `AAAA-MM-JJ` en échange/stockage, `JJ-MM-AAAA` par défaut à l’affichage, comparaisons en composantes calendaires sûres pour les fuseaux, sondes QA isolées et nettoyées ou déclarées.

## 0.17.5 - 2026-12-07

- Chat : les appels `Task` affichent le sous-agent en direct (outil en cours, position X/N, nombre d'outils et durée), le compte étant relu dans l'historique de la session enfant et complété par un flux SSE dédié ; un clic ouvre sa transcription, avec navigation ←/→ entre sous-agents, retour à la discussion parente et zone de saisie masquée.
- Chat : l'ouverture d'une discussion affiche un spinner centré « Chargement de la session... » ; les messages d'attente du panneau de discussion sont centrés dans le layout.
- Chat : un part de raisonnement vide n'absorbe plus le texte qui suit (aligné sur la TUI) : le message de l'agent n'est plus masqué par le repli du raisonnement.
- Agents : l'outil `Task` est refusé aux six agents primaires (`permission.task: deny`) et une consigne l'explicite - un sous-agent n'hérite pas d'une fiche Sayrhazi et ne remplace jamais un agent du workflow.
- Chat : l'indicateur « L'agent est en cours » et le bouton stop suivent désormais toutes les sessions en cours (statut global OpenCode, relu à l'ouverture et via les événements), plus seulement celle dont le flux SSE est ouvert ; en changeant d'agent, l'état est restauré et le flux de la discussion ouverte reconnecté. À la fin du tour (`idle`), les deux disparaissent immédiatement, et un statut serveur en retard ne les rallume pas.

## 0.17.4 - 2026-11-28

- Chat : mentions `@fichier` et pièces jointes `+` restent des références textuelles (jamais le contenu dans la bulle) ; la puce est retransmise, persiste et se restaure au revert. Les contenus texte partent en `text` part (tronqués à 100 000 caractères) pour les modèles qui n'acceptent que texte/image/PDF ; images et PDF restent des `file` parts.
- Chat : bouton d'expand/collapse des outils restauré ; bandeaux d'erreur upstream avec délai `retrying in` formaté et bouton stop actif pendant retry/erreur.
- Modèle de discussion : la GUI suit la session OpenCode comme la TUI (la modification la plus récente gagne entre fiche et discussion) ; le box est mémorisé par discussion et un changement est enregistré dans la session via `POST /api/session/{id}/model` ; le serveur ne réécrit plus le modèle des sessions au démarrage.
- `~/.opencode/agent` reflète les fiches par défaut du noyau ; au démarrage, une fiche citant un modèle inconnu du catalogue OpenCode est signalée.
- Démarrage : durée écoulée affichée sur les lignes `OpenCode Server` et `Sayrhazi serveur` (`850 ms`, `12 s`, `1 min 05 s`).
- Template `AGENTS.md` : encodage UTF-8 propre, règles de versionnement déplacées vers le noyau, section Git (interdiction de commit/push sans autorisation).
- Chat : bouton Envoyer rétabli après une erreur upstream définitive, comme la TUI (le stop ne reste actif que pendant un retry).
- Chat : l'anneau d'usage du contexte affiche aussi le nombre de tokens en format compact (`(87.0K)`) à côté du pourcentage, et se rafraîchit pendant le streaming (au plus un appel par 1,5 s).
- Chat : les mots-clés colorés (VALIDÉ, EN ATTENTE, OK...) ne sont plus injectés dans les segments de code (inline ou bloc), où le HTML était échappé et affiché en clair (`<span class="kw-valide">...`).
- Chat : le raisonnement long de l'agent est replié par défaut (texte interne, souvent en anglais), y compris pendant le streaming où ses deltas ne s'affichent plus comme du texte, avec un indicateur d'activité (spinner pendant, coche une fois terminé) et un chevron pour le déplier ; un raisonnement court reste visible sans chevron, et un raisonnement opaque (chiffré par le fournisseur) affiche au moins l'indicateur et sa durée, comme la TUI ; les outils en cours d'exécution affichent aussi un spinner dans leur en-tête.
- Mentions `@fichier#N`, `#N-M` et `#N-` : la plage de lignes est transmise à l'agent (1-based, fin incluse, `#N` = une ligne, `#N-` = jusqu'à la fin), comme dans la TUI ; le serveur n'envoie que les lignes demandées.

## 0.17.3 - 2026-11-28

- Suppression du hook `postinstall` (vérification d'environnement) : évite l'avertissement npm `allowScripts` lors de `npm install -g sayrhazi`. Le lanceur `bin/sayrhazi.js` signale déjà l'absence de Python ; `node bin/check-env.js` reste disponible manuellement.
- Fix Ctrl+C sur `sayrhazi server` : le thread watcher est désormais daemon (il ne bloque plus la sortie du processus) et les sorties d'`opencode serve` passent en DEVNULL (évite le blocage des pipes). L'arrêt redevient fiable.
- `sayrhazi remove` retire aussi `agent_sync.py` (résidu legacy).
- `watch-work.py` : retrait de la gestion Ctrl+C dans la boucle (le serveur est désormais le seul point de contrôle) ; conservation d'un arrêt propre minimal en standalone.

## 0.17.2 - 2026-11-28

- Noyau runtime léger : `watch-work.py`, `services.py`, `sayrhazi-modules.py`, `sayrhazi-serveur.py`, `agent_sync.py` et `static/` ne sont plus copiés dans `.opencode/` ; le serveur et le watcher sont lancés depuis le noyau installé (`sayrhazi server`). `.opencode/` ne garde que la config et les traces du projet.
- Nouvelle commande `sayrhazi upgrade` (machine) pour mettre à jour le noyau via npm ; `sayrhazi update` reste par projet. Annonce non bloquante d'une nouvelle version (cache machine 24 h).
- `.opencode/.gitignore` géré (entrées OpenCode + `state/`, `backup/`, `__pycache__/`, `*.pyc`), idempotent.

## 0.17.1 - 2026-11-28

- Fix `checker`/`tunda` : `controls: {review: OK, ...}` est désormais lu comme un mapping ; une valeur `controls` invalide est signalée sans faire échouer la validation.
- Config : `agents.designer` et `agents.builder` sont retirés au profit de `agents.builder-front` / `agents.builder-back`. Update/install migrent les anciennes clés avec backup, en reprenant la valeur de `designer` pour `builder-front`.
- Dashboard : l'indicateur d'usage du contexte repart de 0 % à l'ouverture d'une nouvelle discussion, sans reprendre la session quittée.

## 0.17.0 - 2026-11-24

- CLI : `sayrhazi [chemin]` (dont `sayrhazi .`) installe depuis le noyau puis contrôle ; le chemin est aussi accepté après une sous-commande (`sayrhazi check .`).
- Retrait de `build.txt` et `design.txt` : watcher, état, contrôles, schéma et fiches agents passent à `backend.txt`/`frontend.txt` (repli `backend.txt TERMINÉ -> Hadji`).
- Watcher : chaîne automatique sans Bamse quand Ali est en `auto: true` (déclenchement sur `frontend.txt VALIDÉ`) ; sessions réutilisées par (tâche, agent) avec rotation sur `session.max_usage` ou compaction.
- Dashboard : activité du jour lue dans le journal, bulles lancées par le watcher et agents en cours identifiés, tokens affichés même sans fenêtre connue.
- `sayrhazi server` aligne `.opencode/models.yaml` sur le catalogue OpenCode (modèles encore proposés, gratuits en tête) ; section `session:` ajoutée au modèle, docs et tests actualisés.

## 0.16.0 - 2026-11-14

- Sayrhazi GUI : mentions `@fichier.ext[#1-20]` dans le composer (autocomplétion confinée au répertoire racine, coloration `--accent`), bouton `+` pour joindre des fichiers/répertoires comme parts `file` OpenCode, tooltip au survol dans « Sélectionner un modèle » (Entrées / Raisonnement).
- Sayrhazi GUI : bandeau d'erreur upstream (retry ambre avec countdown, erreur définitive rouge avec modal `(i)`), compaction silencieuse (badge « Compacting… »), questions/permissions de l'agent (bandeau multi-onglets + modal).
- Dashboard chat : bouton d'envoi à état explicite (■ en attente / ↑ au repos), interruption via `POST /api/chat/session/:id/abort`, foot « Interrompu » à l'arrêt.
- Dashboard chat : revert natif d'OpenCode (bouton ↩, modal Sayrhazi, bandeau « N message(s) reverted » au-dessus du composer, liste des fichiers avec `+/-`).
- Dashboard chat : indicateur circulaire d'usage du contexte (anneau SVG, `var(--accent)`) à côté du bouton Envoyer, affiche le pourcentage et le nombre de tokens ; mis à jour au chargement de la discussion, après chaque envoi et à la fin de la réponse. Le backend expose `usage_pct`, `usage_tokens` et `usage_limit` via `/api/chat/session/:id/info` (calculés depuis le dernier message assistant, comme le tableau de bord).
- Sayrhazi update : `permission.question: "ask"` et `permission.external_directory: "ask"` ajoutés dans `.opencode/opencode.json` (avec backup).
- Tests : `tests/chat_frontend_sim.js` et `tests/test_core.py` étendus (mentions, erreurs upstream, compaction, relais SSE).

## 0.15.0 - 2026-11-13

- Serveur unifié `sayrhazi-serveur.py` (dashboard + watcher en un processus) et nouvelle sous-commande `sayrhazi server` ; routes web `/dashboard`, `/chat`, `/agents/<agent>` ; contrôle du watcher depuis l'interface web.
- Dashboard chat refondu : création et suppression de discussions via l'API native OpenCode (sessionID réel, renommage automatique du titre par l'agent natif `title`), menu contextuel de suppression, flux SSE `session.updated`/`session.deleted` synchronisé avec la barre latérale, streaming token par token, indicateur « L'agent est en cours… », bouton d'envoi à état explicite (■ en attente, ↑ au repos), tableau Markdown avec bordures, bouton `copy` sur la bulle utilisateur, plus de discussions dupliquées dans la sidebar.
- Dashboard chat : durée des réponses = durée du tour (comme la TUI), pieds de message posés sur le message le plus récent du tour, streaming fluide en direct, rechargement global supprimé en fin de tour, ouverture d'une discussion existante en bas de page.
- Suppression de l'ancien dashboard terminal (`watch-tui.py`) et du dashboard web autonome (`watch-web.py`) : la seule interface Sayrhazi est désormais le dashboard web servi par `sayrhazi-serveur.py` (port 8363, `sayrhazi server`). La dépendance `textual` n'est plus nécessaire.
- Nouveau module interne `sayrhazi-modules.py` (corps partagé : lecture OpenCode + `Handler` web). `sayrhazi-serveur.py` ne dépend plus de `watch-tui.py` ni de `watch-web.py`. `watch-work.py` (moteur du bouton Marche/Arrêt) reste en place.
- Installation / mise à jour : `engine/installer.py` et `engine/updater.py` copient désormais `sayrhazi-modules.py` + serveur + statiques ; les installateurs shell et PowerShell font de même (parité avec l'updater) ; `~/.opencode/agent` synchronisé avec le projet (OpenCode y lit le modèle au lancement). Le binaire npm `sayrhazi-tui` est supprimé.
- Documentation : `docs/chat-streaming.md` ajouté. `README.md`, `docs/architecture.md`, `docs/installation.md`, `docs/automation.md`, `AGENTS.md`, `pyproject.toml`, `package.json` alignés : le TUI n'est plus documenté ni distribué.

## 0.14.2 - 2026-10-04

- Dashboard web `watch-web.py` amélioré : interface HTML autonome avec sidebar, tableau de bord et rapports d'agents détaillés.
- Ajout de `--port`, `--interval`, `--root` et `--once` au pilote `watch-web.py` pour exécution autonome ou intégrée.
- Nouveau fichier statique `static/app.js` : affichage dynamique des agents, rapport détaillé par agent et journal du dernier jour travaillé.
- Ajout de `static/index.html` et `static/style.css` pour l'interface web autonome.
- `sayrhazi update` copie désormais `watch-web.py` et le dossier `static/` dans les projets existants.

## 0.14.1 - 2026-10-04

- Nouvel adaptateur `watch-web.py` : dashboard web sur `http://localhost:8363` (`python .opencode/watch-web.py`).
- Lecture des rapports `.opencode/resume/`, état `.opencode/state/workflow-state.yaml`, journal `.opencode/history/workflow-log.md` et métriques d'appel chez OpenCode.
- Rafraîchissement automatique toutes les 2 secondes.

## 0.14.0 - 2026-10-22

- Flux frontend/backend/fullstack : scope de tâche (`frontend`, `backend`, `fullstack`) déclaré dans `plan.txt`, cohérent avec `agents_required` et les contrôles requis (`controls_required` / `controls` avec états `OK`, `KO`, `Non requis`, `En attente`).
- Rapports `frontend.txt` (Ali) et `backend.txt` (Bamse) pour les scopes simples ; artefact partagé `fullstack.txt` avec sections non destructives pour le scope `fullstack` (Ali écrit sa section, puis Bamse écrit la sienne sans écraser l'autre).
- Watcher verrouille l'étape backend tant que la section frontend de `fullstack.txt` n'est pas `TERMINÉ` ; rework ciblé et invalidation des verdicts périmés après modification de fichiers.
- Archivage conditionnel et idempotent par Lawibrahim dans `history/fullstack-log.md` (clé d'unicité : `task_id`, une entrée cumulative par tâche, archivage seulement après OK global de tous les contrôles requis et verdict Hadji OK).
- Migration des rôles système : `designer` → `build-front` (Ali) et `builder` → `build-back` (Bamse). Rétrocompatibilité lecture des anciens rapports via `ROLE_ALIASES` (`designer`/`builder` restent acceptés en entrée).
- Instructions des six agents adaptées aux trois scopes, adaptateurs régénérés par `engine/renderer.py`.
- `watch-tui.py`, `tunda`/`checker` et `engine/updater.py` mis à jour (scope, contrôles, archives, migration non destructive des projets existants).
- Tests ajoutés : `TestScope`, `TestFullstack`, `TestFullstackWatcher`, `TestArchive`, `TestRework`, `TestFullstackFlow`.

## 0.13.3 - 2026-10-20

- `Sayrhazi-Profile.ps1` : la fonction `sayrhazi { Sayrhazi @Args }` est retirée (plus de `CallDepthOverflow` sur `sayrhazi --version`) ; `npm install -g sayrhazi` suffit désormais sans sourcer de profil, sous Windows comme Linux.
- `engine/updater.py` : le `model:` personnalisé d’un agent n’est plus écrasé à l’update et est aussi propagé vers `~/.opencode/agent\` (d’où OpenCode lit le modèle au lancement).
- `core/agents/*/agent.yaml` et `runtimes/opencode/agents/*.md` : le modèle par défaut `muse-spark-1.3-contributor-free` est remplacé par `longcat-2.5-preview-free` avec un commentaire pointant vers `.opencode/models.yaml`.
- `bin/check-env.js` : le `postinstall` liste les commandes indépendantes du profil au lieu d’en proposer le sourçage.

## 0.13.2 - 2026-10-16

- Documentation : le dashboard exige `textual`, absent d'une installation fraîche, installé via un venv pour ne pas heurter au Python système (Ubuntu 23.10+ applique PEP 668) ; `info` et `update` sont des commandes système sous Ubuntu, donc `info sayrhazi` répond « aucune entrée de menu » tant que le profil bash n'est pas sourcé — le binaire global n'a pas ce conflit. `docs/automation.md` : panneau de détail, et rappel que la sélection survit au rafraîchissement.
- Dashboard : le panneau de détail était invisible alors qu'il était écrit. `#details` et `#logs` partageaient `dock: bottom` sans conteneur : deux widgets ancrés au même bord se superposent au lieu de s'empiler, et le journal peint par-dessus masquait entièrement le détail. Les deux panneaux sont désormais dans un `Vertical` commun (`#bottom`). Vérifié en headless sur trois tailles de terminal (120×40, 100×30, 80×24) : plus de chevauchement, le tableau garde de la hauteur et la navigation clavier fonctionne.
- Dashboard : les horaires du détail affichaient `créée 0s · active 0s`. OpenCode stocke `time_created`/`time_updated` en millisecondes ; passés tels quels à `format_age`, le delta devenait négatif et `max(0, …)` le réduisait à zéro. Conversion en secondes à la lecture.
- Dashboard : le détail affichait `—` comme état pour tout agent. La valeur par défaut `—` du bloc d'initialisation était réappliquée **après** le calcul. 3 nouveaux tests.
- Dashboard : une session ouverte depuis plus de 24 h affichait `2903m11s`. La durée se lit maintenant en `2j 00h` et s'appelle `ouverte` : `time_updated - time_created` mesure le temps pendant lequel la session est restée ouverte, pas un temps de travail.
- Dashboard : la ligne sélectionnée ne revient plus à la première ligne au rafraîchissement. `refresh_data` reconstruisait le tableau (`table.clear()`) à chaque tick, ce qui réinitialisait le curseur. L'agent sous le curseur est mémorisé par son rôle et restauré après reconstruction — mémorisé par identité, pas par index, pour survivre à tout réordonnancement des lignes.
- Dashboard : panneau de détail sous le tableau, suivant la ligne sélectionnée (flèches ou clic, aucune touche supplémentaire). Il décompose le contexte exactement comme OpenCode l'a compté — `input`, `cache.read`, `cache.write`, `output`, `reasoning` — et affiche modèle, fenêtre de contexte, coût de session et horodatages. La décomposition est ce que la jauge seule cachait : sur les sessions réelles de Sayrhazi-web, `cache.read` représente 99 % du contexte de Bamse (570 993 sur 572 128) et 98 % de celui de Hadji (51 441 sur 52 282). Lire « 55 % de fenêtre » sans cette ligne laisse croire que l'agent a produit 572 K tokens, alors qu'il n'a quasi rien produit et relu le projet. Un agent sans mesure affiche `n/d` partout — aucun pourcentage, aucune durée, aucun coût inventés. 4 nouveaux tests.
- `tunda sayrhazi` vérifie enfin le dashboard : présence de `watch-tui.py`, disponibilité de la dépendance `textual` et présence du registre `models.yaml`. Sans cela, `sayrhazi-tui` échouait sur une erreur d'import opaque, jamais annoncée. Le message nomme la commande d'installation adaptée à la plateforme (`pip` / `pip3`).
- `engine/installer.py` installe désormais `.opencode/models.yaml`. L'updater et les deux installeurs shell/PowerShell le faisaient déjà ; le chemin d'installation Python, lui, ne le faisait pas — une installation par la commande npm laissait donc le dashboard en `n/d` sur le contexte sans aucun avertissement. Jamais écrasé, comme ailleurs. Bug trouvé par le nouveau contrôle de `tunda`.

## 0.13.1 - 2026-10-16

- Nouveau binaire npm `sayrhazi-tui` : lance le dashboard sans avoir à se souvenir de `python .opencode/watch-tui.py`, et **sans dépendre d'un profil de terminal**. Une fonction de profil n'existe que dans la session qui l'a définie : `sayrhazi-tui` en profil était introuvable en `CommandNotFoundException` même après une mise à jour réussie, jusqu'au rechargement manuel du profil ou l'ouverture d'un nouveau terminal. Installé sur le PATH par `npm i -g sayrhazi`, il marche immédiatement et pour toujours. Un rechargement automatique depuis `update` a été essayé puis retiré : PowerShell ne permet pas de pousser une fonction vers la session appelante depuis une fonction, le message promettait donc un résultat qu'il ne pouvait pas tenir. `update sayrhazi` rappelle désormais les deux sorties réelles quand la commande est absente.
- `sayrhazi-tui` (profil PowerShell et bash) : premier argument = point de départ, racine cherchée en remontant jusqu'à `.opencode/watch-tui.py` — rester dans `.opencode` chercherait sinon `.opencode/.opencode`. Le dashboard résout sa racine depuis le répertoire courant : la commande change donc de dossier le temps du lancement puis revient, sans quoi elle analysait le dossier du terminal (Sayrhazi lui-même si on part du dépôt). Seul le premier argument peut être le projet, sinon la valeur d'un flag (`--lines 0`) passait pour un chemin. Flags après le chemin transmis tels quels (`--once`, `--interval`, `--lines`).
- Dashboard : la ligne est scindée en deux blocs explicitement séparés, parce qu'elle mélangeait deux portées sans le dire. `Session`, `Origine`, `Jauge`, `Tokens`, `%` et `Coût sess.` décrivent **uniquement la session affichée** ; `Auto`, `Manuel` et `Coût proj.` agrègent **toutes** les sessions de l'agent sur le projet, tâches confondues. Un `Auto = 2` placé à côté d'une session donnée laissait croire que ce 2 décrivait cette session — il compte les appels du watcher depuis le début du projet. Séparateur `│` dans les deux modes (TUI et `--once`), libellés renommés (`Coût sess.` / `Coût proj.`) et légende affichée dans l'en-tête. Le coût cumulé du projet occupait jusqu'ici la colonne `Coût` unique, à côté du contexte d'une seule session.
- Dashboard : la sortie `--once` ne laisse plus fuir le balisage Textual (`[dim]…[/]`), qui rendait la sortie brute illisible et faussait l'alignement des colonnes (les balises comptent dans la largeur). 3 nouveaux tests.

## 0.13.0 - 2026-10-15

- Installateurs : `.opencode/models.yaml` n'est plus écrasé. L'installateur le recopiait en `-Force` alors que le contrat annonce un registre surchargeable par projet et que l'updater le préserve — réinstaller détruisait donc les fenêtres déclarées par le projet. Les deux installeurs (PowerShell, shell) ne créent le registre que s'il est absent, comme l'updater.
- Dashboard : la session affichée est la plus récemment **active** (`session.time_updated`), plus la plus récemment **créée**. La ligne affichait toujours la mauvaise session sinon (reproduit : `Travail à faire`, session manuelle créée avant une session automatique mais toujours ouverte, 470 424 tokens / 45 % côté OpenCode contre 41 727 / 4 % côté dashboard). Le dashboard ne montre plus une session automatique périmée alors que l'utilisateur regarde un terminal manuel.
- Dashboard : un message assistant dont le contexte vaut zéro n'est pas une mesure et ne peut plus faire tomber la jauge à 0. Deux formes relevées dans la base d'OpenCode : le message ouvert au début d'un run (`finish` absent) et un tour interrompu (`finish: "unknown"`, chaîne non vide donc truthy — un test sur la présence de `finish` ne l'écarte pas). Le dashboard saute ces messages et affiche la dernière valeur réelle. Constaté : la ligne Lawibrahim tombait à 0 alors que la session mesurait 160 408 tokens / 15 %.
- Dashboard : la compaction d'OpenCode est vérifiée sans effet particulier — elle est marquée par un part `compaction` attaché à un message **user**, jamais à un message assistant ; le dashboard ne lit donc qu'une baisse de contexte normale (relevé : 505 540 → 431 570 → 16 176 tokens). 3 nouveaux tests, dont un sur la compaction.
- Le watcher ne fait plus le travail de session d'OpenCode : plus de `--session` (une session neuve par appel), plus de lecture de sa base, plus de seuil `session.max_usage`, plus de rotation ni de compaction maison, plus de baselines. Chaque appel titre sa session de façon unique et déterministe (`Sayrhazi <task_id> <agent> <run_id>`) ; `run_id` = horodatage + suffixe. Raison : le seuil estimait la saturation avec des compteurs cumulés en excluant `tokens_cache_read` alors que cette relecture est la majeure partie du contexte renvoyé — la jauge affichait ~0 % pendant que le panneau Context d'OpenCode affichait la vraie valeur. Le bloc `session:` disparaît de `workflow-state.yaml` (un état plus ancien le contient encore : accepté, jamais exigé, jamais réécrit) et `session.max_usage` / `session.default_limit` ne sont plus lus. La mémoire d'un agent reste dans ses rapports.
- Dashboard `watch-tui.py` : les métriques sont lues chez OpenCode au lieu d'être estimées — formule du panneau Context d'OpenCode sur le dernier message assistant (`input + output + reasoning + cache.read + cache.write` / fenêtre du modèle), contexte et coût séparés, aucun pourcentage cumulatif. Les six agents sont affichés, y compris ceux appelés **manuellement** (Lawibrahim, Bamse désactivé, Ali, tout appel direct) : une session est dite `auto` si son titre porte le préfixe `Sayrhazi <task_id> <agent> ` (lancée par le watcher), `manuel` sinon ; deux compteurs séparés, la ligne montre la session la plus récente de l'agent. Le filtre reste strict sur le projet et l'agent — jamais la session d'un autre agent. 1 nouveau test.
- Nouveau registre `core/runtime/models.yaml` (installé dans `.opencode/models.yaml`, surchargeable par projet) : OpenCode ne stocke nulle part la fenêtre de contexte d'un modèle. Six modèles relevés le 2026-10-15 (`longcat-2.5-preview-free` 1 000 000, `muse-spark-1.3-contributor-free` 1 048 576, `nemotron-3-ultra-free` 1 000 000, `nemotron-3.5-super-vl-free` 1 048 576, `space-bunny-free` 1 048 576, `step-5-preview-free` 1 000 000). C'est un relevé ponctuel, pas un catalogue : un fournisseur peut retirer un modèle ou le rendre payant, une présence dans le fichier ne signifie donc jamais qu'un modèle est gratuit. Modèle absent → `n/d` affiché plutôt qu'un pourcentage silencieusement faux ; tokens et coût restent affichés.
- Modèle par agent documenté (`docs/agents.md`) : chaque agent porte son `model:` dans sa fiche, ce qui permet d'affecter un modèle différent à chaque agent, payant compris ; la fenêtre du modèle se déclare dans le registre.
- `session:` retiré du template `sayrhazi.yaml` et du schéma : le mécanisme de seuil/rotation n'existe plus. Un bloc `session:` résiduel dans une config existante reste accepté (sans effet) pour ne pas casser les installations en place.
- Fiches agents : « en session partagée, tout est déjà relu par tous » remplacé par le modèle réel (session neuve par appel, mémoire dans les rapports). Adaptateurs régénérés. `docs/automation.md` refait (sessions, dashboard).
- Robustesse du `run_id` : le suffixe ne dépend plus du seul PID (identique pour tous les threads d'une vague) mais d'un compteur de séquence sous verrou et d'un sel d'instance — deux appels du même agent dans la même seconde donnent deux titres distincts (vérifié : 360 appels concurrents, 360 titres uniques).
- Registre : une fenêtre `context_tokens` invalide (absente, non numérique, nulle ou négative) est traitée comme un modèle inconnu (`n/d`) au lieu de produire un pourcentage absurde.
- Dashboard : le libellé du pourcentage précise qu'il s'agit de l'occupation du contexte au dernier message, pas d'une capacité restante (le budget effectif dépend du fournisseur, de la compaction et des limites du runtime).
- `core/rules/reporting.md` : le rapport est l'unique mémoire d'un agent (session jetable). Exigences sur une tâche longue — décisions, hypothèses retenues et écartées, fichiers modifiés, problèmes non résolus, prochaines actions ; un rapport qui ne permet pas de reprendre sans relire tout le code n'est pas un rapport.
- Dashboard : jauge et nombre de tokens séparés en deux colonnes. Ils étaient concaténés dans une seule cellule, si bien que l'en-tête comptait une case de moins que la ligne et que le tableau se décalait. 1 nouveau test qui verrouille l'alignement (une valeur par colonne).
- 6 nouveaux tests : deux appels simultanés du même agent, base OpenCode inaccessible, modèle absent du registre, cache dominant conforme au panneau Context d'OpenCode, mise à jour d'une installation ancienne avec `session:`, reprise après arrêt brutal pilotée par les rapports.

## 0.12.3 - 2026-10-14

- Lawibrahim exige un cahier des charges d'abord : sur projet neuf, cherche `cahier-des-charges.md`/`SPEC.md`/`spec.md`, le demande s'il est absent (sans lui, pas de `plan.txt`), le lit une fois puis seulement en cas d'ambiguïté. 1 nouveau test.
- npm : le `postinstall` indique comment sourcer les fonctions terminal (`Sayrhazi/tunda/update/info`) depuis le paquet installé.
- Pendant bash (`Sayrhazi-Profile.sh`) : `Sayrhazi/tunda/update/info/remove` pour Ubuntu, `Sayrhazi` et `sayrhazi` coexistent (casse sensible).
- CLI harmonisé : `sayrhazi` nu installe + contrôle dans `--project` (comme la fonction de profil), `--version` affiche la version.

## 0.12.2 - 2026-10-14

- Profil versionné (`Sayrhazi-Profile.ps1`) : fonctions `Sayrhazi/tunda/update/info/remove` sourcées depuis le dépôt, flags (`--version`) routés vers le CLI au lieu de l'installeur.
- Zéro chemin machine en dur : `README.md` et `docs/installation.md` passent à npm/clone génériques (vérifié par recherche).

## 0.12.1 - 2026-10-14

- CLI : `sayrhazi --version` affiche la version (et invocation sans commande) au lieu d'une erreur argparse.

## 0.12.0 - 2026-10-12

- Reprise après interruption (`--continue`) : marqueur d'arrêt propre au Ctrl+C au repos, diagnostic au redémarrage (marqueur, agents en cours purgés, appels sans terminaison au journal, pause quota, sessions reprises), puis reprise du travail inachevé. 3 nouveaux tests.

- Dashboard TUI `watch-tui.py` (`textual`) : vraie interface (alternate screen, raw mode, tableau 6 agents, logs, refresh auto) + mode `--once` ; copié par install/update vers `.opencode/`. Repli base locale : sans bloc suivi (agents manuels Lawibrahim/Ali/Bamse), affiche la dernière session DB (`~` = cumulé, borne haute).
- Nouveau stage `rework_qa` : `qa.txt À COMPLÉTER` rappelle Bamse automatiquement (Zawadi attend une action — purge cache, relance frontal, fix env — puis recontrôle ; garde anti-boucle : pas de rappel si `build.txt` plus récent). Contrat (`core/workflow/workflow.yaml`, template), réconciliation (`engine/state.py` rouvre l'implémentation), docs (`automation.md`, `reports.md`). Les `workflow.yaml` existants (jamais écrasés) doivent ajouter le stage manuellement. 2 nouveaux tests.
- Fix sessions : baselines à 0 à l'adoption d'une session neuve (tout son contenu est neuf) — corrige l'usage/tokens à 0 dans l'état et le TUI alors que le journal montrait les vraies valeurs (constaté FEATURE-007 : `usage 0 % · 0 tokens` vs `usage 5 % · 53 983 tokens`). 1 nouveau test.
- Circuit breaker quota : dès qu'un agent renvoie quota/rate-limit, la vague entière est mise en pause (plus de retry infini), alerte journalisée, reprise manuelle après réinitialisation du quota. 1 nouveau test.

## 0.11.1 - 2026-10-10

- Sessions OpenCode : une session par (tâche, agent) au lieu d'une par tâche — une session partagée entre agents casse l'identité des rôles (`zawadi` répondant en Hadji constaté). Attribution déterministe par titre (`Sayrhazi <task> <agent>`), mapping par agent dans `workflow-state.yaml` (réinitialisé au changement de tâche), modèle du frontmatter imposé à chaque appel (`--model`, l'état ne fait que constater), usage affiché avec le nombre de tokens neufs et le coût (`usage 6 % · 12 029 tokens · $0.00`), snapshot daté persisté dans l'état (`usage`, `used_tokens`, `cost`, `observed_at`), rotation suivie par agent.

- Cloisonnement d'écriture en session partagée : chaque appel exige que l'agent ne produise QUE son rapport (lecture des autres autorisée, écriture interdite, archivage vers `history/` autorisé) — corrige les trois rapports réécrits par chaque agent.
- Rotation préventive : session déjà au-delà du seuil au déclenchement → on pivote AVANT l'appel (constaté : au-delà de 100 %, le modèle boucle en répétitions).
- Timeout lucide : rapport produit malgré le timeout (processus bloqué après écriture) → succès acté, sans retry inutile ; retries à un seul coup et ligne `État :` seulement en cas de changement (fini le spam toutes les 3 s). 1 nouveau test.
- Lecture frugale : nouvelle section dans les six fiches agents (`core/agents/*/instructions.md`, adaptateurs régénérés) — relire son précédent rapport d'abord, ne lire que les fichiers modifiés, traiter les rapports des autres comme des acquis, réserver le lourd aux fichiers changés, proportionner l'effort à l'ampleur du changement (doute → complet). 1 nouveau test (`TestRenderer.test_lecture_frugale_partout`).

## 0.11.0 - 2026-10-06

- Bannière `info sayrhazi` en bleu `#269CD8` (ANSI truecolor, terminal uniquement, sorties redirigées inchangées).
- Sessions OpenCode partagées : une session par tâche (`--session`, persistée dans `workflow-state.yaml`), usage réel lu dans la base locale (contenus nouveaux `input + output + cache_write` depuis l'adoption, relectures de cache exclues ; fenêtre 1 048 576 pour Muse Spark), rotation à `session.max_usage` (défaut 0.95, configurable) ou après compaction, adoption unique en vague parallèle, nouvel essai unique si l'id est inconnu. Console colorée (horodatage vert, agents, `task_id`, usage, erreurs) avec modèle affiché par agent ; lisibilité : vague de déclenchements encadrée (`#`) et sortie de chaque agent encadrée (`AGENT · … / FIN · …`), respiration par lignes vides, session reprise affichée au démarrage ; cloisonnement d'écriture en session partagée (chaque agent ne produit QUE son rapport) ; journal en texte brut. 14 nouveaux tests (`TestSession`).
- Dossier `.opencode/backup/` dédié aux backups de config horodatés (créé par install/update, `history/` réservé aux journaux ; anciens backups laissés en place). 1 nouveau test d'intégration.

## 0.10.1 - 2026-10-05

- Classification des échecs dans le watcher : quota/rate limit => messages explicites et aucun retry automatique (jamais de boucle de quota) ; réseau/timeout => retry avec backoff (30s, 90s, 270s, max 3) ; autres erreurs => échec normal journalisé. Message final explicite pour chaque catégorie.

## 0.10.0 - 2026-10-05

- Lot 7 services séparés : règle serveurs dans les instructions (Bamse, Zawadi) — URL utilisée telle quelle, serveur absent = limite signalée, jamais de (re)démarrage ni kill de port. Nouveau `services.py` (`start/stop/restart/status/logs`, détaché multi-plateforme, santé HTTP, logs capturés, arrêt signalé, redémarrage jamais auto). Câblé à install/update/`tunda`. 4 nouveaux tests (`TestServices`, cycle réel sur `http.server`).

## 0.9.0 - 2026-10-05

- Lot 6 parallélisme : étapes éligibles ensemble lancées en parallèle (`ThreadPoolExecutor` stdlib), bornées par `workflow.max_parallel_agents` (défaut 3, garde-fou machine), convergence journalisée (`Convergence : … (n/n)`), échec d'une branche isolé (les autres continuent, réévaluation au prochain changement). `running_agents` add/remove thread-safe, séquentiel si une seule étape, repli historique inchangé. 4 nouveaux tests (`TestParallel`, déclencheurs simulés).

## 0.8.0 - 2026-10-05

- Lot 5 conditions : `security` et `visual_qa` automatiques sous condition (`security_required`, `visual_qa_required` lus dans `sayrhazi.yaml`, sécurité vraie par défaut), nouvelle étape `rework` (retour vers Bamse sur `CORRECTIONS NÉCESSAIRES`, sans rappel si `build.txt` plus récent), Ali toujours manuel (`design_required` ajouté au schéma et au modèle, défaut faux). Nouveau `summarize_agents()` + section « agents requis » dans `tunda` (requis / manuel / inactif). 4 nouveaux tests (`TestConditions`).
- Verrou durci : heartbeat (jamais périmé à tort pendant un long run), purge du périmé seulement si PID mort (vérifié sans `os.kill`, bloquant sur Windows), `release` limité à son propre PID.
- BOM UTF-8 toléré partout (cas Sarhi : `review.txt` avec BOM rendait son `task_id` invisible au watcher qui relançait Hadji) : `watch-work.py`, `engine/report.py`, `engine/workflow.py`, `engine/sayrhazi_config.py`. 2 nouveaux tests BOM.

## 0.7.0 - 2026-10-04

- Lot 4 watcher généralisé : `watch-work.py` devenu moteur piloté par `workflow.yaml` (étapes `auto: true`, conditions depuis `sayrhazi.yaml`, garde sortie-existante généralisée, verrou d'instance, journal `workflow-log.md`, état minimal compatible `engine/state.py`, repli historique sans config). Déclenchement générique par rôle, `eligible_transitions()` pure et testée. 4 nouveaux tests (`TestWatcherEngine`), produit du nom conservé pour compatibilité.

## 0.6.0 - 2026-09-26

- Licence : `LICENSE` MIT remplacée par tous droits réservés (ne vaut que pour l'avenir, les versions déjà diffusées restent MIT).
- Lot 3 état et reprise : `.opencode/state/workflow-state.yaml` (vue de coordination, local, à ignorer par git), `engine/state.py` complété (`reconcile()` en 7 points, `validate_state()`, CLI `--reconcile`). Les rapports invalides ou d'une autre tâche sont ignorés et signalés, une étape terminée n'est jamais relancée (sauf retour `CORRECTIONS NÉCESSAIRES`), toute incohérence est signalée. Install/update créent `state/`, `tunda`/`checker` contrôlent en WARN. 8 nouveaux tests (`TestStateReconcile` + création du dossier).

## 0.5.0 - 2026-09-26

- Lot 2 config déclarative : `.opencode/workflow.yaml` versionné (parcours lisible, `trigger: {report, status}` + `condition` + `auto`, seule `review` automatique). Référence `core/workflow/workflow.yaml` (cohérence testée avec `stages/`, `qa.yaml` renommé `visual_qa.yaml`), nouveau `engine/workflow.py` (parseur tolérant listes `- `, validation chaînée aux statuts Lot 1). Install/update créent si absent sans jamais écraser, `tunda`/`checker` contrôlent en WARN. 5 nouveaux tests (`TestWorkflow` + install non-destructif).

## 0.4.2 - 2026-09-26

- Directive design Ali : méthode en 4 temps (cadrer selon `project.type`, chercher 2 à 3 références réelles citées avec retenu et rejeté, fonder palette/typographie/tokens avant de maquetter, maquetter sans plagier avec sources créditées). Correspondance type → attendus (`application` → dashboard, `website` → landing, `api` → portail docs, `library` → docs et playground). `contract.yaml` aligné, `docs/agents.md` à jour, nouveau test `TestAliDirective`. Protocole de recherche obligatoire : cible URL fournie visitée via Playwright avant toute adaptation (structure, palette, typo analysées puis adaptées aux contenus du projet, jamais copiées), 2 à 3 références sinon, indisponibilité outils déclarée. MCP galerie en évaluation manuelle.

## 0.4.1 - 2026-09-26

- Fix `task_id` : les instructions des six agents exigent désormais le bloc contrat machine en tête de rapport (`task_id:`, `agent:`, `status:` du rôle, `completed_at:`, `summary:`, sans gras ni puces) — sans lui le watcher refusait (cas Bamse/Sarhi). Contrats `contract.yaml` alignés, coquille `A IMPLÉMENTER` corrigée, `VALIDÉ` ajouté aux verdicts plan. Nouveau test `TestAgentContracts`. `renderer.py` force le LF (corrige la régénération CRLF sous Windows). `watch-work.py` : minuteur visible (tick toutes les 30 s pendant l'appel, durée `5s`/`1m`/`2m14s` à la fin) + ligne `En attente d'une autre tâche...` après chaque transition réussie (fini l'impression de freeze) + point 7 du contrat (un `review.txt` plus récent que `build.txt` pour le même `task_id` bloque tout redéclenchement après redémarrage, sans bloquer le retour après corrections).

## 0.4.0 - 2026-09-26

- Lot 1 contrats : statuts figés (`TERMINÉ` = achèvement, `VALIDÉ` = verdict, `VALIDÉ` ajouté pour `plan.txt`), `completed_at` ISO remplace `version` comme horodatage (refusé avec message), `task_id` stable (`FEATURE-001` ou `MPANGO-2026-014`), `agents_required` + indicateurs `security/visual_qa/design_required` avec règle de cohérence.
- Nouveau `engine/report.py` (stdlib) : `parse_report`, `validate_report`, `validate_task`, `check_transition` (points 3/4/5/7). `tunda` et `checker.py` signalent les rapports non conformes en `[WARN]`/notes, jamais bloquant (anciens rapports sans `task_id` ignorés).
- Docs : `docs/reports.md` étendu (contrat, statuts, tâche, validation 8 points), `docs/automation.md` et `core/rules/reporting.md` alignés, template projet `AGENTS.md` §3 à jour. 7 nouveaux tests (`TestReport`).

## 0.3.0 - 2026-09-25

- Présentation : uniquement à l'ouverture ou sur demande, jamais à chaque réponse ; contexte utilisé sans être réaffiché, interdiction de commencer par « En tant que ... pour le projet ... ».
- Typographie française exigée dans chaque fichier agent (accents, apostrophes, cédilles).

- `remove sayrhazi` interactif : simulation + confirmation `yes`, `--yes` direct pour scripts.

- Banner ASCII affiché par `sayrhazi` et `info sayrhazi` (`engine/banner.py`, version lue depuis `VERSION`, autres sorties gardées analysables).

- Nouvelle arborescence : `core/` (agents en trios + workflow + schemas + rules + templates), `runtimes/opencode/` (adaptateur : agents .md, templates, scripts), `engine/` (installer, checker, updater, renderer, resolver, state), `cli/` (install, check, update, remove, info), `tests/`, `pyproject.toml`, `VERSION`. `engine/renderer.py` régénère les adaptateurs depuis les trios (vérifié byte-identique, `--check`). 13 tests stdlib (`tests/test_core.py`, `test_cli.py`, `test_integration.py`). Recâblage complet des chemins ; install/update/check validés en non-régression.

## 0.2.4 - 2026-09-22

- Fix validation : `technical:` ajouté aux clés explicites de `validate` et `tunda` (une config sans section `technical` passait silencieusement).
- Doc : « 5 agents » → 6, et distinction explicite workflow prescrit vs transitions automatiques (`automation.md`, `README`).

- MCP Playwright pré-câblé dans `template/opencode.json` (local via `npx`, `enabled`, `deny` global conservé — seuls Ali et Zawadi en `allow`). Nouveaux projets QA-ready sans chemin machine en dur (`--executable-path` reste une surcharge locale, ex. Mpango).

- Nouvel agent **Ali** (UI/UX, `agents/ali.md`, bleu `#3B82F6`, vision + Playwright observation) : maquettes, écrans, composants, responsive, thèmes → `design.txt` (`PROPOSÉ`/`VALIDÉ` + `design-log.md`). Il pose les briques visuelles neuves, Bamse solidifie sans re-maquetter. Flux si visuel : `Lawibrahim → Ali → Bamse`, précédé de `Bamse (squelette)` sur projet vierge. Nom configurable via `agents.designer` (schéma, modèle, validateurs, migration auto).

## 0.2.3 - 2026-09-21

- Schéma fonctionnel sans dépendance : nouveau `scripts/sayrhazi_config.py` (mini-parseur YAML + vérificateur JSON-Schema, stdlib uniquement), branché sur `validate` et `tunda` (`[OK] schema conforme` ou violations `schema : $.chemin : ...`). `schemas/sayrhazi.schema.json` aligné sur le template (8 sections typées).

## 0.2.2 - 2026-09-20

- Scaffolding initial : Lawibrahim propose une structure type dans un projet vide (défaut `frontend/` + `backend/` pour une `application` TypeScript, variantes selon `project.type`, préférences demandées) ; Bamse ne scaffold qu'après validation dans `plan.txt`.
- Identité visuelle : couleur hexadécimale en frontmatter (`Lawibrahim #8B5CF6`, `Bamse #22C55E`, `Hadji #F59E0B`, `Hifadhui #EF4444`, `Zawadi #14B8A6`, format exigé par OpenCode), reprise dans `docs/agents.md` et le `README`.
- Config BDD clarifiée : `technical.database` scindé en `database_type` (moteur), `database_driver` (librairie d'accès) et `database_name` (nom ou `null`). Ton exemple : `postgresql` + `sequelize` + `matinma`.
- Règle français/emojis désormais explicite dans chaque fichier agent : français toujours, emojis proscrits dans le travail mais tolérés en blague (Bamse en affichait un en présentation malgré la règle commune).
- Nouveau `scripts/update-sayrhazi.py` : la mise à jour devient un script versionné et multi-plateforme (agents + watcher, config préservée, orphelins signalés, exit 2 si non installé). La fonction `update sayrhazi` délègue dessus.
- Migration douce : `update` ajoute les clés manquantes du template (`agents:`, `database:` → `database_type/driver/name` avec reprise de l'ancien nom), backup horodaté dans `history/`, valeurs existantes jamais écrasées.

## 0.2.1 - 2026-09-20

- Nouvelle commande `update sayrhazi` (fonction de profil) : réinstalle agents + watcher, affiche `version projet -> noyau`, signale les `agent/*.md` orphelins, relance le check. Config, rapports et historique préservés. Documentée dans `docs/installation.md`.
- `tunda sayrhazi` compare la version installée (`workflow.version`) au noyau : `[OK] version a jour` ou simple invitation `[WARN] ... lance 'update sayrhazi'`, jamais bloquant.

## 0.2.0 - 2026-09-19

- Système de nomination des agents : noms d'affichage configurables par projet via `agents:` (`architect`, `builder`, `reviewer`, `security`, `qa`) avec défauts publics ; fichiers `agent/*.md` et rôles stables, références croisées par rôle. `agents` désormais requis (schéma, modèle, validateurs).

## 0.1.8 - 2026-09-19

- `tunda sayrhazi` vérifie d'abord si Sayrhazi est initialisé (porte d'entrée : `sayrhazi.yaml` + `agent/` + `AGENTS.md`). Sinon, verdict `NON INSTALLE` (exit 2) avec consigne d'intégrer via `sayrhazi`, au lieu de noyer l'utilisateur dans la checklist.

## 0.1.7 — 2026-09-19

- `validate-sayrhazi.py` distingue échec d'installation (`Installation Sayrhazi echouee`) et configuration incomplète (`Sayrhazi installe avec succes. Configuration incomplete : N valeur(s)...`) vs succès complet (`Sayrhazi installe et configure avec succes`).

## 0.1.6 - 2026-09-19

- Règle commune : réponses et rapports en français (sauf demande contraire), aucun emoji. Ajoutée dans `agents/zawadi.md`, `template/AGENTS.md` (§2) et `docs/agents.md`.

## 0.1.5 - 2026-09-19

- Docs alignées sur l'état réel : présentation obligatoire (`agents.md`), arborescence avec `opencode.json` + `watch-work.py` (`architecture.md`), watcher actuel au présent (`automation.md`), install depuis n'importe quel projet + `tunda sayrhazi` (`installation.md`), format `task_id:` / `status:` exigé par le watcher (`reports.md`).

## 0.1.4 - 2026-09-19

- Template `sayrhazi.yaml` : `runtime.local_url` vaut désormais `http://localhost:5173` par défaut (modifiable, `null` si aucun serveur local) au lieu de `A_COMPLETER`. Ne s'applique qu'aux nouvelles installations, les configs existantes ne sont jamais écrasées.

## 0.1.3 - 2026-09-19

- Nouveau check optionnel `tunda sayrhazi` (`scripts/tunda.py` + fonction profil) : checklist ASCII point par point, 0 `A_COMPLETER` exige, alertes §4 et watcher.

## 0.1.2 - 2026-09-19

- `Install-Sayrhazi.ps1` : messages ASCII (fix mojibake PowerShell 5.1 sans BOM).
- `validate-sayrhazi.py` : sorties ASCII (fix caracteres bizarres en console Windows) + liste le nombre et les lignes `sayrhazi.yaml:<n>` de chaque `A_COMPLETER` restant.

## 0.1.1 - 2026-09-19

- Tous les agents se présentent avec `project.name`, type et stack lus dans `sayrhazi.yaml` ; suppression des noms en dur.
- Correction Zawadi : chemin `.opencode/resume/build.txt` et verdict toujours avec nom du projet.
- `template/AGENTS.md` réécrit comme vrai template projet ; règles du noyau déplacées vers `AGENTS.md` racine.
- `Install-Sayrhazi.ps1` copie désormais `opencode.json` ; PS + sh installent `watch-work.py` dans `.opencode/`.
- `watch-work.py` durci : détection racine robuste, déclenchement uniquement sur `task_id` + `status: TERMINÉ`, anti-double, vérif `review.txt`, modes `--check` / `--once`.

## 0.1.0 - 2026-09-15

- Création du noyau portable Sayrhazi.
- Ajout des rôles génériques Lawibrahim, Bamse, Hadji, Hifadhui et Zawadi.
- Ajout du modèle `sayrhazi.yaml`.
- Ajout des règles communes et du script d'installation.
- Clarification : Docker est optionnel et appartient au projet qui l'utilise, pas au workflow lui-même.
