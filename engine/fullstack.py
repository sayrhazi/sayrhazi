#!/usr/bin/env python3
"""Gestion de l'artefact partagé .opencode/resume/fullstack.txt (Lot 3).

Structure :
  task_id: FEATURE-012
  scope: fullstack
  status: EN COURS

  ## Étape frontend - Ali
  agent: build-front
  stage_status: TERMINÉ
  completed_at: "2026-10-21T10:00:00Z"
  summary: ...

  ## Étape backend - Bamse
  agent: build-back
  stage_status: EN COURS
  completed_at: "2026-10-21T11:00:00Z"
  summary: ...

Règle : chaque agent ne met à jour que sa propre section. L'autre section
reste intacte. Les en-têtes (task_id, scope, status) sont partagés.
Les valeurs `agent: frontend|backend` restent lues pour les anciens rapports.
Stdlib uniquement.
"""
from __future__ import annotations

import re
from pathlib import Path

# En-tête de section : le nom d'affichage est libre (configurable par projet).
SECTION_HEADER_RE = re.compile(r"^## Étape (frontend|backend)(?:\s*-\s*.+)?$")
SECTION_AGENT = {"frontend": "build-front", "backend": "build-back"}
LEGACY_SECTION_AGENTS = {"frontend": ("build-front", "frontend"),
                         "backend": ("build-back", "backend")}
SECTION_STATUSES = ("EN COURS", "TERMINÉ", "BLOQUÉ")
VALID_SECTIONS = ("frontend", "backend")


class FullstackError(ValueError):
    """Erreur de structure de fullstack.txt."""


def _split_sections(text: str) -> tuple[dict, dict[str, list[str]]]:
    """Sépare les en-têtes des sections.

    Retourne (headers, sections) où headers est un dict clé->valeur et
    sections un dict nom_section -> liste de lignes (sans l'en-tête ##).
    """
    headers: dict = {}
    sections: dict[str, list[str]] = {name: [] for name in VALID_SECTIONS}
    current: str | None = None
    for raw in text.splitlines():
        match = SECTION_HEADER_RE.match(raw.strip())
        if match:
            current = match.group(1)
            continue
        if current is None:
            if ":" in raw and not raw.strip().startswith("- "):
                key, _, value = raw.partition(":")
                headers[key.strip()] = value.strip()
        else:
            sections[current].append(raw)
    return headers, sections


def read_fullstack(path: Path) -> tuple[dict, dict[str, list[str]]]:
    """Lit fullstack.txt. Retourne (headers, sections)."""
    try:
        text = path.read_text(encoding="utf-8", errors="replace").lstrip("\ufeff")
    except FileNotFoundError:
        return {}, {name: [] for name in VALID_SECTIONS}
    except OSError as exc:
        raise FullstackError(f"illisible : {exc}")
    return _split_sections(text)


def write_fullstack(
    path: Path,
    headers: dict,
    sections: dict[str, list[str]],
    titles: dict[str, str] | None = None,
) -> None:
    """Écrit fullstack.txt en reconstruisant entièrement depuis headers + sections.

    `titles` conserve les en-têtes de section existants (noms d'affichage
    configurables) ; absent, le libellé par défaut est écrit.
    """
    titles = titles or {}
    lines: list[str] = []
    for key in ("task_id", "scope", "status"):
        if key in headers:
            lines.append(f"{key}: {headers[key]}")
    for key, value in headers.items():
        if key not in ("task_id", "scope", "status"):
            lines.append(f"{key}: {value}")
    lines.append("")
    for section in VALID_SECTIONS:
        default = f"## Étape {section} - {'Ali' if section == 'frontend' else 'Bamse'}"
        lines.append(titles.get(section) or default)
        lines.extend(sections.get(section, []))
        lines.append("")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def update_section(
    path: Path,
    section: str,
    new_lines: list[str],
) -> tuple[dict, dict[str, list[str]]]:
    """Met à jour uniquement la section `section` avec `new_lines`.

    Les en-têtes et l'autre section sont préservés. Retourne
    (headers, sections) après mise à jour.
    """
    if section not in VALID_SECTIONS:
        raise FullstackError(f"section inconnue : {section}")
    titles: dict[str, str] = {}
    try:
        for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
            match = SECTION_HEADER_RE.match(raw.strip())
            if match:
                titles[match.group(1)] = raw.strip()
    except OSError:
        pass
    headers, sections = read_fullstack(path)
    sections[section] = list(new_lines)
    write_fullstack(path, headers, sections, titles)
    return headers, sections


def validate_fullstack(headers: dict, sections: dict[str, list[str]]) -> list[str]:
    """Valide la structure de fullstack.txt. Retourne les violations."""
    errors: list[str] = []
    task_id = headers.get("task_id", "")
    if not task_id:
        errors.append("task_id manquant dans l'en-tête de fullstack.txt")
    scope = headers.get("scope", "")
    if scope != "fullstack":
        errors.append(f"scope doit valoir 'fullstack' (reçu : {scope!r})")
    for name in VALID_SECTIONS:
        lines = sections.get(name, [])
        agent_line = next((l.strip() for l in lines if l.strip().startswith("agent:")), None)
        if agent_line is None:
            errors.append(f"section {name} : champ 'agent' manquant")
        else:
            value = agent_line.split(":", 1)[1].strip().strip('"').strip("'")
            if value not in LEGACY_SECTION_AGENTS[name]:
                errors.append(f"section {name} : agent `{value}` inconnu "
                              f"(attendu : {list(LEGACY_SECTION_AGENTS[name])})")
        status_line = next((l.strip() for l in lines if l.strip().startswith("stage_status:")), None)
        if status_line is None:
            errors.append(f"section {name} : champ 'stage_status' manquant")
        else:
            value = status_line.split(":", 1)[1].strip().strip('"').strip("'")
            if value not in SECTION_STATUSES:
                errors.append(f"section {name} : stage_status `{value}` inconnu "
                              f"(attendu : {list(SECTION_STATUSES)})")
    return errors


def main() -> int:
    import argparse
    import sys

    parser = argparse.ArgumentParser(description="Lit ou valide fullstack.txt")
    parser.add_argument("project", help="racine du projet")
    parser.add_argument("--validate", action="store_true", help="valide la structure")
    args = parser.parse_args()

    path = Path(args.project) / ".opencode" / "resume" / "fullstack.txt"
    headers, sections = read_fullstack(path)
    if args.validate:
        errors = validate_fullstack(headers, sections)
        if errors:
            print("fullstack.txt non conforme :")
            for err in errors:
                print(f"- {err}")
            return 1
        print("fullstack.txt conforme.")
    else:
        print(f"task_id: {headers.get('task_id', '-')}")
        print(f"scope: {headers.get('scope', '-')}")
        print(f"status: {headers.get('status', '-')}")
        for name in VALID_SECTIONS:
            agent_line = next((l for l in sections[name] if l.strip().startswith("agent:")), "agent: absent")
            status_line = next((l for l in sections[name] if l.strip().startswith("stage_status:")), "stage_status: absent")
            print(f"  {name}: {agent_line} / {status_line}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
