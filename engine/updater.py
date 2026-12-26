#!/usr/bin/env python3
"""Update Sayrhazi - met a jour agents + migre la config.

Copie les fichiers pilotes par le noyau (agent/*.md) avec ecrasement.
Nettoie les anciens fichiers runtime/dashboard copies par les versions
precedentes. Migre `.opencode/sayrhazi.yaml` en douceur : cles manquantes du
template ajoutees (avec backup horodate dans backup/), valeurs existantes
jamais ecrasees, ligne `version:` alignee sur le noyau. Merge aussi les regles
par defaut manquantes dans `.opencode/opencode.json` (question/external_directory
a `ask`, serveurs MCP du template absents avec leur refus global ; pret a
l'emploi, valeurs existantes jamais ecrasees). Preserve le
reste (AGENTS.md, resume/, history/, features/). Signale les agent/*.md orphelins.

Usage :
    python update-sayrhazi.py [--project .]

Sorties ASCII uniquement (console Windows PS 5.1). Exit 0 = OK, 2 = NON INSTALLE.
"""
from __future__ import annotations

import argparse
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from agent_sync import read_model, write_model, sync_home_opencode
from gitignore import ensure_gitignore
from permissions import mcp_servers, permission_pairs
from skill_registry import install_skills

VERSION_RE = re.compile(r'^\s*version:\s*"([^"]+)"\s*(#.*)?$', re.MULTILINE)
TOP_KEY_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*):")


