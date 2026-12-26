#!/usr/bin/env python3
"""Permissions MCP des agents Sayrhazi - lecture et validation (D1, stdlib).

Seul Ali (observation du rendu) et Zawadi (tests) peuvent recevoir un MCP
Playwright, et seul Hifadhui (audit securite) les scanners locaux `security_*`.
Tout autre MCP autorise est signale, et le refus global doit rester effectif
dans `.opencode/opencode.json`.

Utilise par `tunda sayrhazi` (informatif, jamais bloquant).
"""
from __future__ import annotations

import json
from pathlib import Path

# Fiche agent -> permissions MCP autorisees.
EXPECTED_MCP = {"ali.md": {"playwright_*"}, "zawadi.md": {"playwright_*"},
                "hifadhui.md": {"security_*"}}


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


def permission_pairs(data: dict) -> list[tuple[str, object]]:
    """Permissions effectives d'`opencode.json`, tous formats confondus.

    V1 : objet `permission` (`{"playwright_*": "deny"}`). V2 : liste ordonnee
    `permissions` de regles `{action, resource, effect}`.
    """
    pairs: list[tuple[str, object]] = []
    legacy = data.get("permission")
    if isinstance(legacy, dict):
        pairs.extend((str(action), effect) for action, effect in legacy.items())
    rules = data.get("permissions")
    if isinstance(rules, list):
        for rule in rules:
            if isinstance(rule, dict) and rule.get("action"):
                pairs.append((str(rule["action"]), rule.get("effect")))
    return pairs


def mcp_servers(data: dict) -> list[str]:
    """Serveurs MCP declares : `mcp.servers` (V2) ou entrees directes (V1)."""
    mcp = data.get("mcp")
    if not isinstance(mcp, dict):
        return []
    servers = mcp.get("servers")
    if isinstance(servers, dict):
        return [str(name) for name in servers]
    return [str(name) for name in mcp if name != "timeout"]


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
    pairs = permission_pairs(data)
    prefixes = {perm.rstrip("*") for perms in EXPECTED_MCP.values() for perm in perms}
    for action, value in pairs:
        if action.endswith("*") or any(action.startswith(prefix) for prefix in prefixes):
            if str(value).lower() != "deny":
                notes.append(f"refus global absent : opencode.json permission {action}={value}")
    for server in mcp_servers(data):
        prefix = server + "_"
        if not any(action.startswith(prefix) and str(value).lower() == "deny"
                   for action, value in pairs):
            notes.append(f"refus global absent : aucun deny {prefix}* dans opencode.json")
    return notes
