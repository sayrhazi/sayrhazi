#!/usr/bin/env python3
"""Permissions MCP des agents Sayrhazi - lecture et validation (D1, stdlib).

Seul Ali (observation du rendu) et Zawadi (tests) peuvent recevoir un MCP
Playwright. Tout autre MCP autorise est signale, et le refus global doit
rester effectif dans `.opencode/opencode.json`.

Utilise par `tunda sayrhazi` (informatif, jamais bloquant).
"""
from __future__ import annotations

import json
from pathlib import Path

# Fiche agent -> permissions MCP autorisees.
EXPECTED_MCP = {"ali.md": {"playwright_*"}, "zawadi.md": {"playwright_*"}}


def agent_permissions(path: Path) -> dict:
    """Permissions declarees dans le frontmatter `permission:` d'une fiche agent."""
    try:
        text = Path(path).read_text(encoding="utf-8", errors="replace").lstrip("\ufeff")
    except OSError:
        return {}
    perms: dict = {}
    in_permission = False
    for line in text.splitlines():
        stripped = line.strip()
        if not in_permission:
            if stripped == "permission:":
                in_permission = True
            continue
        if not stripped or not line.startswith("  "):
            break
        key, _, value = stripped.partition(":")
        if key:
            perms[key.strip()] = value.strip()
    return perms


def validate_mcp_permissions(opencode: Path) -> list[str]:
    """Alertes non bloquantes sur les permissions MCP d'un projet."""
    notes: list[str] = []
    opencode = Path(opencode)
    agent_dir = opencode / "agent"
    if agent_dir.is_dir():
        for path in sorted(agent_dir.glob("*.md")):
            for name, value in agent_permissions(path).items():
                if str(value).lower() != "allow":
                    continue
                if name not in EXPECTED_MCP.get(path.name, set()):
                    notes.append(f"permission MCP accordee a un agent non prevu : {path.name} {name}")
    config = opencode / "opencode.json"
    try:
        data = json.loads(config.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return notes
    if not isinstance(data, dict):
        return notes
    permission = data.get("permission") or {}
    if not isinstance(permission, dict):
        permission = {}
    mcp = data.get("mcp") or {}
    for perm, value in permission.items():
        if str(perm).startswith("playwright") or str(perm).endswith("*"):
            if str(value).lower() != "deny":
                notes.append(f"refus global absent : opencode.json permission {perm}={value}")
    if isinstance(mcp, dict) and mcp and not any(
            str(p).startswith("playwright") for p in permission):
        notes.append("refus global absent : aucun deny playwright_* dans opencode.json")
    return notes
