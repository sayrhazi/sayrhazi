"""Verification non bloquante de la derniere version Sayrhazi sur npm.

Cache machine (24h). Ne bloque jamais ni ne fait planter la commande.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

CACHE_TTL_HOURS = 24
TIMEOUT_SECONDS = 3


def cache_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA", str(Path.home() / "AppData" / "Roaming")))
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME", str(Path.home() / ".config")))
    return base / "sayrhazi"


def cache_path() -> Path:
    return cache_dir() / "update-check.json"


def _read_cache() -> dict:
    try:
        return json.loads(cache_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _write_cache(data: dict) -> None:
    try:
        cache_dir().mkdir(parents=True, exist_ok=True)
        cache_path().write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


def _parse_version(v: str) -> tuple[int, int, int]:
    parts: list[int] = []
    for chunk in (v or "").strip().lstrip("v").split("."):
        num = ""
        for ch in chunk:
            if ch.isdigit():
                num += ch
            else:
                break
        parts.append(int(num) if num else 0)
    while len(parts) < 3:
        parts.append(0)
    return (parts[0], parts[1], parts[2])


def _fetch_latest() -> Optional[str]:
    try:
        result = subprocess.run(
            ["npm", "view", "sayrhazi", "version"],
            capture_output=True, text=True, timeout=TIMEOUT_SECONDS,
        )
        if result.returncode == 0:
            v = (result.stdout or "").strip()
            if v:
                return v
    except (OSError, subprocess.TimeoutExpired):
        pass
    try:
        req = urllib.request.Request(
            "https://registry.npmjs.org/sayrhazi/latest",
            headers={"Accept": "application/json", "User-Agent": "sayrhazi"},
        )
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
            v = data.get("version")
            if v:
                return str(v)
    except Exception:
        pass
    return None


def latest_version(force: bool = False) -> Optional[str]:
    cache = _read_cache()
    now = datetime.now()
    fresh = False
    checked_at = cache.get("checked_at")
    if checked_at and not force:
        try:
            dt = datetime.fromisoformat(checked_at)
            if now - dt < timedelta(hours=CACHE_TTL_HOURS):
                fresh = True
        except ValueError:
            fresh = False
    if fresh and cache.get("latest_version"):
        return cache["latest_version"]
    v = _fetch_latest()
    if v:
        _write_cache({"checked_at": now.isoformat(), "latest_version": v})
        return v
    return cache.get("latest_version")


def maybe_announce(core_root: Path, installed_version: Optional[str] = None) -> None:
    try:
        if installed_version is None:
            try:
                installed_version = (core_root / "VERSION").read_text(encoding="utf-8").strip()
            except OSError:
                return
        lv = latest_version()
        if not lv:
            return
        if _parse_version(lv) > _parse_version(installed_version or ""):
            print("Nouvelle version Sayrhazi disponible : " + lv +
                  " (installee : " + (installed_version or "?") + ").")
            print("Mettez a jour le noyau : sayrhazi upgrade")
            print("Puis alignez vos projets : sayrhazi update")
    except Exception:
        pass


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Verifie la derniere version Sayrhazi (npm)")
    parser.add_argument("--core", default=None, help="racine du noyau")
    parser.add_argument("--force", action="store_true", help="force le rafraichissement")
    args = parser.parse_args()
    core = Path(args.core).resolve() if args.core else Path(__file__).resolve().parent.parent
    if args.force:
        latest_version(force=True)
    maybe_announce(core)
    sys.exit(0)
