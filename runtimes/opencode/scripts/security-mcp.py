#!/usr/bin/env python3
"""Serveur MCP `security` de Sayrhazi - scanners locaux en lecture seule.

Expose trois outils : `semgrep`, `trivy` et `gitleaks`. OpenCode les présente
sous les noms préfixés `security_semgrep`, `security_trivy`, `security_gitleaks`.
Hifadhui en est le seul destinataire prévu.

Bornes non négociables :
- chemins confinés à la racine du projet ;
- aucune écriture dans le projet, aucune correction automatique ;
- aucun accès réseau pendant un scan ;
- délai et taille de sortie bornés ;
- aucun secret reproduit en clair dans la réponse.

Sous Windows, les utilitaires sont lancés nativement quand c'est possible ;
si le binaire est absent ou si son lancement est bloqué par une stratégie
applicative (WinError 4551), repli optionnel sur WSL (distribution Ubuntu de
préférence) quand elle est disponible. Sans WSL, l'erreur reste explicite :
aucune dépendance obligatoire.

Protocole : MCP stdio, messages JSON-RPC 2.0 séparés par des fins de ligne.
Sans dépendance externe.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "sayrhazi-security"
SERVER_VERSION = "0.1.0"
TIMEOUT = 180
MAX_OUTPUT = 400_000

REMOTE_SEMGREP_PREFIXES = ("p/", "r/", "http://", "https://")


class ToolError(Exception):
    """Erreur d'exécution d'un outil, rendue à l'agent sans lever le serveur."""


def inside(root: Path, candidate: str) -> Path:
    """Chemin résolu, confiné à la racine du projet (refus de `..` et d'externe)."""
    root = Path(root).resolve()
    raw = Path(candidate)
    path = (raw if raw.is_absolute() else root / raw).resolve()
    if path != root and root not in path.parents:
        raise ToolError(f"chemin hors projet refusé : {candidate}")
    return path


def _bounded(text: str) -> str:
    if len(text) <= MAX_OUTPUT:
        return text
    return text[:MAX_OUTPUT] + f"\n… sortie tronquée ({len(text)} caractères)"


_WSL_CACHE: dict = {}
_WIN_ABS = re.compile(r"^[A-Za-z]:[\\/]")


def _pick_distro(listing: str) -> str | None:
    """Distribution WSL à utiliser : Ubuntu de préférence, jamais docker-desktop."""
    names = [line.replace("\x00", "").strip() for line in (listing or "").splitlines()]
    names = [n for n in names if n]
    for pref in ("ubuntu", "debian"):
        for name in names:
            if name.lower().startswith(pref):
                return name
    for name in names:
        if "docker" not in name.lower():
            return name
    return None


def _wsl_distro() -> str | None:
    if "distro" in _WSL_CACHE:
        return _WSL_CACHE["distro"]
    distro = None
    if os.name == "nt":
        try:
            # La sortie de wsl.exe est en UTF-16LE sans BOM : décodage en octets.
            proc = subprocess.run(["wsl.exe", "--list", "--quiet"],
                                  capture_output=True, timeout=30)
            if proc.returncode == 0:
                listing = (proc.stdout or b"").decode("utf-16-le", errors="replace")
                distro = _pick_distro(listing)
        except (OSError, subprocess.SubprocessError):
            distro = None
    _WSL_CACHE["distro"] = distro
    return distro


def _to_wsl(path) -> str:
    """Chemin Windows absolu vers son équivalent `/mnt/<lecteur>/...`."""
    text = str(path)
    if _WIN_ABS.match(text):
        return "/mnt/" + text[0].lower() + text[2:].replace("\\", "/")
    return text.replace("\\", "/")


def _wsl_tool(distro: str, name: str) -> str | None:
    key = ("tool", name)
    if key in _WSL_CACHE:
        return _WSL_CACHE[key]
    found = None
    try:
        proc = subprocess.run(["wsl.exe", "-d", distro, "--", "bash", "-lc",
                               f"command -v {name}"], capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=30)
        lines = [l.strip() for l in (proc.stdout or "").splitlines() if l.strip()]
        if proc.returncode == 0 and lines:
            found = lines[0]
    except (OSError, subprocess.SubprocessError):
        found = None
    _WSL_CACHE[key] = found
    return found


