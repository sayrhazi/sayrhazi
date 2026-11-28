#!/usr/bin/env python3
"""CLI upgrade - met a jour le noyau Sayrhazi installe (machine)."""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "engine"))
from version_check import latest_version, _fetch_latest  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Met a jour le noyau Sayrhazi (machine)")
    parser.add_argument("--yes", action="store_true", help="sans confirmation")
    args = parser.parse_args()

    print("Noyau actuel : ", end="")
    try:
        core = Path(__file__).resolve().parent.parent.parent
        print((core / "VERSION").read_text(encoding="utf-8").strip())
    except OSError:
        print("(inconnu)")

    print("Recherche de la derniere version sur npm...")
    lv = _fetch_latest()
    if not lv:
        print("Impossible de contacter npm. Verifiez votre connexion.")
        return 2
    print("Derniere version : " + lv)

    if not args.yes:
        try:
            resp = input("Installer " + lv + " via npm ? [o/N] ").strip().lower()
        except EOFError:
            resp = ""
        if resp not in ("o", "oui", "y", "yes"):
            print("Annule.")
            return 0

    try:
        proc = subprocess.run(
            ["npm", "install", "-g", "sayrhazi@latest"],
            check=False,
        )
        if proc.returncode != 0:
            print("Echec de la mise a jour npm (code " + str(proc.returncode) + ").")
            return proc.returncode or 2
    except FileNotFoundError:
        print("npm introuvable dans le PATH.")
        return 2

    # Rafraichir le cache de version.
    try:
        latest_version(force=True)
    except Exception:
        pass

    print()
    print("Noyau mis a jour. Alignez maintenant vos projets :")
    print("  sayrhazi update <projet>")
    return 0


if __name__ == "__main__":
    sys.exit(main())
