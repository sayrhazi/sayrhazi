#!/usr/bin/env python3
"""Skills Sayrhazi - contrat, catalogue, resolution et installation (D1/L2).

Une skill est un module de doctrine declaratif (`skill.yaml` + `instructions.md`)
propre a un domaine et a des roles. Aucune selection automatique : les skills
viennent du plan (`skills: ...`) ou de `skills.enabled`, et `skills.disabled`
est absolu. Une skill inconnue est signalee et ignoree, comme une etape de
workflow inconnue. Stdlib uniquement.

Reference normative : core/schemas/skill.schema.yaml, docs/skills.md.
"""
from __future__ import annotations

import re
from pathlib import Path

try:
    from report import ROLES, normalize_role
except ImportError:  # pragma: no cover
    ROLES = ("architect", "build-front", "build-back", "reviewer", "security", "qa")

    def normalize_role(value) -> str:  # type: ignore
        return str(value or "").strip().lower()

try:
    from sayrhazi_config import parse_simple_yaml
except ImportError:  # pragma: no cover
    parse_simple_yaml = None  # type: ignore

try:
    from report import parse_report
except ImportError:  # pragma: no cover
    parse_report = None  # type: ignore

try:
    from workflow import parse_workflow
except ImportError:  # pragma: no cover
    parse_workflow = None  # type: ignore

try:
    from report import normalize_status
except ImportError:  # pragma: no cover
    def normalize_status(value) -> str:  # type: ignore
        return str(value or "").strip().upper().replace("_", " ")

try:
    from fullstack import read_fullstack
except ImportError:  # pragma: no cover
    read_fullstack = None  # type: ignore

DOMAINS = ("planning", "design", "backend", "review", "security", "qa")
ACTIVATIONS = ("explicite",)
CHECKLIST_STATES = ("OK", "KO", "N/A")
SKILL_ID_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
KNOWN_FIELDS = ("id", "name", "domain", "description", "agents", "activation",
                "budget_lines", "requires", "conflicts")
MANIFEST_NAME = ".sayrhazi-managed.yaml"

# Suggestion affichee par `tunda` : jamais chargee automatiquement.
SUGGESTED_BY_TYPE = {
    "application": ["design-foundations", "dashboard-ui"],
    "website": ["design-foundations", "landing-ui"],
    "api": ["design-foundations", "docs-portal-ui"],
    "library": ["design-foundations", "playground-ui"],
}


def as_list(value) -> list[str]:
    """Normalise une valeur YAML (liste flow, chaine, absente) en liste de chaines."""
    if value is None:
        return []
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    return [str(value).strip()] if str(value).strip() else []


def validate_skill(data: dict) -> list[str]:
    """Valide un skill.yaml parse. Retourne les violations."""
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["skill : mapping attendu"]
    skill_id = data.get("id")
    if not isinstance(skill_id, str) or not SKILL_ID_RE.match(skill_id):
        errors.append(f"id `{skill_id}` invalide (kebab-case attendu)")
    for field in ("name", "description"):
        value = data.get(field)
        if not isinstance(value, str) or not value.strip():
            errors.append(f"{field} requis (chaine non vide)")
    domain = data.get("domain")
    if domain not in DOMAINS:
        errors.append(f"domain `{domain}` inconnu (attendu : {list(DOMAINS)})")
    agents = data.get("agents")
    if not isinstance(agents, list) or not agents:
        errors.append("agents requis (liste non vide)")
    else:
        for name in agents:
            if normalize_role(name) not in ROLES:
                errors.append(f"agent `{name}` inconnu (attendu : {list(ROLES)})")
    if data.get("activation") not in ACTIVATIONS:
        errors.append(f"activation `{data.get('activation')}` inconnue (attendu : {list(ACTIVATIONS)})")
    budget = data.get("budget_lines")
    if budget is not None and (not isinstance(budget, int) or isinstance(budget, bool) or budget < 1):
        errors.append("budget_lines doit etre un entier >= 1")
    for field in ("requires", "conflicts"):
        value = data.get(field)
        if value is not None:
            if not isinstance(value, list):
                errors.append(f"{field} doit etre une liste d'identifiants")
            else:
                for item in value:
                    if not isinstance(item, str) or not SKILL_ID_RE.match(item):
                        errors.append(f"{field} : identifiant `{item}` invalide")
    for key in data:
        if key not in KNOWN_FIELDS:
            errors.append(f"champ inattendu `{key}`")
    return errors


