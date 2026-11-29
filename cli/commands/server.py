#!/usr/bin/env python3
"""CLI server - lance le serveur unifie Sayrhazi (dashboard + watcher).

Usage :
    python cli/main.py server [--port PORT] [--root CHEMIN]
    sayrhazi server [--port PORT] [--root CHEMIN]

Le serveur (et ses assets statiques) vivent dans le noyau Sayrhazi installe ;
seul `--root` pointe vers le projet cible. Sans --root : remonte depuis le
repertoire courant jusqu'a trouver `.opencode/sayrhazi.yaml`.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import time
from pathlib import Path


def core_root() -> Path:
    """Racine du noyau Sayrhazi installe (paquet npm ou clone local)."""
    return Path(__file__).resolve().parent.parent.parent


def server_script() -> Path:
    return core_root() / "runtimes" / "opencode" / "scripts" / "sayrhazi-serveur.py"


def find_project_root(start: Path) -> Path | None:
    """Remonte depuis start pour trouver .opencode/sayrhazi.yaml."""
    current = start.resolve()
    for candidate in [current, *current.parents]:
        if (candidate / ".opencode" / "sayrhazi.yaml").is_file():
            return candidate
    return None


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Lance le serveur unifie Sayrhazi (dashboard web + watcher)"
    )
    parser.add_argument("--port", type=int, default=8363, help="Port d'ecoute")
    parser.add_argument(
        "--root", type=str, default=None,
        help="Racine du projet Sayrhazi (defaut : detectee depuis le repertoire courant)",
    )
    args = parser.parse_args()

    if args.root:
        root = Path(args.root).resolve()
    else:
        root = find_project_root(Path.cwd())
    if root is None:
        print("ERREUR : aucun projet Sayrhazi installe (.opencode/sayrhazi.yaml introuvable).")
        print("       Lancez d'abord 'sayrhazi <projet>' puis 'sayrhazi update'.")
        print("       Utilisez --root <chemin> pour specifier la racine manuellement.")
        return 2
    if not (root / ".opencode" / "sayrhazi.yaml").is_file():
        print(f"ERREUR : {root / '.opencode' / 'sayrhazi.yaml'} absent.")
        print("       Lancez d'abord 'sayrhazi <projet>' puis 'sayrhazi update'.")
        return 2

    server = server_script()
    if not server.is_file():
        print(f"ERREUR : serveur Sayrhazi introuvable dans le noyau : {server}")
        print("       Reinstallez le noyau : npm install -g sayrhazi@latest")
        return 2

    cmd = [sys.executable, str(server), "--port", str(args.port), "--root", str(root)]
    proc = subprocess.Popen(cmd, cwd=str(root))
    try:
        while True:
            ret = proc.poll()
            if ret is not None:
                return ret
            time.sleep(0.1)
    except KeyboardInterrupt:
        # Le serveur gere lui-meme le Ctrl+C ; on attend sa sortie propre.
        try:
            return proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        print("\nInterruption : serveur arrete.")
        return 1
    return proc.returncode if proc.returncode is not None else 0


if __name__ == "__main__":
    sys.exit(main())
