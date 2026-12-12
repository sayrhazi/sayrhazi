#!/usr/bin/env python3
"""Skills Sayrhazi - catalogue, resolution et activation du projet courant.

Usage :
    sayrhazi skills [--action list|info|enable|disable] [--id <skill>] [--project .]

`enable`/`disable` editent la section `skills` de `.opencode/sayrhazi.yaml`
(id retiré de la liste opposée). Aucune skill n'est activée automatiquement.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parent.parent.parent / "engine"
sys.path.insert(0, str(ENGINE))
import skill_registry as srhz  # noqa: E402  (engine/skill_registry.py, prioritaire sur ce fichier)


def main() -> int:
    parser = argparse.ArgumentParser(description="Skills Sayrhazi")
    parser.add_argument("--project", default=".")
    parser.add_argument("--action", default="list", choices=("list", "info", "enable", "disable"))
    parser.add_argument("--id", dest="skill_id", default=None)
    args = parser.parse_args()

    root = Path(args.project).resolve()
    opencode = root / ".opencode"
    catalog, notes = srhz.load_catalog(opencode / "skills")
    cfg_path = opencode / "sayrhazi.yaml"
    cfg_text = cfg_path.read_text(encoding="utf-8", errors="replace") if cfg_path.is_file() else ""
    plan_file = opencode / "resume" / "plan.txt"
    plan_ids = (srhz.plan_skills(plan_file.read_text(encoding="utf-8", errors="replace"))
                if plan_file.is_file() else [])

    print(f"Skills Sayrhazi - projet : {root}")
    for note in notes:
        print(f"  {note}")

    if args.action == "list":
        if not catalog:
            print("  aucune skill dans .opencode/skills/")
        for skill_id in sorted(catalog):
            s = catalog[skill_id]
            agents = ", ".join(srhz.as_list(s.get("agents")))
            budget = s.get("budget_lines", "-")
            print(f"  {skill_id} [{s.get('domain')}] -> {agents} "
                  f"({s.get('lines')}/{budget} lignes)")
        for line in srhz.summary_lines(catalog, srhz.config_from_text(cfg_text), plan_ids):
            print(line)
        ptype = srhz.project_type_from_text(cfg_text)
        suggested = srhz.suggested_skills(ptype, catalog)
        if suggested:
            print(f"  suggestion (project.type={ptype}, jamais chargee automatiquement) : "
                  + ", ".join(suggested))
        return 0

    if args.action == "info":
        if not args.skill_id or args.skill_id not in catalog:
            print(f"  skill inconnue : {args.skill_id}")
            return 1
        s = catalog[args.skill_id]
        for field in ("id", "name", "domain", "description", "activation", "budget_lines"):
            if field in s:
                print(f"  {field}: {s[field]}")
        print(f"  agents: {', '.join(srhz.as_list(s.get('agents')))}")
        print(f"  requires: {', '.join(srhz.as_list(s.get('requires'))) or '-'}")
        print(f"  conflicts: {', '.join(srhz.as_list(s.get('conflicts'))) or '-'}")
        print(f"  instructions: {s.get('instructions')}")
        return 0

    if not cfg_path.is_file():
        print("  sayrhazi.yaml absent : rien a modifier")
        return 1
    if not args.skill_id:
        print(f"  --id requis pour {args.action}")
        return 1
    key = "enabled" if args.action == "enable" else "disabled"
    text, err = srhz.edit_skill_list(cfg_text, key, args.skill_id, True)
    if err:
        print(f"  {err}")
        return 1
    other = "disabled" if key == "enabled" else "enabled"
    text, err = srhz.edit_skill_list(text, other, args.skill_id, False)
    if err:
        print(f"  {err}")
        return 1
    if args.action == "enable":
        text, err = srhz.set_skill_mode(text, "manuel")
        if err:
            print(f"  {err}")
            return 1
    if text == cfg_text:
        print(f"  {args.skill_id} deja {key}")
        return 0
    cfg_path.write_text(text, encoding="utf-8")
    print(f"  {args.skill_id} : {key}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