def load_catalog(skills_root: Path) -> tuple[dict, list[str]]:
    """Charge `<domaine>/<id>/skill.yaml` (et `local/<id>/`). Retourne ({id: skill}, notes).

    Une skill illisible ou invalide est signalee et ignoree. En cas d'identifiant
    duplique, la skill geree gagne et la locale est signalee. Chaque entree
    contient les champs du YAML, plus `instructions` (chemin) et `lines`.
    """
    catalog: dict = {}
    notes: list[str] = []
    root = Path(skills_root)
    if parse_simple_yaml is None:
        return catalog, ["skills : parseur YAML indisponible"]
    if not root.is_dir():
        return catalog, []
    paths = sorted(root.glob("*/*/skill.yaml"),
                   key=lambda p: (0 if p.parent.parent.name in DOMAINS else 1, str(p)))
    for path in paths:
        try:
            data, err = parse_simple_yaml(path.read_text(encoding="utf-8", errors="replace"))
        except OSError as exc:
            notes.append(f"skills : {path} illisible ({exc})")
            continue
        if err:
            notes.append(f"skills : {path} illisible ({err})")
            continue
        problems = validate_skill(data)
        if problems:
            notes.append(f"skills : {path} ignoree ({problems[0]})")
            continue
        skill_id = data["id"]
        if skill_id in catalog:
            notes.append(f"skills : id `{skill_id}` duplique ({path}), ignore au profit de la version geree")
            continue
        instructions = path.parent / "instructions.md"
        lines = 0
        if instructions.is_file():
            lines = len(instructions.read_text(encoding="utf-8", errors="replace").splitlines())
        else:
            notes.append(f"skills : `{skill_id}` sans instructions.md")
        checklist: list[dict] = []
        checklist_path = path.parent / "checklist.yaml"
        if checklist_path.is_file():
            checklist, checklist_notes = load_checklist(checklist_path)
            notes.extend(checklist_notes)
        data = dict(data)
        data["instructions"] = str(instructions)
        data["lines"] = lines
        data["checklist_items"] = checklist
        catalog[skill_id] = data
    return catalog, notes


def plan_skills(plan_text: str) -> list[str]:
    """Ids declares par `skills:` dans plan.txt (liste flow ou lignes `- `)."""
    if not plan_text or parse_report is None:
        return []
    raw = parse_report(plan_text).get("skills") or []
    if isinstance(raw, str):
        raw = [p.strip() for p in raw.strip("[]").split(",") if p.strip()]
    return as_list(raw)


def resolve_skills(catalog: dict, config: dict | None, plan_ids: list[str],
                   agent: str) -> tuple[list[dict], list[str]]:
    """Skills actives pour `agent`, dans un ordre deterministe, et notes.

    Regles : section absente ou `mode: off` -> rien ; sinon `enabled` et les
    ids du plan ; `requires` est developpe, `disabled` est absolu (une
    dependance desactivee est un conflit signale, jamais reintroduite) ;
    `conflicts` est arbitre par ordre deterministe (explicite d'abord) ;
    une skill inconnue ou non applicable au role est signalee et ignoree.
    """
    notes: list[str] = []
    config = config if isinstance(config, dict) else {}
    mode = str(config.get("mode") or "off").strip().lower()
    plan_ids = as_list(plan_ids)
    if mode == "off":
        if plan_ids or as_list(config.get("enabled")):
            notes.append("skills : mode off, aucune skill chargee")
        return [], notes
    if mode != "manuel":
        notes.append(f"skills : mode `{mode}` inconnu, aucune skill chargee")
        return [], notes

    explicit: list[str] = []
    for skill_id in plan_ids + as_list(config.get("enabled")):
        if skill_id not in explicit:
            explicit.append(skill_id)
    order: list[str] = list(explicit)
    required_by: dict[str, list[str]] = {}
    queue = list(explicit)
    while queue:
        skill_id = queue.pop(0)
        skill = catalog.get(skill_id)
        if not skill:
            continue
        for dep in as_list(skill.get("requires")):
            required_by.setdefault(dep, []).append(skill_id)
            if dep not in order:
                order.append(dep)
                queue.append(dep)

    disabled = set(as_list(config.get("disabled")))
    wanted = [skill_id for skill_id in order if skill_id not in disabled]
    for skill_id in order:
        if skill_id not in disabled:
            continue
        parents = [parent for parent in required_by.get(skill_id, []) if parent in wanted]
        if parents:
            for parent in parents:
                notes.append(f"skills : conflit, `{skill_id}` requise par `{parent}` "
                             f"mais desactivee (disabled)")
        else:
            notes.append(f"skills : `{skill_id}` desactivee (disabled), ignoree")

    def priority(skill_id: str):
        skill = catalog.get(skill_id) or {}
        domain = skill.get("domain")
        return (0 if skill_id in explicit else 1,
                DOMAINS.index(domain) if domain in DOMAINS else len(DOMAINS),
                skill_id)

    role = normalize_role(agent)
    active: list[dict] = []
    kept: set[str] = set()
    for skill_id in sorted(dict.fromkeys(wanted), key=priority):
        skill = catalog.get(skill_id)
        if skill is None:
            notes.append(f"skills : `{skill_id}` inconnue, ignoree")
            continue
        if role not in [normalize_role(a) for a in as_list(skill.get("agents"))]:
            notes.append(f"skills : `{skill_id}` non applicable a {role}, ignoree")
            continue
        conflicts = sorted(set(as_list(skill.get("conflicts"))) & kept)
        if conflicts:
            notes.append(f"skills : `{skill_id}` en conflit avec {conflicts}, ignoree")
            continue
        budget = skill.get("budget_lines")
        if isinstance(budget, int) and skill.get("lines", 0) > budget:
            notes.append(f"skills : `{skill_id}` depasse son budget "
                         f"({skill['lines']} > {budget} lignes)")
        active.append(skill)
        kept.add(skill_id)
    active.sort(key=lambda s: (DOMAINS.index(s["domain"]) if s.get("domain") in DOMAINS else len(DOMAINS),
                               s["id"]))
    return active, notes


