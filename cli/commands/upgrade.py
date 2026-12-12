#!/usr/bin/env python3
"""CLI upgrade - met a jour le noyau Sayrhazi installe via npm (machine).

Comportement canonique (identique en CMD et PowerShell) : la version courante
est celle du paquet npm installe (`npm root -g`/sayrhazi/VERSION), jamais
celle d'un depot de developpement ; la derniere version vient du registre
npm. Si l'installe est deja a jour (ou plus recent que le publie), rien a faire.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "engine"))
from version_check import latest_version, _fetch_latest, _npm_argv, is_up_to_date  # noqa: E402


def _installed_npm_version(fallback: str = "") -> str:
    """Version du paquet sayrhazi installe globalement via npm.

    Repli sur `fallback` (VERSION du code lanceur) si npm/prefix est illisible.
    """
    try:
        result = subprocess.run(
            _npm_argv("root", "-g"),
            capture_output=True, text=True, timeout=10,
        )
        root = (result.stdout or "").strip()
        if result.returncode == 0 and root:
            version = (Path(root) / "sayrhazi" / "VERSION").read_text(encoding="utf-8").strip()
            if version:
                return version
    except Exception:
        pass
    return fallback


def main() -> int:
    parser = argparse.ArgumentParser(description="Met a jour le noyau Sayrhazi (machine)")
    parser.add_argument("--yes", action="store_true", help="sans confirmation")
    args = parser.parse_args()

    try:
        core = Path(__file__).resolve().parent.parent.parent
        local_version = (core / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        local_version = ""
    current = _installed_npm_version(local_version)
    print("Noyau actuel (npm) : " + (current or "(inconnu)"))

    print("Recherche de la derniere version sur npm...")
    lv = _fetch_latest()
    if not lv:
        print("Impossible de contacter npm. Verifiez votre connexion.")
        return 2
    print("Derniere version : " + lv)

    if is_up_to_date(current, lv):
        print("Deja a jour (derniere version npm : " + lv + ").")
        return 0

    if not args.yes:
        try:
            resp = input("Installer " + lv + " via npm ? [O/N] ").strip().lower()
        except EOFError:
            resp = ""
        if resp not in ("o", "oui", "y", "yes"):
            print("Annule.")
            return 0

    try:
        proc = subprocess.run(
            _npm_argv("install", "-g", "sayrhazi@latest"),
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