def read_version(yaml_path: Path) -> str | None:
    try:
        m = VERSION_RE.search(yaml_path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return None
    return m.group(1).strip() if m else None


def template_block(tmpl_lines: list[str], key: str) -> list[str]:
    """Extrait le bloc `key:` du template (jusqu'a la prochaine cle top-level)."""
    out: list[str] = []
    inside = False
    for line in tmpl_lines:
        if not inside:
            if TOP_KEY_RE.match(line) and line.split(":")[0] == key:
                inside = True
                out.append(line)
        else:
            if TOP_KEY_RE.match(line):
                break
            out.append(line)
    while out and not out[-1].strip():
        out.pop()
    return out


def migrate_config(inst_path: Path, tmpl_path: Path, history_dir: Path) -> tuple[list[str], str | None, list[str]]:
    """Ajoute les cles manquantes sans ecraser. Retourne (ajouts, backup, alertes)."""
    inst_lines = inst_path.read_text(encoding="utf-8", errors="replace").splitlines()
    tmpl_lines = tmpl_path.read_text(encoding="utf-8", errors="replace").splitlines()
    added: list[str] = []
    warns: list[str] = []
    changed = False

    def has(pat: str) -> bool:
        return any(re.search(pat, l) for l in inst_lines)

    # 1. Ancienne cle `database:` -> 3 nouvelles cles (valeur reprise si nom reel).
    if not has(r"^\s*database_type\s*:") and has(r"^\s*database\s*:"):
        idx = next(i for i, l in enumerate(inst_lines) if re.search(r"^\s*database\s*:", l))
        old_val = inst_lines[idx].split(":", 1)[1].split("#", 1)[0].strip().strip("\"'")
        new_block = [l for l in template_block(tmpl_lines, "technical") if re.search(r"^\s*database_(type|driver|name)\s*:", l)]
        if new_block:
            if old_val.lower() not in ("", "none", "null", "~"):
                new_block = [re.sub(r"^(\s*database_name\s*:).*", r"\1 " + old_val, l) if re.search(r"^\s*database_name\s*:", l) else l for l in new_block]
                warns.append(f"ancienne cle database={old_val} reprise comme database_name (a verifier)")
            inst_lines[idx:idx + 1] = new_block
            added.append("technical.database_type/driver/name (remplace database:)")
            changed = True

    # 1b. Roles stables : `designer`/`builder` -> `builder-front`/`builder-back`.
    def val(line: str) -> str:
        return line.split(":", 1)[1].split("#", 1)[0].strip().strip("\"'")

    def find(pattern: str) -> int | None:
        return next((i for i, l in enumerate(inst_lines) if re.match(pattern, l)), None)

    designer_idx = find(r"^\s*designer\s*:")
    builder_idx = find(r"^\s*builder\s*:")
    designer_val = val(inst_lines[designer_idx]) if designer_idx is not None else None
    builder_val = val(inst_lines[builder_idx]) if builder_idx is not None else None

    if builder_idx is not None:
        if not has(r"^\s*builder-back\s*:"):
            inst_lines[builder_idx] = re.sub(r"^(\s*)builder\s*:", r"\1builder-back:", inst_lines[builder_idx])
            added.append("agents.builder-back (ancienne cle builder renommee)")
        else:
            inst_lines[builder_idx] = None
            added.append("agents.builder (cle legacy retiree, builder-back deja present)")
            if builder_val:
                warns.append(f"ancienne cle builder={builder_val} ignoree (builder-back deja present)")
        changed = True

    if designer_idx is not None:
        inst_lines[designer_idx] = None
        added.append("agents.designer (cle legacy retiree)")
        changed = True

    inst_lines = [l for l in inst_lines if l is not None]

    if not has(r"^\s*builder-front\s*:"):
        front_val = designer_val
        if not front_val:
            for tmpl_line in tmpl_lines:
                if re.match(r"^\s*builder-front\s*:", tmpl_line):
                    front_val = val(tmpl_line)
                    break
        if front_val:
            anchor = find(r"^\s*builder-back\s*:")
            if anchor is None:
                anchor = find(r"^\s*architect\s*:")
            inst_lines.insert(anchor if anchor is not None else 0, f"  builder-front: {front_val}")
            added.append("agents.builder-front (ajoutee depuis designer)" if designer_val
                         else "agents.builder-front (cle ajoutee depuis le template)")
            changed = True

    # 2. Sections top-level du template integralement absentes -> ajout.
    inst_tops = {m.group(1) for l in inst_lines if (m := TOP_KEY_RE.match(l))}
    tmpl_tops = [m.group(1) for l in tmpl_lines if (m := TOP_KEY_RE.match(l))]
    for key in tmpl_tops:
        if key in ("workflow",) or key in inst_tops:
            continue
        block = template_block(tmpl_lines, key)
        if block:
            anchor = next((i for i, l in enumerate(inst_lines) if TOP_KEY_RE.match(l) and tmpl_tops.index(l.split(":")[0]) > tmpl_tops.index(key)), len(inst_lines))
            inst_lines[anchor:anchor] = ([""] if inst_lines and inst_lines[anchor - 1].strip() else []) + block + [""]
            added.append(key + " (section ajoutee)")
            changed = True
            inst_tops.add(key)

    backup = None
    if changed:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        history_dir.mkdir(parents=True, exist_ok=True)
        backup = str(history_dir / f"sayrhazi-backup-{stamp}.yaml")
        shutil.copy2(inst_path, backup)
        inst_path.write_text("\n".join(inst_lines) + "\n", encoding="utf-8")
    return added, backup, warns


def _merged_opencode_defaults(payload: dict) -> list[str]:
    """Renvoie les ajouts à faire et modifie payload sur place.

    Respecte le format présent dans le fichier : règles ordonnées V2
    (`permissions`) si elles existent, sinon l'ancien objet `permission` (V1,
    encore accepté). Aucune migration forcée de la configuration utilisateur.
    """
    added: list[str] = []
    rules = payload.get("permissions")
    if isinstance(rules, list):
        for action, effect in (("external_directory", "ask"), ("question", "ask")):
            if not any(isinstance(r, dict) and r.get("action") == action for r in rules):
                rules.append({"action": action, "resource": "*", "effect": effect})
                added.append(f"permissions {action} = {effect!r}")
        return added
    perm = payload.setdefault("permission", {})
    defaults = {
        "external_directory": "ask",
        "question": "ask",
    }
    for key, value in defaults.items():
        if key not in perm:
            perm[key] = value
            added.append(f"permission.{key} = {value!r}")
    return added


def _merged_mcp_defaults(payload: dict, template: dict) -> list[str]:
    """Propage les serveurs MCP du template absents du projet (+ refus globaux).

    Le bloc serveurs est normalisé sous `mcp.servers` (forme du template,
    acceptée par OpenCode V1) : les entrées directes V1 y sont déplacées et
    `enabled: false` devient `disabled: true`, valeurs préservées. Les règles
    de permission gardent le format déjà présent (`permissions` V2 ou objet
    `permission` V1). Jamais d'écrasement : un serveur déjà déclaré (même
    désactivé) et une règle déjà présente pour l'action restent tels quels.
    """
    added: list[str] = []
    if not isinstance(template, dict):
        return added
    tmpl_mcp = template.get("mcp")
    tmpl_servers = tmpl_mcp.get("servers") if isinstance(tmpl_mcp, dict) else None
    if not isinstance(tmpl_servers, dict):
        tmpl_servers = ({k: v for k, v in tmpl_mcp.items() if k != "timeout"}
                        if isinstance(tmpl_mcp, dict) else {})
    mcp = payload.get("mcp")
    if isinstance(mcp, dict) and any(k not in ("servers", "timeout") for k in mcp):
        servers: dict = {}
        extra: dict = {}
        declared: dict = {}
        for key, val in mcp.items():
            if key == "servers" and isinstance(val, dict):
                declared = val
            elif key != "timeout" and isinstance(val, dict):
                servers[key] = val
            else:
                extra[key] = val
        servers.update(declared)
        for cfg in servers.values():
            if isinstance(cfg, dict) and "enabled" in cfg:
                if cfg.get("enabled") is False and "disabled" not in cfg:
                    cfg["disabled"] = True
                del cfg["enabled"]
        mcp = {**extra, "servers": servers}
        payload["mcp"] = mcp
        added.append("mcp normalise sous mcp.servers")
    existing = set(mcp_servers(payload))
    for name, cfg in tmpl_servers.items():
        if name in existing:
            continue
        if not isinstance(mcp, dict):
            mcp = {"servers": {}}
            payload["mcp"] = mcp
        elif not isinstance(mcp.get("servers"), dict):
            mcp["servers"] = {}
        mcp["servers"][name] = cfg
        existing.add(name)
        added.append(f"mcp server {name} (nouveau)")
    if not existing:
        return added
    pairs = permission_pairs(payload)
    rules = payload.get("permissions")
    for name in sorted(existing):
        action = name + "_*"
        if any(a == action for a, _ in pairs):
            continue
        if isinstance(rules, list):
            rules.append({"action": action, "resource": "*", "effect": "deny"})
        else:
            perm = payload.setdefault("permission", {})
            if not isinstance(perm, dict):
                continue
            perm[action] = "deny"
        pairs.append((action, "deny"))
        added.append(f"permission {action} = 'deny' (refus global)")
    return added


def migrate_opencode_json(opencode_path: Path, history_dir: Path,
                          template: dict | None = None) -> list[str]:
    """Ajoute les regles par defaut manquantes a .opencode/opencode.json.

    N'ecrase rien de ce que l'utilisateur a configure : seules les cles
    absentes sont ajoutees (avec backup des valeurs existantes non touchees).
    Retourne la liste des ajouts.
    """
    if not opencode_path.is_file():
        return []
    try:
        raw = opencode_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    try:
        import json
        payload = json.loads(raw)
    except Exception:
        return []
    if not isinstance(payload, dict):
        return []
    added = _merged_opencode_defaults(payload)
    if template is not None:
        added += _merged_mcp_defaults(payload, template)
    if not added:
        return []
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    history_dir.mkdir(parents=True, exist_ok=True)
    backup = history_dir / f"opencode-json-backup-{stamp}.json"
    shutil.copy2(opencode_path, backup)
    try:
        opencode_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    except OSError:
        shutil.copy2(backup, opencode_path)
        return []
    return added


def main() -> int:
    parser = argparse.ArgumentParser(description="Update Sayrhazi (agents + watcher)")
    parser.add_argument("--project", default=".", help="racine du projet a mettre a jour")
    args = parser.parse_args()

    try:
        core = Path(__file__).resolve().parent.parent
    except NameError:
        print("ERREUR : noyau Sayrhazi introuvable.")
        return 2
    if not (core / "runtimes" / "opencode" / "templates" / "sayrhazi.yaml").is_file():
        print("ERREUR : noyau Sayrhazi introuvable (templates/sayrhazi.yaml absent).")
        return 2

    root = Path(args.project).resolve()
    opencode = root / ".opencode"
    markers = {
        ".opencode/sayrhazi.yaml": (opencode / "sayrhazi.yaml").is_file(),
        ".opencode/agent": (opencode / "agent").is_dir(),
        "AGENTS.md": (root / "AGENTS.md").is_file(),
    }
    if not all(markers.values()):
        print("Sayrhazi n'est pas initialise dans : " + str(root))
        for marker, present in markers.items():
            if not present:
                print("  manquant : " + marker)
        print("Lancez d'abord l'installation (fonction `sayrhazi`), pas la mise a jour.")
        return 2

    before = read_version(opencode / "sayrhazi.yaml") or "(illisible)"
    tmpl_yaml = core / "runtimes" / "opencode" / "templates" / "sayrhazi.yaml"
    latest = read_version(tmpl_yaml) or "(inconnue)"

    for d in ("agent", "resume", "history", "features", "state", "backup"):
        (opencode / d).mkdir(parents=True, exist_ok=True)

    updated = 0
    adapter_agents = core / "runtimes" / "opencode" / "agents"
    for src in sorted(adapter_agents.glob("*.md")):
        dst = opencode / "agent" / src.name
        model = read_model(dst) if dst.is_file() else None
        shutil.copy2(src, dst)
        if model:
            write_model(dst, model)
        updated += 1

    # Propager aussi vers le dossier personnel OpenCode (~/.opencode/agent) :
    # c'est là qu'OpenCode lit le `model:` de chaque agent au lancement. La
    # fiche du projet fait foi (model inclus) ; le projet étant déjà à jour,
    # le dossier personnel reflète ses choix sur tout environnement. Un échec
    # ne doit pas faire échouer la mise à jour.
    try:
        updated += len(sync_home_opencode(root, core))
    except OSError as exc:
        print("Avertissement : synchronisation de ~/.opencode/agent impossible (" + str(exc) + ")")

    # Registre des fenêtres de contexte : créé seulement s'il est absent
    # (un projet peut vouloir sa propre table de modèles).
    models_registry = core / "core" / "runtime" / "models.yaml"
    if models_registry.is_file() and not (opencode / "models.yaml").is_file():
        shutil.copy2(models_registry, opencode / "models.yaml")
        updated += 1

    # Règles Semgrep par défaut : créées seulement si absentes (un projet
    # peut vouloir son propre jeu ; jamais écrasées).
    semgrep_rules = core / "runtimes" / "opencode" / "templates" / "semgrep.yml"
    semgrep_dest = opencode / "security" / "semgrep.yml"
    if semgrep_rules.is_file() and not semgrep_dest.is_file():
        semgrep_dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(semgrep_rules, semgrep_dest)
        print("  + security/semgrep.yml (regles Semgrep par defaut)")
        updated += 1

    # Skills du noyau : copiees si absentes, jamais ecrasees (les skills du
    # projet vivent dans .opencode/skills/local/).
    skills_installed = install_skills(core, root)
    if skills_installed:
        print("  + skills " + ", ".join(skills_installed))
        updated += len(skills_installed)

    # Nettoyage des anciens fichiers runtime/dashboard copies par les versions
    # precedentes (migration vers noyau installe). Prudent : uniquement les
    # fichiers noyau connus, jamais config/rapports/historique.
    legacy_py = ("watch-work.py", "services.py", "sayrhazi-modules.py",
                 "sayrhazi-serveur.py", "agent_sync.py", "watch-tui.py",
                 "watch-web.py")
    for name in legacy_py:
        path = opencode / name
        if path.is_file():
            try:
                path.unlink()
                print("  - (legacy) " + str(path.relative_to(root)))
            except OSError as exc:
                print("  ALERTE: suppression legacy impossible " + str(path) + " : " + str(exc))
    legacy_static = opencode / "static"
    if legacy_static.is_dir():
        try:
            shutil.rmtree(legacy_static)
            print("  - (legacy) " + str(legacy_static.relative_to(root)))
        except OSError as exc:
            print("  ALERTE: suppression legacy impossible " + str(legacy_static) + " : " + str(exc))
    # .gitignore de .opencode (OpenCode + Sayrhazi, idempotent).
    added_gitignore = ensure_gitignore(opencode)
    if added_gitignore:
        print("  + .gitignore " + ", ".join(added_gitignore))

    # workflow.yaml (Lot 2) : créé si absent, jamais touché sinon.
    tmpl_workflow = core / "runtimes" / "opencode" / "templates" / "workflow.yaml"
    if not (opencode / "workflow.yaml").is_file() and tmpl_workflow.is_file():
        shutil.copy2(tmpl_workflow, opencode / "workflow.yaml")
        print("workflow.yaml créé depuis le modèle (aucun existant à préserver).")

    print(f"Sayrhazi mis a jour : version projet={before} -> noyau={latest} (rapports et historique preserves).")
    print(f"Fichiers noyau recopies : {updated}.")

    added, backup, mwarns = migrate_config(opencode / "sayrhazi.yaml", tmpl_yaml, opencode / "backup")
    if backup:
        print(f"Config migree (backup: {backup}) :")
        for a in added:
            print("  +" + a)
    for w in mwarns:
        print("  ALERTE: " + w)
    cur = read_version(opencode / "sayrhazi.yaml")
    if cur != latest:
        lines = (opencode / "sayrhazi.yaml").read_text(encoding="utf-8", errors="replace").splitlines()
        for i, l in enumerate(lines):
            m = VERSION_RE.search(l)
            if m:
                tail = " " + m.group(2).strip() if m.group(2) else ""
                lines[i] = '  version: "' + latest + '"' + tail
                break
        (opencode / "sayrhazi.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"version alignee : {cur} -> {latest}")

    opencode_json = opencode / "opencode.json"
    tmpl_opencode_json = core / "runtimes" / "opencode" / "templates" / "opencode.json"
    template_payload = {}
    try:
        import json as _json
        template_payload = _json.loads(tmpl_opencode_json.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        template_payload = {}
    for a in migrate_opencode_json(opencode_json, opencode / "backup", template_payload):
        print("  + opencode.json " + a)

    core_names = {p.name for p in adapter_agents.glob("*.md")}
    orphans = sorted(p.name for p in (opencode / "agent").glob("*.md") if p.name not in core_names)
    if orphans:
        print("Fichiers agent inconnus du noyau (suppression manuelle conseillee) :")
        for name in orphans:
            print("  " + name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
