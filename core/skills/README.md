# Skills du noyau Sayrhazi

Chaque skill est un module de doctrine autonome, range sous
`core/skills/<domaine>/<id-de-skill>/` :

```text
skill.yaml        # contrat (voir core/schemas/skill.schema.yaml)
instructions.md   # doctrine en francais, sans nom de projet en dur
checklist.yaml    # optionnel : points de sortie (verifier, required)
```

Domaines : `planning` (Nasuya), `design` (Ali), `backend` (Bamse),
`review` (Hadji), `security` (Hifadhui), `qa` (Zawadi).

## Regles d'ecriture

- Identifiant stable en kebab-case anglais ; contenu en francais avec
  typographie correcte.
- `agents` exprime des roles stables (`build-front`, `build-back`, ...),
  jamais un nom d'affichage.
- Une skill ne declare ni permission, ni contrat de rapport, ni statut,
  ni secret, ni chemin machine en dur.
- Une skill reste courte et dense : `budget_lines` borne son cout en contexte.
- Chaque valeur visuelle renvoie a une source (reference ou contrainte du
  projet) ; aucun asset externe n'est copie.

## Validation

```bash
yarn build && node dist/cli/main.js check <projet>
yarn test
```

Le catalogue est valide par `engine/skills/registry.ts` (`validateSkill`,
`loadCatalog`) et affiche par `tunda sayrhazi`. Reference utilisateur :
`docs/skills.md`.