def _run(cmd: list, cwd: Path, ok_codes=(0,), env_extra: dict | None = None) -> str:
    env = dict(os.environ)
    env["NO_COLOR"] = "1"
    env.update(env_extra or {})
    args = [str(c) for c in cmd[1:]]
    exe = shutil.which(cmd[0])
    launch_error: OSError | None = None
    if exe:
        try:
            proc = subprocess.run([exe] + args, cwd=str(cwd),
                                  capture_output=True, text=True, encoding="utf-8",
                                  errors="replace", timeout=TIMEOUT, env=env)
        except subprocess.TimeoutExpired:
            raise ToolError(f"délai dépassé ({TIMEOUT}s) : {cmd[0]}")
        except OSError as exc:
            launch_error = exc  # lancement bloqué (ex. WinError 4551) : repli WSL
        else:
            if proc.returncode in ok_codes:
                return proc.stdout
            if proc.returncode < 0 or proc.returncode > 1000:
                # Code NTSTATUS : le binaire n'a pas démarré (blocage par une
                # stratégie applicative, propagé tel quel par les shims).
                launch_error = f"code de lancement {proc.returncode}"
            else:
                detail = (proc.stderr or proc.stdout or "").strip()[:2000]
                raise ToolError(f"{cmd[0]} a échoué (code {proc.returncode}) : {detail}")
    if os.name == "nt":
        distro = _wsl_distro()
        tool = _wsl_tool(distro, cmd[0]) if distro else None
        if tool:
            # Shell de connexion : PATH complet (ex. ~/.local/bin), indispensable
            # aux lanceurs qui cherchent leurs auxiliaires par execvp.
            translated = [_to_wsl(a) if _WIN_ABS.match(a) else a for a in args]
            inner = shlex.join([tool] + translated)
            wsl_cmd = ["wsl.exe", "-d", distro, "--cd", _to_wsl(cwd),
                       "bash", "-lc", inner]
            try:
                proc = subprocess.run(wsl_cmd, capture_output=True, text=True,
                                      encoding="utf-8", errors="replace",
                                      timeout=TIMEOUT, env=env)
            except subprocess.TimeoutExpired:
                raise ToolError(f"délai dépassé ({TIMEOUT}s, WSL) : {cmd[0]}")
            except OSError as exc:
                raise ToolError(f"exécution WSL impossible ({cmd[0]}) : {exc}")
            if proc.returncode not in ok_codes:
                detail = (proc.stderr or proc.stdout or "").strip()[:2000]
                raise ToolError(f"{cmd[0]} (WSL) a échoué (code {proc.returncode}) : {detail}")
            return proc.stdout
    if not exe:
        raise ToolError(f"outil absent : {cmd[0]} introuvable dans PATH")
    raise ToolError(f"exécution impossible ({cmd[0]}) : {launch_error}")


def _semgrep_config(root: Path, config: str | None) -> Path:
    if config:
        if config == "auto" or config.startswith(REMOTE_SEMGREP_PREFIXES):
            raise ToolError(
                "configuration Semgrep distante refusée (aucun accès réseau) : "
                "fournis un fichier de règles local")
        path = inside(root, config)
        if not path.is_file():
            raise ToolError(f"règles Semgrep introuvables : {config}")
        return path
    for name in (".semgrep.yml", "semgrep.yml", ".opencode/security/semgrep.yml"):
        candidate = root / name
        if candidate.is_file():
            return candidate
    raise ToolError(
        "aucune règle Semgrep locale : ajoute .semgrep.yml au projet "
        "ou passe config=<chemin local>")


def _redact_gitleaks(findings) -> list:
    """Ne garde que les champs utiles : jamais le secret ni le fragment matché."""
    keep = ("RuleID", "Description", "File", "StartLine", "EndLine", "Entropy")
    out = []
    for finding in findings or []:
        if isinstance(finding, dict):
            out.append({k: finding[k] for k in keep if k in finding})
    return out


def _redact_trivy(payload: dict) -> dict:
    """Retire le secret en clair des résultats Trivy (scanner `secret`)."""
    for result in payload.get("Results") or []:
        if not isinstance(result, dict):
            continue
        for secret in result.get("Secrets") or []:
            if isinstance(secret, dict):
                secret.pop("Match", None)
                secret.pop("Code", None)
    return payload


def tool_semgrep(root: Path, arguments: dict) -> dict:
    config = _semgrep_config(root, arguments.get("config"))
    paths = arguments.get("paths") or ["."]
    if not isinstance(paths, list):
        raise ToolError("paths doit être une liste de chemins")
    targets = [str(inside(root, str(p))) for p in paths]
    out = _run(["semgrep", "scan", "--json", "--quiet", "--metrics", "off",
                "--disable-version-check", "--config", str(config)] + targets,
               cwd=root, ok_codes=(0, 1),
               env_extra={"SEMGREP_SEND_METRICS": "off"})
    return json.loads(out) if out.strip() else {}


def tool_trivy(root: Path, arguments: dict) -> dict:
    target = inside(root, str(arguments.get("path") or "."))
    if not target.exists():
        raise ToolError(f"chemin introuvable : {arguments.get('path')}")
    out = _run(["trivy", "fs", "--format", "json", "--quiet", "--no-progress",
                "--skip-db-update", "--offline-scan",
                "--scanners", "vuln,secret,misconfig", str(target)],
               cwd=root, env_extra={"TRIVY_NO_PROGRESS": "1"})
    payload = json.loads(out) if out.strip() else {}
    return _redact_trivy(payload) if isinstance(payload, dict) else {}


