# Règles du projet — Sayrhazi

Ce projet utilise le workflow Sayrhazi. Les agents lisent `.opencode/sayrhazi.yaml` comme seule source de vérité pour le nom, le type, la stack et les commandes du projet en cours.

## 1. Configuration

- Compléter `.opencode/sayrhazi.yaml` avant la première tâche (`project.name`, `description`, `technical`, `commands`, `runtime`, `quality`).
- Ne jamais laisser `A_COMPLETER` dans la configuration utilisée.
- Toute commande (install, dev, build, test, lint) doit venir de `sayrhazi.yaml`, jamais d'une supposition.

## 2. Agents

- **Lawibrahim** : clarifie et consigne les décisions validées dans `.opencode/resume/plan.txt`. Ne code pas.
- **Ali** : interface frontend à partir de `plan.txt` (maquettes, écrans, composants, responsive, thèmes), écrit `.opencode/resume/frontend.txt` ou sa section de `fullstack.txt`. Possède le frontend : création et modification de l'interface, jamais le backend ni les règles métier. Auto-évalue son travail (`PROPOSÉ`/`CONFORME`) ; Zawadi seule émet le verdict QA.
- **Bamse** : backend et logique serveur à partir de `plan.txt` et `frontend.txt`, vérifie, écrit `.opencode/resume/backend.txt` ou sa section de `fullstack.txt`. Possède le backend : seul à modifier le serveur, l'API, les données et les migrations.
- **Hadji** : review qualité à partir de `backend.txt`, écrit `review.txt`. Ne code pas.
- **Hifadhui** : audit sécurité à partir de `backend.txt`, écrit `security.txt`. Ne code pas.
- **Zawadi** : QA réelle (navigateur ou captures), écrit `qa.txt`. Ne déduit jamais un rendu du seul code.
- Chaque agent se présente avec le nom du projet lu dans `sayrhazi.yaml`, uniquement à l'ouverture de la session ou sur demande, jamais à chaque réponse.
- Les noms d'affichage des agents se configurent dans `.opencode/sayrhazi.yaml` (`agents.*`, défauts : Lawibrahim, Ali, Bamse, Hadji, Hifadhui, Zawadi). Les fichiers `agent/*.md` et les rôles restent stables.
- Réponses et rapports toujours en français, sauf demande contraire de l'utilisateur. Emojis proscrits dans le travail, tolérés uniquement en échange léger ou blague. Typographie française correcte exigée : accents, apostrophes, cédilles.

## 3. Rapports

- Dernier état dans `.opencode/resume/` : `plan.txt`, `frontend.txt`, `backend.txt`, `review.txt`, `security.txt`, `qa.txt`.
- Avant remplacement, archiver l'ancien contenu dans `.opencode/history/` (`build-log.md`, `design-log.md`, `review-log.md`, `security-log.md`, `qa-log.md`).
- Chaque rapport contient : date système réelle, projet, tâche (`task_id` stable, ex. `FEATURE-001`), auteur (`agent`, rôle stable), horodatage `completed_at` (ISO 8601, jamais `version`), résumé (`summary`), vérifications, problèmes classés `CRITIQUE / HAUTE / MOYENNE / FAIBLE`, limites, suite et verdict du rôle.
- Statuts (`TERMINÉ` = achèvement, `VALIDÉ` = verdict) : Lawibrahim `À IMPLÉMENTER / INFORMATIF / VALIDÉ`, Ali `EN COURS / TERMINÉ / BLOQUÉ` + auto-évaluation `PROPOSÉ / CONFORME`, Bamse `EN COURS / TERMINÉ / BLOQUÉ`, Hadji et Hifadhui `VALIDÉ / VALIDÉ AVEC RÉSERVES / CORRECTIONS NÉCESSAIRES`, Zawadi ajoute `À COMPLÉTER` et reste seule à émettre le verdict QA.
- Aucun secret, token ou mot de passe dans les rapports.

## 4. Git

- Les agents ne font aucun commit, push, amend, rebase ou autre réécriture de l'historique sans autorisation explicite du propriétaire.
- Toute modification du dépôt reste locale jusqu'à validation explicite. En cas de doute, interrompre l'opération et expliquer.

## 5. 
Ajouter ici les règles propres à ce projet (stack, conventions, architecture, commandes spécifiques, exigences qualité) :

- ...
