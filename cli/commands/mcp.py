#!/usr/bin/env python3
"""CLI mcp - sert les serveurs MCP de Sayrhazi en stdio.

Usage :
    sayrhazi mcp security [--root CHEMIN]

Le flux stdio est herite tel quel : aucune ecriture parasite (version, log)
ne doit s'y melanger, sinon le protocole JSON-RPC est corrompu.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description="Serveurs MCP Sayrhazi (stdio)")
    parser.add_argument("server", nargs="?", default="security", help="serveur (security)")
    parser.add_argument("--root", default=".", help="racine du projet")
    args = parser.parse_args()
    if args.server != "security":
        print(f"ERREUR : serveur MCP inconnu : {args.server}", file=sys.stderr)
        return 2
    script = (Path(__file__).resolve().parent.parent.parent
              / "runtimes" / "opencode" / "scripts" / "security-mcp.py")
    if not script.is_file():
        print(f"ERREUR : serveur MCP introuvable ({script})", file=sys.stderr)
        return 2
    return subprocess.call([sys.executable, str(script), "--root", args.root])


if __name__ == "__main__":
    sys.exit(main())
