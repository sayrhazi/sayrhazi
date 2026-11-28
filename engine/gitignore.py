"""Gestion du .gitignore dans `.opencode/` (stdlib uniquement).

OpenCode livre un `.gitignore` listant node_modules/package*.json/bun.lock.
Sayrhazi y ajoute les fichiers locaux a la machine (state/, backup/, pycache).
Le fichier n'est jamais supprime ; seules les entrees manquantes sont ajoutees.
"""
from __future__ import annotations

from pathlib import Path

OPENCODE_ENTRIES = ("node_modules", "package.json", "package-lock.json", "bun.lock", ".gitignore")
SAYRHAZI_ENTRIES = ("state/", "backup/", "__pycache__/", "*.pyc")


def ensure_gitignore(opencode: Path) -> list[str]:
    """Cree/met a jour `.opencode/.gitignore`. Retourne les entrees ajoutees."""
    path = opencode / ".gitignore"
    created = not path.is_file()
    existing: set[str] = set()
    if not created:
        try:
            for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
                s = line.strip()
                if s and not s.startswith("#"):
                    existing.add(s)
        except OSError:
            existing = set()

    to_add: list[str] = []
    if created:
        for entry in OPENCODE_ENTRIES:
            if entry not in existing and entry not in to_add:
                to_add.append(entry)
    for entry in SAYRHAZI_ENTRIES:
        if entry not in existing and entry not in to_add:
            to_add.append(entry)

    if not to_add:
        return []

    try:
        opencode.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as fh:
            if created:
                fh.write("# OpenCode\n")
            else:
                fh.write("\n# Sayrhazi\n")
            for entry in to_add:
                fh.write(entry + "\n")
    except OSError:
        return []
    return to_add


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Assure .opencode/.gitignore")
    parser.add_argument("--opencode", default=".opencode")
    args = parser.parse_args()
    added = ensure_gitignore(Path(args.opencode))
    for item in added:
        print("+" + item)
