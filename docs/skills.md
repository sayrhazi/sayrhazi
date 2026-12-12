# Skills Sayrhazi

Une **skill** est un module de doctrine declaratif : elle precise la methode
d'un agent pour une famille de taches (fondations visuelles, dashboard,
patrons backend, audit securite, QA visuelle...) sans changer son role, ses
permissions ni son contrat de rapport.

Une skill n'est jamais un agent. Les six roles du workflow restent inchanges.

## Contrat d'une skill

Reference normative : `core/schemas/skill.schema.yaml`.

```yaml
id: design-foundations
name: Fondations visuelles
domain: design            # design | backend | security | qa
description: Pose les tokens d'un projet avant tout ecran.
agents: [build-front]     # roles stables, jamais un nom d'affichage
activation: explicite     # v1 : aucune selection automatique
budget_lines: 120         # cout maximal en lignes de contexte
```

Le fichier `instructions.md` accompagne `skill.yaml` dans le meme dossier.
Un `checklist.yaml` optionnel declare des points de sortie :

```yaml
items:
  - id: contrastes-calcules
    label: Ratios calcules dans les deux themes.
    verifier: [build-front, qa]
    required: true
```

Une skill sans `instructions.md` est signalee et ignoree a la validation.

## Ou vivent les skills

- Noyau (source de verite) : `core/skills/<domaine>/<id>/`.
- Projet (catalogue effectif) : `.opencode/skills/<domaine>/<id>/`.
- Skills propres au projet : `.opencode/skills/local/`, jamais ecrasees.

## Selection (v1)

Aucune selection automatique par `project.type` : c'est le plan qui decide.
`project.type` ne sert qu'a afficher une suggestion dans `tunda`/`skills list`,
jamais a charger une skill.

1. Section `skills` absente ou `mode: off` : aucune skill chargee.
2. `mode: manuel` : ids declares dans `plan.txt` (`skills: [id]`) plus
   `skills.enabled`.
3. `requires` est developpe transitivement.
4. `skills.disabled` est **absolu** : une skill desactivee n'est jamais
   reintroduite, meme par une dependance ; le conflit est signale (une des
   deux regles cede, jamais en silence).
5. `conflicts` est arbitre par ordre deterministe : une skill demandee
   explicitement passe avant une dependance, puis domaine et identifiant.
6. Une skill inconnue ou non applicable au role est signalee et ignoree.
7. Ordre deterministe : domaine puis identifiant.
8. Un depassement de `budget_lines` est un avertissement, jamais un blocage.

Configuration dans `.opencode/sayrhazi.yaml` :

```yaml
skills:
  mode: manuel      # manuel | off
  enabled: []
  disabled: []
```

## Manifeste et mise a jour

Les skills installees depuis le noyau sont inscrites dans
`.opencode/skills/.sayrhazi-managed.yaml` :

- `install`/`update` rafraichissent les skills gerees depuis le noyau ;
- `local/` n'est jamais touche ;
- si un dossier non gere porte le meme identifiant, il est deplace vers
  `local/` (jamais supprime) puis la version geree est installee ;
- une skill geree absente du noyau est conservee et signalee ;
- `remove` retire les skills gerees et le manifeste, jamais `local/`.

## Commande `skills`

```bash
sayrhazi skills                          # catalogue, skills actives, suggestions
sayrhazi skills --action info --id design-foundations
sayrhazi skills --action enable --id design-foundations
sayrhazi skills --action disable --id design-foundations
```

`enable` retire l'id de `disabled`, `disable` le retire de `enabled`.
`tunda sayrhazi` affiche aussi les skills actives et ignorees.

## Checklist

Ali declare dans `frontend.txt` les points des skills actives
(`checklist: {id: OK, autre: N/A}`). En scope `fullstack`, la checklist est lue
dans la section frontend de `fullstack.txt` (ligne machine dediee, jamais en
prose). Regles :

- etats autorises : `OK`, `KO`, `N/A` ; un point `required` non declare est une
  non-conformite ;
- un point obligatoire `KO` interdit `status: TERMINÉ` : Ali declare
  `BLOQUÉ` et explique ;
- Zawadi fait foi sur les points qu'elle verifie au rendu : son `KO` remplace
  le `OK` d'Ali et le renvoie en rework (`rework_front`) ;
- un resultat est perime des que le `task_id` change (le verdict QA d'une
  autre tache est ignore) ; apres une correction, la checklist est rejouee ;
- Hadji relit la coherence du rapport, sans remplacer la QA.

`tunda`/`checker` signalent les ecarts sans bloquer l'installation.

## Invalidation des verdicts

Les skills ne portent aucun verdict. Le verdict QA appartient a Zawadi
(`qa.txt`), la review et la securite a leurs roles. Une correction d'interface
relevee par la QA renvoie Ali en rework (`rework_front`).

## Etat actuel

Le mecanisme est livre en entier (D1, L2, L3, L4) : contrat, catalogue,
resolution explicite (avec `requires`/`conflicts`), manifeste et mise a jour
non destructive, commande `skills`, suggestions par `project.type`,
checklist partagee (autorite QA, peremption par `task_id`, blocage sur `KO`
obligatoire), affichage `tunda`, validation `checker`.

Catalogue livré :

- `planning` (Lawibrahim) : `plan-contract`, `intake-spec`, `exchange-contract` ;
- `design` (Ali) : `design-foundations`, `dashboard-ui`, `landing-ui`,
  `docs-portal-ui`, `playground-ui` ;
- `backend` (Bamse) : `backend-patterns`, `api-design`, `data-modeling` ;
- `review` (Hadji) : `review-quality`, `review-tests`, `review-architecture` ;
- `security` (Hifadhui) : `security-review`, `threat-model`, `web-hardening` ;
- `qa` (Zawadi) : `qa-visual`, `qa-functional`, `qa-accessibility`.

Pour activer des skills dans un projet :

```yaml
skills:
  mode: manuel
  enabled: [design-foundations, dashboard-ui]
```

## Ecrire une skill

1. Creer `core/skills/<domaine>/<id>/{skill.yaml,instructions.md}`.
2. Respecter `core/skills/README.md` : pas de nom de projet en dur, pas de
   permission, pas de secret, budget de lignes declare.
3. Valider : `python engine/checker.py <projet>` et `python tests/test_core.py`.
4. Mettre a jour `CHANGELOG.md`.