def suggested_skills(project_type: str | None, catalog: dict) -> list[str]:
    """Skills suggerees pour un type de projet (affichage seulement)."""
    return [sid for sid in SUGGESTED_BY_TYPE.get(str(project_type or ""), []) if sid in catalog]


def project_type_from_text(config_text: str) -> str | None:
    """`project.type` de sayrhazi.yaml, ou None."""
    if parse_simple_yaml is None or not config_text:
        return None
    data, err = parse_simple_yaml(config_text)
    if err or not isinstance(data, dict) or not isinstance(data.get("project"), dict):
        return None
    return data["project"].get("type")


def config_from_text(config_text: str) -> dict:
    """Section `skills` de sayrhazi.yaml (mapping vide si absente)."""
    if parse_simple_yaml is None or not config_text:
        return {}
    data, err = parse_simple_yaml(config_text)
    if err or not isinstance(data, dict):
        return {}
    section = data.get("skills")
    return section if isinstance(section, dict) else {}


# --- Manifeste et installation non destructive -------------------------------

def load_manifest(skills_root: Path) -> list[str]:
    """Liste triee des skills gerees par Sayrhazi (`.sayrhazi-managed.yaml`)."""
    path = Path(skills_root) / MANIFEST_NAME
    if parse_simple_yaml is None or not path.is_file():
        return []
    try:
        data, err = parse_simple_yaml(path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return []
    if err or not isinstance(data, dict):
        return []
    return sorted(dict.fromkeys(as_list(data.get("managed"))))


def save_manifest(skills_root: Path, managed: list[str]) -> Path:
    """Ecrit le manifeste des skills gerees."""
    root = Path(skills_root)
    root.mkdir(parents=True, exist_ok=True)
    path = root / MANIFEST_NAME
    items = ", ".join(sorted(dict.fromkeys(managed)))
    path.write_text(f"managed: [{items}]\n", encoding="utf-8")
    return path


def install_skills(core_root: Path, project_root: Path) -> list[str]:
    """Installe ou rafraichit les skills du noyau. Retourne les messages.

    Regles : une skill geree (manifeste) est remplacee par la version du noyau ;
    un dossier du meme identifiant mais non gere est deplace vers `local/`
    (jamais supprime) ; `local/` n'est jamais touche ; une skill geree absente
    du noyau est conservee et signalee.
    """
    import shutil
    messages: list[str] = []
    source = Path(core_root) / "core" / "skills"
    target_root = Path(project_root) / ".opencode" / "skills"
    manifest = load_manifest(target_root)
    kernel: list[str] = []
    if source.is_dir():
        for skill_yaml in sorted(source.glob("*/*/skill.yaml")):
            src_dir = skill_yaml.parent
            key = f"{src_dir.parent.name}/{src_dir.name}"
            kernel.append(key)
            dst = target_root / src_dir.parent.name / src_dir.name
            if dst.exists() and key in manifest:
                shutil.rmtree(dst)
                messages.append(f"{key} (mis a jour)")
            elif dst.exists():
                local_root = target_root / "local"
                local_root.mkdir(parents=True, exist_ok=True)
                dest = local_root / src_dir.name
                n = 1
                while dest.exists():
                    n += 1
                    dest = local_root / f"{src_dir.name}-{n}"
                shutil.move(str(dst), str(dest))
                messages.append(f"{key} : copie locale deplacee vers local/{dest.name}")
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(src_dir, dst)
            if key not in manifest:
                manifest.append(key)
                messages.append(key)
    for key in sorted(manifest):
        if key not in kernel:
            messages.append(f"{key} : absente du noyau, conservee")
    if manifest:
        save_manifest(target_root, manifest)
    return messages


# --- Edition de sayrhazi.yaml (CLI skills enable/disable) ---------------------

def _flow_list(items: list[str]) -> str:
    return "[" + ", ".join(items) + "]"


def edit_skill_list(config_text: str, key: str, skill_id: str,
                    add: bool) -> tuple[str, str | None]:
    """Ajoute ou retire `skill_id` de `skills.<key>`. Retourne (texte, erreur).

    Idempotent : retirer un id absent ne change rien. N'active jamais
    `mode` implicitement ; `enable` cree la section si elle manque.
    """
    if key not in ("enabled", "disabled"):
        return config_text, f"cle inconnue `{key}`"
    if not SKILL_ID_RE.match(skill_id or ""):
        return config_text, f"identifiant `{skill_id}` invalide"
    lines = config_text.splitlines(keepends=True)
    skills_idx = key_idx = None
    for i, line in enumerate(lines):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent == 0:
            if skills_idx is not None:
                break
            if stripped.startswith("skills:"):
                skills_idx = i
        elif skills_idx is not None and indent == 2 and stripped.startswith(key + ":"):
            key_idx = i
            break
    current: list[str] = []
    if key_idx is not None:
        raw = lines[key_idx].split(":", 1)[1].strip()
        raw = raw.split("#", 1)[0].strip()
        if raw.startswith("[") and raw.endswith("]"):
            current = [p.strip().strip("'\"") for p in raw[1:-1].split(",") if p.strip()]
    if add:
        if skill_id in current:
            return config_text, None
        current.append(skill_id)
    else:
        if skill_id not in current:
            return config_text, None
        current = [item for item in current if item != skill_id]
    eol = "\n"
    if key_idx is not None:
        ending = lines[key_idx][len(lines[key_idx].rstrip("\r\n")):]
        lines[key_idx] = f"  {key}: {_flow_list(current)}{ending}"
        return "".join(lines), None
    if not add and skills_idx is None:
        return config_text, None
    if skills_idx is None:
        suffix = "" if config_text.endswith("\n") or not config_text else eol
        return (config_text + suffix +
                f"skills:{eol}  mode: manuel{eol}  {key}: {_flow_list(current)}{eol}"), None
    insert = f"  {key}: {_flow_list(current)}{eol}"
    mode_idx = None
    for i in range(skills_idx + 1, len(lines)):
        line = lines[i]
        if line.strip() and len(line) - len(line.lstrip(" ")) == 0:
            break
        if line.strip().startswith("mode:"):
            mode_idx = i
            break
    pos = (mode_idx + 1) if mode_idx is not None else skills_idx + 1
    lines.insert(pos, insert)
    return "".join(lines), None


def set_skill_mode(config_text: str, mode: str) -> tuple[str, str | None]:
    """Force `skills.mode`. Retourne (texte, erreur). Cree la section si absente."""
    if mode not in ("manuel", "off"):
        return config_text, f"mode inconnu `{mode}`"
    lines = config_text.splitlines(keepends=True)
    skills_idx = mode_idx = None
    for i, line in enumerate(lines):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent == 0:
            if skills_idx is not None:
                break
            if stripped.startswith("skills:"):
                skills_idx = i
        elif skills_idx is not None and indent == 2 and stripped.startswith("mode:"):
            mode_idx = i
            break
    if mode_idx is not None:
        ending = lines[mode_idx][len(lines[mode_idx].rstrip("\r\n")):]
        lines[mode_idx] = f"  mode: {mode}{ending}"
        return "".join(lines), None
    if skills_idx is not None:
        lines.insert(skills_idx + 1, f"  mode: {mode}\n")
        return "".join(lines), None
    eol = "\n"
    suffix = "" if config_text.endswith("\n") or not config_text else eol
    return config_text + suffix + f"skills:{eol}  mode: {mode}{eol}", None


def load_checklist(path: Path) -> tuple[list[dict], list[str]]:
    """Charge un checklist.yaml (`items: - id, label, verifier, required`)."""
    notes: list[str] = []
    if parse_workflow is None:
        return [], [f"checklist {path} : parseur YAML indisponible"]
    try:
        data, err = parse_workflow(Path(path).read_text(encoding="utf-8", errors="replace"))
    except OSError as exc:
        return [], [f"checklist {path} illisible ({exc})"]
    if err:
        return [], [f"checklist {path} illisible ({err})"]
    raw = data.get("items") if isinstance(data, dict) else None
    if not isinstance(raw, list):
        return [], [f"checklist {path} : `items` requis (liste)"]
    items: list[dict] = []
    seen: set[str] = set()
    for i, item in enumerate(raw):
        if not isinstance(item, dict):
            notes.append(f"checklist {path} : items[{i}] ignore (mapping attendu)")
            continue
        item_id = item.get("id")
        if not isinstance(item_id, str) or not SKILL_ID_RE.match(item_id):
            notes.append(f"checklist {path} : items[{i}] id `{item_id}` invalide, ignore")
            continue
        if item_id in seen:
            notes.append(f"checklist {path} : id `{item_id}` duplique, ignore")
            continue
        seen.add(item_id)
        verifier = [normalize_role(a) for a in as_list(item.get("verifier"))]
        for role in verifier:
            if role not in ROLES:
                notes.append(f"checklist {path} : verificateur `{role}` inconnu")
        items.append({"id": item_id,
                      "label": str(item.get("label") or ""),
                      "verifier": verifier,
                      "required": bool(item.get("required", False))})
    return items, notes


def checklist_items(active_skills: list[dict]) -> list[dict]:
    """Fusionne les checklists des skills actives (dedup par id)."""
    merged: dict[str, dict] = {}
    for skill in active_skills:
        for item in skill.get("checklist_items") or []:
            current = merged.get(item["id"])
            if current is None:
                merged[item["id"]] = dict(item, skills=[skill["id"]])
                continue
            current["required"] = current["required"] or item["required"]
            current["skills"].append(skill["id"])
            for role in item["verifier"]:
                if role not in current["verifier"]:
                    current["verifier"].append(role)
    return [merged[key] for key in sorted(merged)]


def normalize_checklist(value) -> dict[str, str]:
    """Normalise une checklist declaree (mapping flow parsee, chaine ou liste)."""
    result: dict[str, str] = {}
    if isinstance(value, dict):
        raw = value
    elif isinstance(value, str):
        text = value.strip().strip("{}")
        raw = {}
        for part in text.split(","):
            if ":" in part:
                key, _, state = part.partition(":")
                raw[key.strip()] = state.strip()
    elif isinstance(value, list):
        raw = {}
        for part in value:
            if ":" in str(part):
                key, _, state = str(part).partition(":")
                raw[key.strip()] = state.strip()
    else:
        raw = {}
    for key, state in raw.items():
        result[str(key).strip()] = str(state).strip().upper()
    return result


def validate_checklist(items: list[dict], declared, stage_status: str | None = None) -> list[str]:
    """Verifie une checklist declaree contre les points des skills actives."""
    errors: list[str] = []
    states = normalize_checklist(declared)
    known = {item["id"] for item in items}
    for item_id, state in states.items():
        if item_id not in known:
            errors.append(f"checklist `{item_id}` inconnu des skills actives")
        elif state not in CHECKLIST_STATES:
            errors.append(f"checklist `{item_id}` : état `{state}` invalide "
                          f"(attendu : {list(CHECKLIST_STATES)})")
    fini = normalize_status(stage_status or "") == "TERMINÉ"
    for item in items:
        if item.get("required") and item["id"] not in states:
            errors.append(f"checklist : point requis `{item['id']}` non déclaré")
        if item.get("required") and states.get(item["id"]) == "KO" and fini:
            errors.append(f"checklist : `{item['id']}` KO interdit le statut TERMINÉ "
                          f"(BLOQUÉ attendu)")
    return errors


def qa_checklist(items: list[dict], ali_declared, qa_declared) -> tuple[dict, list[str]]:
    """Checklist effective : Zawadi fait foi sur les points qu'elle vérifie."""
    final = normalize_checklist(ali_declared)
    qa_states = normalize_checklist(qa_declared)
    notes: list[str] = []
    for item in items:
        if "qa" not in item.get("verifier", []) or item["id"] not in qa_states:
            continue
        previous = final.get(item["id"])
        state = qa_states[item["id"]]
        if previous and previous != state:
            notes.append(f"checklist : `{item['id']}` Ali {previous} / Zawadi {state} "
                         f"- le verdict QA fait foi")
        final[item["id"]] = state
    return final, notes


def _read_report(path: Path) -> dict | None:
    if parse_report is None or not Path(path).is_file():
        return None
    try:
        data = parse_report(Path(path).read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return None
    return data if "task_id" in data else None


def _read_fullstack_frontend(resume: Path) -> dict | None:
    """Rapport Ali depuis la section frontend de fullstack.txt (scope fullstack).

    Tolere l'ancienne forme : bloc machine avant l'en-tete de section (lu dans
    les headers partages). Retourne {task_id, status, checklist} ou None.
    """
    path = resume / "fullstack.txt"
    if read_fullstack is None or parse_report is None or not path.is_file():
        return None
    try:
        headers, sections = read_fullstack(path)
    except Exception:
        return None
    parsed = parse_report("\n".join(sections.get("frontend") or []))
    task_id = parsed.get("task_id") or headers.get("task_id")
    if not task_id:
        return None
    status = (parsed.get("stage_status") or parsed.get("status")
              or headers.get("stage_status") or headers.get("status"))
    checklist = parsed.get("checklist")
    if checklist is None:
        checklist = headers.get("checklist")
    return {"task_id": str(task_id), "status": status, "checklist": checklist}


def _ali_report(opencode: Path) -> dict | None:
    """Rapport Ali autoritaire : section fullstack si scope fullstack, sinon frontend.txt."""
    resume = Path(opencode) / "resume"
    plan = _read_report(resume / "plan.txt")
    front = _read_report(resume / "frontend.txt")
    if plan is not None and str(plan.get("scope") or "").strip().lower() == "fullstack":
        section = _read_fullstack_frontend(resume)
        if section is not None:
            merged = dict(front or {})
            for key in ("task_id", "status", "checklist"):
                if section.get(key) not in (None, "", [], {}):
                    merged[key] = section[key]
            return merged if "task_id" in merged else section
    return front


def checklist_notes(opencode: Path, catalog: dict, config: dict | None,
                    plan_ids: list[str]) -> list[str]:
    """Notes de checklist du task actif (Ali + autorite QA), sans blocage.

    Un verdict QA d'un autre `task_id` est périmé et ignoré.
    """
    notes: list[str] = []
    active, _ = resolve_skills(catalog, config, plan_ids, "build-front")
    items = checklist_items(active)
    if not items:
        return notes
    resume = Path(opencode) / "resume"
    ali = _ali_report(opencode)
    if ali is None:
        return notes
    qa = _read_report(resume / "qa.txt")
    qa_declared = None
    if qa is not None:
        if str(qa.get("task_id")) == str(ali.get("task_id")):
            qa_declared = qa.get("checklist")
        else:
            notes.append("checklist : verdict QA d'une autre tâche ignoré (périmé)")
    final, qa_notes = qa_checklist(items, ali.get("checklist"), qa_declared)
    notes.extend(qa_notes)
    notes.extend(validate_checklist(items, final, ali.get("status")))
    return notes


def summary_lines(catalog: dict, config: dict | None, plan_ids: list[str]) -> list[str]:
    """Lignes lisibles pour `tunda` : skills actives par role puis notes."""
    lines: list[str] = []
    all_notes: list[str] = []
    for role in ROLES:
        active, notes = resolve_skills(catalog, config, plan_ids, role)
        all_notes.extend(notes)
        if active:
            names = ", ".join(s["id"] for s in active)
            lines.append(f"  {role} : {names}")
    for note in dict.fromkeys(all_notes):
        if "non applicable" in note:
            continue  # attendu quand une skill cible un autre role
        lines.append(f"  {note}")
    return lines