def tool_gitleaks(root: Path, arguments: dict) -> list:
    target = inside(root, str(arguments.get("path") or "."))
    if not target.exists():
        raise ToolError(f"chemin introuvable : {arguments.get('path')}")
    handle, report = tempfile.mkstemp(prefix="sayrhazi-gitleaks-", suffix=".json")
    os.close(handle)
    try:
        _run(["gitleaks", "detect", "--no-git", "--source", str(target),
              "--report-format", "json", "--report-path", report,
              "--redact", "--no-banner", "--exit-code", "0"], cwd=root)
        try:
            findings = json.loads(Path(report).read_text(encoding="utf-8") or "[]")
        except (OSError, ValueError):
            findings = []
        return _redact_gitleaks(findings)
    finally:
        try:
            os.unlink(report)
        except OSError:
            pass


def tool_versions(root: Path, arguments: dict) -> dict:
    """Versions des scanners présents et fraîcheur de la base Trivy.

    Aucune erreur bloquante : un binaire absent ou illisible est déclaré
    comme tel, pour que le rapport distingue « non exécuté » de « rien trouvé ».
    """
    out = {}
    for name in ("semgrep", "trivy", "gitleaks"):
        cmd = [name, "version"] if name == "gitleaks" else [name, "--version"]
        try:
            text = _run(cmd, cwd=root)
        except ToolError as exc:
            present = shutil.which(name) is not None
            out[name] = {"present": present, "version": "n/d", "error": str(exc)}
            continue
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        out[name] = {"present": True, "version": " | ".join(lines[:6])[:1000] or "n/d"}
    return out


TOOLS = [
    {
        "name": "versions",
        "description": "Versions des scanners disponibles et fraîcheur de la base "
                       "Trivy (lecture seule, aucun scan).",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "semgrep",
        "description": "Analyse statique du dépôt courant avec des règles Semgrep locales.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "paths": {"type": "array", "items": {"type": "string"},
                          "description": "Chemins relatifs à analyser (défaut : .)"},
                "config": {"type": "string",
                           "description": "Fichier de règles local (défaut : .semgrep.yml)"},
            },
        },
    },
    {
        "name": "trivy",
        "description": "Dépendances, secrets et mauvaise configuration du dépôt courant "
                       "(mode fs, sans image, sans réseau).",
        "inputSchema": {
            "type": "object",
            "properties": {"path": {"type": "string",
                                    "description": "Chemin relatif à analyser (défaut : .)"}},
        },
    },
    {
        "name": "gitleaks",
        "description": "Recherche de secrets dans l'arbre de travail (sans historique, "
                       "sans vérification réseau, secrets masqués).",
        "inputSchema": {
            "type": "object",
            "properties": {"path": {"type": "string",
                                    "description": "Chemin relatif à analyser (défaut : .)"}},
        },
    },
]

HANDLERS = {"versions": tool_versions, "semgrep": tool_semgrep,
            "trivy": tool_trivy, "gitleaks": tool_gitleaks}


def _error(msg_id, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}}


def _result(msg_id, result: dict) -> dict:
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def handle_request(message: dict, root: Path):
    """Traite un message MCP. Retourne la réponse, ou None pour une notification."""
    if not isinstance(message, dict):
        return _error(None, -32600, "requête invalide")
    method = message.get("method")
    if "id" not in message:
        return None  # notification (initialized, cancelled, ...)
    msg_id = message.get("id")
    if method == "initialize":
        requested = (message.get("params") or {}).get("protocolVersion")
        version = requested if isinstance(requested, str) and requested else PROTOCOL_VERSION
        return _result(msg_id, {
            "protocolVersion": version,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        })
    if method == "ping":
        return _result(msg_id, {})
    if method == "tools/list":
        return _result(msg_id, {"tools": TOOLS})
    if method == "tools/call":
        params = message.get("params") or {}
        name = params.get("name")
        handler = HANDLERS.get(name)
        if handler is None:
            return _error(msg_id, -32602, f"outil inconnu : {name}")
        arguments = params.get("arguments") or {}
        if not isinstance(arguments, dict):
            return _error(msg_id, -32602, "arguments invalides")
        try:
            payload = handler(root, arguments)
        except ToolError as exc:
            return _result(msg_id, {"content": [{"type": "text", "text": str(exc)}],
                                    "isError": True})
        except (ValueError, OSError) as exc:
            return _result(msg_id, {"content": [{"type": "text", "text": f"échec : {exc}"}],
                                    "isError": True})
        return _result(msg_id, {"content": [{"type": "text",
                                             "text": _bounded(json.dumps(payload, ensure_ascii=False, indent=1))}],
                                "isError": False})
    return _error(msg_id, -32601, f"méthode inconnue : {method}")


def _send(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Serveur MCP security de Sayrhazi")
    parser.add_argument("--root", default=".", help="racine du projet (défaut : .)")
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()
    if not root.is_dir():
        print(f"ERREUR : racine introuvable : {root}", file=sys.stderr)
        return 2
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            _send(_error(None, -32700, "JSON invalide"))
            continue
        response = handle_request(message, root)
        if response is not None:
            _send(response)
    return 0


if __name__ == "__main__":
    sys.exit(main())
