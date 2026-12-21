"""
watch-work.py - moteur de transitions Sayrhazi (Lots 4-6).

Lit `.opencode/workflow.yaml` et déclenche, pour chaque étape `auto: true`,
l'agent du rôle lorsque : le rapport déclencheur est stable, son `task_id`
et son statut sont autorisés, la condition de l'étape est satisfaite, et le
rapport de sortie ne couvre pas déjà ce `task_id`. Les étapes éligibles
ensemble partent en parallèle (Lot 6, bornées par `max_parallel_agents`),
avec convergence journalisée ; sans config valide, repli sur la transition
historique : `backend.txt TERMINÉ -> Hadji`.

Garde-fous : verrou d'instance unique, anti-double en mémoire + sortie
existante (survit au redémarrage, point 7 du contrat), minuteur visible,
journal `history/workflow-log.md`, mise à jour minimale de
`state/workflow-state.yaml` (la réconciliation complète reste
`engine/state.py --reconcile`). Ne boucle pas après verdict négatif, ne
publie / supprime rien.

Sans dépendance externe. Windows / Linux.

Usage :
    python .opencode/watch-work.py [--once] [--check] [--timeout SEC] [--continue]
    --once    : une seule vérification puis sortie (0 = déclenché, 1 = rien)
    --check   : valide config sans surveiller (idéal pour tests)
    --timeout : durée max de surveillance en secondes (0 = infini)
    --continue: diagnostic de l'arrêt précédent (causes, purge) puis reprise
"""

import argparse
import concurrent.futures
import hashlib
import importlib
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Optional, Tuple

IS_WINDOWS = os.name == "nt"
AGENT_TO_TRIGGER = "hadji"
POLL_INTERVAL_SECONDS = 3
DEBOUNCE_SECONDS = 2
LOCK_STALE_SECONDS = 600

# Rôle -> fichier agent OpenCode (noms stables) et rapport produit.
ROLE_AGENT_FILE = {"architect": "lawibrahim", "build-front": "ali",
                   "build-back": "bamse", "reviewer": "hadji",
                   "security": "hifadhui", "qa": "zawadi",
                   "frontend": "ali", "backend": "bamse"}
ROLE_REPORT = {"architect": "plan.txt", "build-front": "frontend.txt",
               "build-back": "backend.txt", "reviewer": "review.txt",
               "security": "security.txt", "qa": "qa.txt",
               "frontend": "fullstack.txt", "backend": "fullstack.txt"}
ROLE_STATUS_OK = {"build-back": ("TERMINÉ",), "reviewer": ("VALIDÉ", "VALIDÉ AVEC RÉSERVES"),
                  "security": ("VALIDÉ", "VALIDÉ AVEC RÉSERVES"),
                  "qa": ("VALIDÉ", "VALIDÉ AVEC RÉSERVES"),
                  "build-front": ("TERMINÉ",), "architect": ("VALIDÉ",),
                  "frontend": ("TERMINÉ",), "backend": ("TERMINÉ",)}

# Anciens rapports frontend (avant l'unification des identités) : `VALIDÉ`
# était le verdict d'Ali. On continue de le reconnaître pour ne pas bloquer
# une installation existante, sans jamais l'écrire dans les nouveaux rapports.
LEGACY_FRONTEND_STATUSES = {"TERMINÉ": ("VALIDÉ",), "VALIDÉ": ("TERMINÉ",)}

# Rework route par proprietaire : etapes dont l'agent est decide par le
# rapport (champ `next_agents`), pas par workflow.yaml.
REWORK_STAGES = ("rework", "rework_qa", "rework_front")
# Ordre des controles apres la livraison backend : un verdict bloquant arrete
# la chaine, on ne depense pas l'audit et la QA sur une version qui va changer.
CONTROL_SEQUENCE = ("review", "security", "visual_qa")
ACCEPTED_VERDICTS = ("VALIDÉ", "VALIDÉ AVEC RÉSERVES")
COUNTERS_FILE = "rework-counters.json"
MAX_REWORK = 3
EXPECTED_DESTINATAIRE = {
    "review.txt:CORRECTIONS NÉCESSAIRES": "build-back",
    "qa.txt:À COMPLÉTER": "build-back",
    "qa.txt:CORRECTIONS NÉCESSAIRES": "build-front",
}

# Controle du plan -> rapport qui porte son verdict (le rejeu invalide l'ancien).
REPLAY_REPORTS = {"review": "review.txt", "security": "security.txt",
                  "visual_qa": "qa.txt", "integrated": "qa.txt"}
REPLAY_STAGES = {"integrated": "visual_qa"}
# Controle -> agent qui le produit (reconciliation de l'etat de reprise).
CONTROL_AGENTS = {"review": "reviewer", "security": "security",
                  "visual_qa": "qa", "integrated": "qa"}
# Vocabulaire ferme des resultats de lancement.
OUTCOME_VALUES = ("ok", "failed", "interrupted", "timeout", "quota")


def report_flow_list(text: str, key: str) -> list[str]:
    """Valeurs d'un champ liste (`cle: [a, b]` ou lignes `- a`), en minuscules."""
    values: list[str] = []
    collecting = False
    pattern = re.compile(r"^" + re.escape(key) + r"\s*:", re.IGNORECASE)
    for raw in text.splitlines():
        stripped = raw.strip()
        if pattern.match(stripped):
            collecting = True
            rest = stripped.split(":", 1)[1].strip().strip("[]")
            values.extend(v.strip().strip("'\"") for v in rest.split(",") if v.strip())
            continue
        if collecting:
            item = re.match(r"^-\s+(\S+)\s*$", stripped)
            if item:
                values.append(item.group(1).strip().strip("'\""))
            elif stripped:
                collecting = False
    return [v.lower() for v in values]


def report_next_agents(text: str) -> list[str]:
    """Destinataires declares par `next_agents: [...]` ou `- role` (roles stables)."""
    return report_flow_list(text, "next_agents")

# Condition déclarée -> cle lue dans sayrhazi.yaml (section quality).
# design_required n'a pas d'indicateur : Ali reste manuel (Lot 4).
CONDITION_KEYS = {"security_required": "security_audit_required_by_default",
                  "visual_qa_required": "visual_qa_required"}

AGENT_PROMPTS = {
    "build-back": "Build Sayrhazi task {task} : lis .opencode/resume/plan.txt et produis backend.txt",
    "reviewer": "Review Sayrhazi task {task} : lis .opencode/resume/backend.txt et produis review.txt",
    "security": "Audit Sayrhazi task {task} : lis .opencode/resume/backend.txt et produis security.txt",
    "qa": "QA Sayrhazi task {task} : lis .opencode/resume/backend.txt et produis qa.txt",
    "build-front": "Design Sayrhazi task {task} : lis .opencode/resume/plan.txt et produis frontend.txt",
    "frontend": "Frontend Sayrhazi task {task} : lis .opencode/resume/plan.txt, ecris uniquement ta section de .opencode/resume/fullstack.txt",
    "backend": "Backend Sayrhazi task {task} : lis .opencode/resume/fullstack.txt (section frontend doit etre TERMINÉ), ecris uniquement ta section de .opencode/resume/fullstack.txt",
}

# Cloisonnement d'écriture entre agents concurrents : chaque agent ne
# produit QUE son rapport (lire les autres est utile, les écrire est
# interdit). L'archivage vers .opencode/history/ reste autorisé.
OWN_REPORT = {"build-back": "backend.txt", "reviewer": "review.txt", "security": "security.txt",
              "qa": "qa.txt", "build-front": "frontend.txt",
              "frontend": "fullstack.txt", "backend": "fullstack.txt"}
ALL_REPORTS = ("plan.txt", "review.txt", "security.txt", "qa.txt", "frontend.txt", "backend.txt", "fullstack.txt")


def isolation_clause(agent: str) -> str:
    """Clause anti-débordement : seul le rapport de l'agent peut être écrit."""
    own = OWN_REPORT.get(agent or "", "")
    others = ", ".join(r for r in ALL_REPORTS if r != own)
    return (f"Ne produis QUE .opencode/resume/{own} : n'écris jamais {others} "
            f"(lecture autorisée, écriture interdite ; archivage vers .opencode/history/ autorisé).")

TASK_RE = re.compile(r"^\s*task_id\s*:\s*(\S+)\s*$", re.MULTILINE | re.IGNORECASE)
STATUS_RE = re.compile(r"^\s*status\s*:\s*(\S.*?)\s*$", re.MULTILINE | re.IGNORECASE)
CHECKLIST_RE = re.compile(r"^\s*checklist\s*:\s*\{(.*)\}\s*$", re.MULTILINE | re.IGNORECASE)
REPRISE_RE = re.compile(r"^\s*reprise\s*:\s*(\S+)\s*$", re.MULTILINE | re.IGNORECASE)
COMPLETED_RE = re.compile(r"^\s*completed_at\s*:\s*(\S.*?)\s*$", re.MULTILINE | re.IGNORECASE)


def report_map(text: str, key: str) -> dict:
    """Mapping declare `cle: {a: val, b: val}` d'un rapport."""
    pattern = re.compile(r"^\s*" + re.escape(key) + r"\s*:\s*\{(.*)\}\s*$",
                         re.MULTILINE | re.IGNORECASE)
    match = pattern.search(text or "")
    states: dict = {}
    if not match:
        return states
    for part in match.group(1).split(","):
        if ":" in part:
            name, _, value = part.partition(":")
            states[name.strip()] = value.strip()
    return states


def report_checklist(text: str) -> dict:
    """Mapping checklist declare dans un rapport (`checklist: {id: OK, ...}`)."""
    return {k: v.upper() for k, v in report_map(text, "checklist").items()}
SECTION_HEADER_RE = re.compile(r"^## Étape (frontend|backend)(?:\s*-\s*.+)?$")


def log(message: str) -> None:
    stamp = paint(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}]", "green")
    line = f"{stamp} {style_line(message)}"
    try:
        print(line, flush=True)
    except UnicodeEncodeError:
        # Console non UTF-8 (cp1252 sous Windows) : symboles remplaces, jamais
        # d'exception qui ferait tomber la vague.
        encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
        print(line.encode(encoding, errors="replace").decode(encoding, errors="replace"),
              flush=True)


# --- Sessions OpenCode : une session par (tâche, agent), rotation sur saturation ---
#
# Le watcher ne fait pas le travail d'OpenCode : il ne calcule pas les tokens,
# ne déduit pas la fenêtre ni le pourcentage d'usage. Il consulte les données
# exposées par OpenCode (via sayrhazi-modules.py :
# last_assistant_message, message_context_tokens, load_model_limits) et
# applique sa propre politique de rotation : nouvelle session quand l'usage
# atteint le seuil `session.max_usage` de sayrhazi.yaml (défaut 85 %) ou quand
# `time_compacting` change chez OpenCode (compaction). La décision est prise
# après la fin de l'agent, jamais pendant son exécution (`opencode run` est
# synchrone).
#
# Chaque appel ouvre une session neuve (`opencode run` sans `--session`) ou
# réutilise la dernière session connue de l'agent pour la tâche (`--session`),
# décidée ci-dessus. La session est titrée de façon déterministe et unique :
#
#     Sayrhazi <task_id> <agent> <run_id>
#
# La mémoire d'un agent reste dans les rapports (`.opencode/resume/`), pas dans
# un historique de conversation réinjecté. L'état des sessions est conservé
# dans `.opencode/state/watcher-state.yaml` (dernière session connue par agent,
# usage mesuré, rotation en attente).
#
# Historique : jusqu'à 0.12.x le watcher réutilisait `--session` par
# (tâche, agent) et estimait la saturation avec des compteurs cumulés en
# excluant `tokens_cache_read`. Cette exclusion était fausse (la relecture de
# cache fait partie du contexte) : le mécanisme fut supprimé en 0.13.0. La
# rotation s'appuie désormais exclusivement sur les métriques d'OpenCode.

RUN_ID_RE = re.compile(r"^\d{8}-\d{6}-[0-9a-f]{4}$")

# Unicité du run_id : le suffixe ne doit pas dépendre du PID seul (identique
# pour tous les threads d'une vague parallèle). On alterne un compteur de
# séquence et un sel aléatoire par processus : deux appels du même agent
# dans la même seconde, et deux watcher distincts, donnent deux titres
# distincts. Le verrou d'instance reste la vraie protection contre deux
# watchers sur un même projet.
_RUN_SEQ_LOCK = threading.Lock()
_RUN_SEQ = 0
# Sel d'instance : PID et millisecondes de démarrage, réduits à un octet.
_RUN_SALT_N = (os.getpid() ^ int(time.time() * 1000)) & 0xFF


def build_run_id(start: Optional[float] = None) -> str:
    """Identifiant d'appel unique et triable : horodatage + suffixe 4 hex.

    Le suffixe combine un compteur de séquence (unique même sous concurrence
    dans le processus) et un sel par watcher (unique entre deux instances),
    réduits en exactement 4 signes hexadécimaux.
    """
    global _RUN_SEQ
    with _RUN_SEQ_LOCK:
        _RUN_SEQ = (_RUN_SEQ + 1) % 0x10000
        seq = _RUN_SEQ
    # seq sur 8 bits hauts, sel (1 octet) sur les 8 bits bas.
    suffix = f"{(seq >> 8) & 0xFF:02x}{(seq & 0xFF) ^ _RUN_SALT_N:02x}"
    stamp = datetime.fromtimestamp(start if start is not None else time.time())
    return f"{stamp.strftime('%Y%m%d-%H%M%S')}-{suffix}"


def session_title(task_id: str, agent_file: str, run_id: str) -> str:
    """Titre de session : préfixe stable + identifiant d'appel."""
    return f"Sayrhazi {task_id} {agent_file} {run_id}"


# --- Briques partagées : lecture OpenCode (même répertoire que watch-work.py) ---
_here = Path(__file__).resolve().parent
if str(_here) not in sys.path:
    sys.path.insert(0, str(_here))
try:
    _mod = importlib.import_module("sayrhazi-modules")
    opencode_db_path = _mod.opencode_db_path
    find_sessions = _mod.find_sessions
    latest_auto_session = _mod.latest_auto_session
    last_assistant_message = _mod.last_assistant_message
    message_context_tokens = _mod.message_context_tokens
    message_model_key = _mod.message_model_key
    load_model_limits = _mod.load_model_limits
    session_time_compacting = _mod.session_time_compacting
except Exception:  # sayrhazi-modules est toujours présent à l'installation
    opencode_db_path = None
    find_sessions = None
    latest_auto_session = None
    last_assistant_message = None
    message_context_tokens = None
    message_model_key = None
    load_model_limits = None
    session_time_compacting = None


ANSI_COLORS = {"reset": "\x1b[0m", "cyan": "\x1b[36m", "yellow": "\x1b[33m",
               "green": "\x1b[32m", "red": "\x1b[31m", "magenta": "\x1b[35m"}

TASK_HL_RE = re.compile(r"\b[A-Z]+-\d[\d-]*")
PCT_RE = re.compile(r"\b\d{1,3}\s?%")


def _color_enabled() -> bool:
    """Couleurs console uniquement (jamais journal, jamais sortie redirigée)."""
    if os.environ.get("NO_COLOR") is not None:
        return False
    if os.environ.get("FORCE_COLOR") == "1":
        return True
    if os.environ.get("TERM", "") == "dumb":
        return False
    try:
        return sys.stdout.isatty()
    except Exception:
        return False


def paint(text: str, color: str) -> str:
    """Colore un fragment pour la console (texte brut si couleurs coupées)."""
    if not _color_enabled() or color not in ANSI_COLORS:
        return text
    return ANSI_COLORS[color] + text + ANSI_COLORS["reset"]


def strip_ansi(text: str) -> str:
    """Retire les séquences ANSI (garde-fou journal)."""
    return re.sub(r"\x1b\[[0-9;]*m", "", text or "")


ANSI_SPLIT_RE = re.compile(r"(\x1b\[[0-9;]*m)")


def _style_plain(text: str) -> str:
    """Peinture d'un fragment sans séquence ANSI (agents, task_id, %, alertes)."""
    styled = re.sub(r"\bERREUR\b", paint("ERREUR", "red"), text)
    styled = re.sub(r"\bATTENTION\b", paint("ATTENTION", "yellow"), styled)
    for name in sorted(set(ROLE_AGENT_FILE.values()), key=len, reverse=True):
        styled = re.sub(r"\b" + re.escape(name) + r"\b", paint(name, "cyan"), styled)
    styled = TASK_HL_RE.sub(lambda m: paint(m.group(0), "yellow"), styled)
    styled = PCT_RE.sub(lambda m: paint(m.group(0), "green"), styled)
    return styled


def style_line(message: str) -> str:
    """Mots importants d'une ligne console ; segments déjà colorés intacts."""
    if not _color_enabled():
        return message
    parts = ANSI_SPLIT_RE.split(message or "")
    for i in range(0, len(parts), 2):
        parts[i] = _style_plain(parts[i])
    return "".join(parts)


def parse_model_id(raw) -> str:
    """Id de modèle depuis la colonne `model` (JSON) ou une chaîne simple."""
    text = str(raw or "").strip()
    if text.startswith("{"):
        try:
            return str(json.loads(text).get("id", "") or "")
        except (ValueError, AttributeError):
            return ""
    return text


def short_model(model_id: str) -> str:
    """Nom court d'affichage (suffixe provider retiré, `-free` allégé)."""
    short = (model_id or "").split("/")[-1]
    if short.endswith("-free"):
        short = short[: -len("-free")]
    return short


def agent_model(project_root: Path, agent_file: str) -> Tuple[str, str]:
    """(modèle complet, modèle court) depuis le frontmatter de l'agent."""
    try:
        text = (project_root / ".opencode" / "agent" / (agent_file + ".md")).read_text(
            encoding="utf-8", errors="replace")
    except OSError:
        return "", ""
    match = re.search(r"^model\s*:\s*(\S+)", text, re.MULTILINE)
    full = match.group(1).strip() if match else ""
    return full, short_model(full)


TICK_SECONDS = 30


def format_duration(seconds: float) -> str:
    """Duree compacte : 5s, 1m, 2m14s, 1h02m03s."""
    total = max(0, int(seconds))
    if total < 60:
        return f"{total}s"
    minutes, rest = divmod(total, 60)
    if minutes < 60:
        return f"{minutes}m" if rest == 0 else f"{minutes}m{rest:02d}s"
    hours, minutes = divmod(minutes, 60)
    return f"{hours}h{minutes:02d}m{rest:02d}s"


CALL_TIMEOUT = 7200


def call_timeout(project_root: Path) -> int:
    """Duree max d'un appel agent (s) : session.call_timeout de sayrhazi.yaml, defaut 3600."""
    config = project_root / ".opencode" / "sayrhazi.yaml"
    try:
        text = config.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return CALL_TIMEOUT
    in_session = False
    for raw in text.splitlines():
        line = raw.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent == 0 and stripped == "session:":
            in_session = True
            continue
        if in_session:
            if indent == 0:
                break
            match = re.match(r"^\s*call_timeout\s*:\s*(\d+)\s*$", line)
            if match:
                return max(60, int(match.group(1)))
    return CALL_TIMEOUT


def _kill_tree(proc: "subprocess.Popen") -> None:
    """Tue le processus et ses enfants (Windows : taskkill /T ; POSIX : groupe)."""
    try:
        if IS_WINDOWS:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                           capture_output=True, text=True)
        else:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except (OSError, ProcessLookupError):
        try:
            proc.kill()
        except OSError:
            pass
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        pass


# Appels agents en cours (thread watcher du dashboard ou boucle standalone) :
# l'arret demande via l'UI doit tuer ces processus immediatement, pas attendre
# la fin du timeout d'appel (jusqu'a 2 h par defaut).
_ACTIVE_AGENT_PROCS: set = set()
_ACTIVE_AGENT_PROCS_LOCK = threading.Lock()


def _track_agent_proc(proc: "subprocess.Popen") -> None:
    with _ACTIVE_AGENT_PROCS_LOCK:
        _ACTIVE_AGENT_PROCS.add(proc)


def _untrack_agent_proc(proc: "subprocess.Popen") -> None:
    with _ACTIVE_AGENT_PROCS_LOCK:
        _ACTIVE_AGENT_PROCS.discard(proc)


def cancel_active_agent_calls() -> int:
    """Tue l'arbre de chaque appel agent en cours. Retourne le nombre tue."""
    with _ACTIVE_AGENT_PROCS_LOCK:
        procs = list(_ACTIVE_AGENT_PROCS)
    killed = 0
    for proc in procs:
        if proc.poll() is None:
            _kill_tree(proc)
            killed += 1
    return killed


def run_command(parts: list[str], cwd: Path, timeout: float = CALL_TIMEOUT) -> "subprocess.CompletedProcess":
    """Execute une commande et tue tout l'arbre en cas de timeout.

    `subprocess.run(shell=True, timeout=...)` ne tue que le shell sous Windows :
    l'enfant garde les pipes ouverts et l'attente peut durer bien au-dela du
    timeout (constate : 70 min pour 600 s). Ici l'arbre entier est tue.
    """
    if IS_WINDOWS:
        command_str = " ".join(f'"{p}"' if " " in p else p for p in parts)
        proc = subprocess.Popen(command_str, cwd=str(cwd), shell=True,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8", errors="replace")
    else:
        proc = subprocess.Popen(parts, cwd=str(cwd),
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8", errors="replace",
                                start_new_session=True)
    _track_agent_proc(proc)
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_tree(proc)
        out, err = proc.communicate()
        raise subprocess.TimeoutExpired(proc.args, timeout, output=out, stderr=err)
    finally:
        _untrack_agent_proc(proc)
    return subprocess.CompletedProcess(proc.args, proc.returncode, out, err)


def find_project_root(start: Path) -> Optional[Path]:
    """Remonte depuis start jusqu'à trouver .opencode/sayrhazi.yaml."""
    current = start.resolve()
    for candidate in [current, *current.parents]:
        if (candidate / ".opencode" / "sayrhazi.yaml").is_file():
            return candidate
        if (candidate / ".opencode" / "agent").is_dir() and (candidate / "AGENTS.md").is_file():
            return candidate
    # Cas script installé dans .opencode/ : racine = parent de .opencode/
    if start.name == ".opencode" and (start / "sayrhazi.yaml").is_file():
        return start.parent
    try:
        script_parent = Path(__file__).resolve().parent
        if script_parent.name == ".opencode":
            return script_parent.parent
        if (script_parent.parent / ".opencode" / "sayrhazi.yaml").is_file():
            return script_parent.parent
    except NameError:
        pass
    return None


def file_hash(path: Path) -> Optional[str]:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except FileNotFoundError:
        return None
    except OSError as exc:
        log(f"ERREUR lecture {path}: {exc}")
        return None


def _content_hashes(root: Path) -> dict:
    """Empreintes des sources (frontend/, backend/) hors outillage et artefacts."""
    hashes: dict = {}
    skip = ("node_modules", "dist", ".git", "__pycache__", ".venv", ".opencode")
    for part in ("frontend", "backend"):
        base = root / part
        if not base.is_dir():
            continue
        for path in sorted(base.rglob("*")):
            if not path.is_file() or any(p in skip for p in path.parts):
                continue
            try:
                hashes[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
            except OSError:
                pass
    return hashes


def counters_path(root: Path) -> Path:
    return root / ".opencode" / "state" / COUNTERS_FILE


def load_counters(root: Path) -> dict:
    """Gardes de boucle {'{etape}:{task_id}': {'count': n, 'sources': {fichier: hash}}}."""
    path = counters_path(root)
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    counters: dict = {}
    for key, item in (data.get("counters") or {}).items():
        if isinstance(item, dict):
            counters[str(key)] = {
                "count": int(item.get("count") or 0),
                "sources": item.get("sources") if isinstance(item.get("sources"), dict) else {}}
    return counters


def save_counters(root: Path, counters: dict) -> Path:
    """Ecriture atomique (temporaire puis remplacement) des gardes de boucle."""
    path = counters_path(root)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps({"counters": counters}, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    tmp.replace(path)
    return path


# --- Reprise : decision du plan (reprise/next_agents/controls_to_replay) -------
# Consommation persistante : une reprise livree ne se relance plus au
# redemarrage du watcher, y compris si le plan est edite ensuite.

REPRISE_FILE = "reprise-state.json"


def reprise_state_path(root: Path) -> Path:
    return root / ".opencode" / "state" / REPRISE_FILE


STATE_SCHEMA = 2
MAX_CONSUMPTION_ATTEMPTS = 3


def _state_default() -> dict:
    return {"schema": STATE_SCHEMA, "reprises": {}, "consumed": {}}


def _migrate_state(data) -> dict:
    """v1 = mapping plat de reprises ; v2 = {schema, reprises, consumed}."""
    if not isinstance(data, dict):
        return _state_default()
    if "reprises" in data or "consumed" in data:
        data.setdefault("reprises", {})
        data.setdefault("consumed", {})
        data["schema"] = STATE_SCHEMA
        return data
    return {"schema": STATE_SCHEMA, "reprises": data, "consumed": {}}


def load_state_data(root: Path) -> dict:
    """Etat unique du watcher (reprises + déclenchements consommés)."""
    path = reprise_state_path(root)
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return _state_default()
    return _migrate_state(data)


def save_state_data(root: Path, data: dict) -> Path:
    path = reprise_state_path(root)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    tmp.replace(path)
    return path


def load_reprise_state(root: Path) -> dict:
    return dict(load_state_data(root).get("reprises") or {})


def save_reprise_state(root: Path, state: dict) -> Path:
    data = load_state_data(root)
    data["reprises"] = state
    return save_state_data(root, data)


def meaningful_hash(path: Path) -> Optional[str]:
    """Empreinte du contenu significatif (horodatages ignorés).

    Un rapport réémis à l'identique avec un nouveau `completed_at` est un
    doublon, pas un nouveau déclenchement.
    """
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    lines = [line for line in text.splitlines()
             if not re.match(r"^\s*(completed_at|date)\s*:", line, re.IGNORECASE)]
    return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()


def consumption_key(task_id: str, stage_id: str, trigger_report: str,
                    content_hash: Optional[str], decision: str = "") -> str:
    payload = f"{task_id}|{stage_id}|{trigger_report}|{content_hash or ''}|{decision}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def refresh_consumption(data: dict, resume: Path) -> list[str]:
    """Marque consommée toute tentative dont la livraison est retrouvée."""
    notes: list[str] = []
    for _key, entry in sorted((data.get("consumed") or {}).items()):
        if not isinstance(entry, dict) or entry.get("status") != "attempted":
            continue
        report = entry.get("report")
        if not report:
            continue
        try:
            mtime = (Path(resume) / report).stat().st_mtime
        except OSError:
            continue
        if mtime > float(entry.get("trigger_mtime") or 0):
            entry["status"] = "consumed"
            entry["delivered_at"] = _ts_to_iso(mtime)
            notes.append(f"{entry.get('stage')} ({entry.get('task_id')}) "
                         f"livraison retrouvee - consommee")
    return notes


def consumption_cycle(root: Path, triggers: dict, found: list,
                      escalated: set) -> tuple[list, dict]:
    """Filtre les déclenchements déjà consommés et borne les relances.

    Au démarrage : une empreinte consommée est ignorée ; une tentative sans
    livraison est relancée tant qu'elle reste sous le plafond, puis escaladée.
    Retourne (items retenus, {(etape: tache): cle de consommation}).
    """
    data = load_state_data(root)
    consumed = data.get("consumed")
    consumed = consumed if isinstance(consumed, dict) else {}
    resume = Path(root) / ".opencode" / "resume"
    notes = refresh_consumption(data, resume)
    for note in notes:
        log(f"État : {note}")
    if notes:
        save_state_data(root, data)
    kept: list = []
    keys: dict = {}
    for stage, task_id, why in found:
        sid = str(stage.get("id") or "")
        trigger_report = str((stage.get("trigger") or {}).get("report") or "")
        decision = ""
        if sid in REWORK_STAGES:
            plan = triggers.get("plan.txt") or {}
            decision = decision_fingerprint({"task_id": plan.get("task_id"),
                                             "nexts": plan.get("nexts") or [],
                                             "replay": plan.get("replay") or []})
        content = meaningful_hash(resume / trigger_report) if trigger_report else None
        ckey = consumption_key(task_id, sid, trigger_report, content, decision)
        entry = consumed.get(ckey)
        if isinstance(entry, dict):
            if entry.get("status") == "consumed":
                continue
            if int(entry.get("attempts") or 0) >= MAX_CONSUMPTION_ATTEMPTS:
                if ckey not in escalated:
                    escalated.add(ckey)
                    log(f"État : {sid} ({task_id}) {MAX_CONSUMPTION_ATTEMPTS} tentatives "
                        f"sans livraison - escalade humaine")
                continue
        kept.append((stage, task_id, why))
        keys[f"{sid}:{task_id}"] = ckey
    return kept, keys


def record_consumption(root: Path, keys: dict, todo: list, done_keys: set,
                       triggers: dict) -> None:
    """Après une vague : consommée si livrée, sinon tentée (compteur borné)."""
    if not keys:
        return
    data = load_state_data(root)
    consumed = data.setdefault("consumed", {})
    for key, stage, task_id, _why in todo:
        ckey = keys.get(f"{stage.get('id')}:{task_id}")
        if not ckey:
            continue
        trigger = str((stage.get("trigger") or {}).get("report") or "")
        entry = consumed.setdefault(ckey, {
            "stage": stage.get("id"), "task_id": task_id, "trigger": trigger,
            "trigger_mtime": float((triggers.get(trigger) or {}).get("mtime") or 0.0),
            "report": ROLE_REPORT.get(stage.get("agent") or ""), "attempts": 0})
        entry["attempts"] = int(entry.get("attempts") or 0) + 1
        entry["at"] = _iso_now()
        if key in done_keys:
            entry["status"] = "consumed"
            entry["delivered_at"] = _iso_now()
        else:
            entry["status"] = "attempted"
    save_state_data(root, data)


def _ts_to_iso(ts: float) -> str:
    from datetime import datetime, timezone
    try:
        return (datetime.fromtimestamp(float(ts), timezone.utc).astimezone()
                .replace(microsecond=0).isoformat())
    except (TypeError, ValueError, OSError, OverflowError):
        return ""


def _iso_to_ts(value) -> float:
    from datetime import datetime
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return 0.0


def decision_fingerprint(plan: dict) -> str:
    """Empreinte de la decision : un contenu change sous le meme id = nouvelle reprise."""
    payload = json.dumps({"task_id": plan.get("task_id"),
                          "agents": plan.get("nexts") or [],
                          "controls": plan.get("replay") or []}, sort_keys=True)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def report_delivered(path: Path, task_id: str, since: float) -> bool:
    """Rapport complet (task_id, statut, completed_at) et posterieur a la decision."""
    data = parse_report_full(path)
    if data["task_id"] != task_id or not data["status"] or not data["completed"]:
        return False
    return (data["mtime"] or 0) > since


def track_reprise(root: Path, triggers: dict, outputs: dict) -> dict:
    """Etat persistant de la reprise en cours (champs du plan).

    - identite stable : `reprise` + empreinte de la decision ;
    - `pending` tant que la livraison attendue n'est pas constatee ;
    - `done` des qu'elle l'est, qu'un nouveau verdict posterieur exige un
      nouveau triage, ou que Lawibrahim a accepte les reserves (controles OK).
    Un redemarrage ne relance donc plus une reprise livree ; sans livraison,
    une coupure provoque une relance (at-least-once), jamais une perte.
    """
    plan = triggers.get("plan.txt") or {}
    reprise_id = str(plan.get("reprise") or "").strip()
    if not reprise_id:
        return {}
    fingerprint = decision_fingerprint(plan)
    state = load_reprise_state(root)
    archived = archived_task_ids(root)
    for _rid, item in state.items():
        if (isinstance(item, dict) and item.get("task_id") in archived
                and item.get("status") != "done"):
            item["status"] = "done"
            item["archived"] = True
    entry = state.get(reprise_id)
    if not isinstance(entry, dict) or entry.get("fingerprint") != fingerprint:
        entry = {"id": reprise_id, "fingerprint": fingerprint, "task_id": plan.get("task_id"),
                 "status": "pending", "decision_at": _ts_to_iso(plan.get("mtime") or 0.0),
                 "observed_at": _iso_now(),
                 "agents": list(plan.get("nexts") or []),
                 "controls": list(plan.get("replay") or []),
                 "attempts": [], "delivered": {}}
        state[reprise_id] = entry
    entry["id"] = reprise_id
    entry["plan_completed_at"] = plan.get("completed_at") or entry.get("plan_completed_at") or ""
    task_id = entry.get("task_id")
    decision_ts = _iso_to_ts(entry.get("decision_at"))
    resume = Path(root) / ".opencode" / "resume"
    # Livraisons constatees : enregistrees pour l'audit, meme si la reprise est
    # ensuite close par un nouveau verdict (delivered n'est jamais efface).
    expected = [(name, ROLE_REPORT.get(name, ""), name) for name in entry.get("agents") or []]
    expected += [(name, REPLAY_REPORTS.get(name, ""), CONTROL_AGENTS.get(name, ""))
                 for name in entry.get("controls") or []]
    delivered: dict = {}
    for name, report, agent in expected:
        if not report:
            continue
        data = parse_report_full(resume / report)
        if report_delivered(resume / report, task_id, decision_ts):
            delivered[name] = {"report": report, "agent": agent or name,
                               "completed_at": data.get("completed_at") or "",
                               "status": data.get("status") or ""}
    if delivered:
        entry.setdefault("delivered", {}).update(delivered)
    # Nouveau verdict posterieur a la decision : reprise close, triage obligatoire.
    verdict_mtime = max([(triggers.get(rep) or {}).get("mtime", 0)
                         for rep in set(REPLAY_REPORTS.values())
                         if (triggers.get(rep) or {}).get("task_id") == task_id] or [0])
    if verdict_mtime > decision_ts:
        entry["status"] = "done"
        entry["superseded"] = True
    # Reserves acceptees : Lawibrahim a passe les controles concernes a OK.
    controls_state = plan.get("controls") or {}
    if entry.get("controls") and all(
            str(controls_state.get(name, "")).upper() == "OK" for name in entry["controls"]):
        entry["status"] = "done"
        entry["accepted"] = True
    if entry.get("status") == "pending" and expected and len(delivered) == len(expected):
        entry["status"] = "done"
    entry["phase"] = ("clos" if entry.get("status") == "done"
                      else ("correction" if entry.get("agents") else "rejeu"))
    state[reprise_id] = entry
    save_reprise_state(root, state)
    return entry


def record_reprise_attempt(root: Path, reprise_id: str, agent: str, outcome: str) -> None:
    """Trace un lancement d'agent dans la reprise (audit, pas une decision)."""
    if not reprise_id:
        return
    state = load_reprise_state(root)
    entry = state.get(reprise_id)
    if not isinstance(entry, dict):
        return
    attempts = entry.get("attempts")
    if not isinstance(attempts, list):
        attempts = []
    attempts.append({"agent": agent, "launched_at": _iso_now(), "outcome": outcome})
    entry["attempts"] = attempts[-20:]
    save_reprise_state(root, state)


def validate_reprise_state(root: Path) -> list[str]:
    """Invariants de l'etat de reprise (informatif, jamais bloquant).

    Horodatages ISO reels, livraison posterieure a la prise en charge,
    lancements anterieurs a la livraison, vocabulaire ferme des outcomes.
    """
    notes: list[str] = []
    state = load_reprise_state(root)
    for reprise_id, entry in sorted(state.items()):
        if not isinstance(entry, dict):
            notes.append(f"reprise {reprise_id} : entree invalide")
            continue
        decision = _iso_to_ts(entry.get("decision_at"))
        if not decision:
            notes.append(f"reprise {reprise_id} : decision_at absent ou non ISO")
        observed = _iso_to_ts(entry.get("observed_at"))
        if not observed:
            notes.append(f"reprise {reprise_id} : observed_at absent ou non ISO")
        plan_done = _iso_to_ts(entry.get("plan_completed_at"))
        if plan_done and observed and observed + 1 < plan_done:
            notes.append(f"reprise {reprise_id} : observed_at anterieur a plan_completed_at")
        for name, info in (entry.get("delivered") or {}).items():
            if not isinstance(info, dict):
                notes.append(f"reprise {reprise_id} : delivered[{name}] invalide")
                continue
            done = _iso_to_ts(info.get("completed_at"))
            if not done:
                notes.append(f"reprise {reprise_id} : delivered[{name}] sans completed_at ISO")
            elif decision and done <= decision:
                notes.append(f"reprise {reprise_id} : delivered[{name}] non posterieur a decision_at")
            launched = [_iso_to_ts(a.get("launched_at")) for a in entry.get("attempts") or []
                        if isinstance(a, dict) and a.get("agent") == info.get("agent")]
            launched = [ts for ts in launched if ts]
            if done and launched and max(launched) > done:
                notes.append(f"reprise {reprise_id} : lancement posterieur a delivered[{name}]")
        for attempt in entry.get("attempts") or []:
            if not isinstance(attempt, dict):
                notes.append(f"reprise {reprise_id} : tentative invalide")
                continue
            if attempt.get("outcome") not in OUTCOME_VALUES:
                notes.append(f"reprise {reprise_id} : outcome `{attempt.get('outcome')}` inconnu")
            if not _iso_to_ts(attempt.get("launched_at")):
                notes.append(f"reprise {reprise_id} : launched_at absent ou non ISO")
    return notes


def parse_backend_report(path: Path) -> Tuple[Optional[str], Optional[str]]:
    """Extrait (task_id, status) depuis backend.txt. Retourne (None, None) si absent."""
    try:
        text = path.read_text(encoding="utf-8", errors="replace").lstrip(chr(0xFEFF))
    except FileNotFoundError:
        return None, None
    except OSError as exc:
        log(f"ERREUR lecture {path}: {exc}")
        return None, None
    task = TASK_RE.search(text)
    status = STATUS_RE.search(text)
    task_id = task.group(1).strip() if task else None
    stat = status.group(1).strip().upper() if status else None
    return task_id, stat


def _strip_hash(line: str) -> str:
    out: list[str] = []
    quote: Optional[str] = None
    for i, ch in enumerate(line):
        if quote:
            out.append(ch)
            if ch == quote:
                quote = None
        elif ch in ("'", '"'):
            quote = ch
            out.append(ch)
        elif ch == "#" and out and out[-1] == " ":
            break
        else:
            out.append(ch)
    return "".join(out).rstrip()


def _scalar(value: str):
    text = value.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ("'", '"'):
        return text[1:-1]
    low = text.lower()
    if low == "true":
        return True
    if low == "false":
        return False
    return text


def parse_workflow_minimal(path: Path) -> Tuple[Optional[dict], Optional[str]]:
    """Sous-ensemble YAML pour workflow.yaml (miroir d'engine/workflow.py).

    Mappings imbriqués (2 espaces) + listes `- ` + commentaires. Retourne
    (config, None) ou (None, erreur). Toute forme hors sous-ensemble = erreur
    claire, jamais devinée.
    """
    if not path.is_file():
        return None, "absent"
    try:
        raw_lines = path.read_text(encoding="utf-8", errors="replace").lstrip(chr(0xFEFF)).splitlines()
    except OSError as exc:
        return None, f"illisible : {exc}"
    items: list[tuple[int, int, str]] = []
    for lineno, raw in enumerate(raw_lines, 1):
        if not raw.strip() or raw.strip().startswith("#"):
            continue
        line = _strip_hash(raw)
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent % 2:
            return None, f"ligne {lineno} : indentation impaire"
        items.append((lineno, indent, line.strip()))

    def block(pos: int, indent: int) -> Tuple[dict, int]:
        data: dict = {}
        while pos < len(items):
            lineno, ind, content = items[pos]
            if ind < indent:
                break
            if ind > indent:
                raise _WorkflowSyntax(f"ligne {lineno} : inattendu `{content}`")
            if content.startswith("- ") or ":" not in content:
                raise _WorkflowSyntax(f"ligne {lineno} : attendu `cle: valeur`")
            key, _, value = content.partition(":")
            key, value = key.strip(), value.strip()
            if value == "":
                if pos + 1 < len(items) and items[pos + 1][1] > indent:
                    child, pos = _node(pos + 1, items[pos + 1][1])
                    data[key] = child
                else:
                    data[key] = None
                    pos += 1
            else:
                data[key] = _scalar(value)
                pos += 1
        return data, pos

    def _node(pos: int, indent: int):
        if items[pos][2].startswith("- "):
            return seq(pos, indent)
        return block(pos, indent)

    def seq(pos: int, indent: int) -> Tuple[list, int]:
        out: list = []
        while pos < len(items):
            lineno, ind, content = items[pos]
            if ind < indent or not content.startswith("- "):
                break
            if ind > indent:
                raise _WorkflowSyntax(f"ligne {lineno} : inattendu `{content}`")
            rest = content[2:].strip()
            if ":" in rest and not rest.startswith(("[", "'", '"')):
                key, _, value = rest.partition(":")
                key, value = key.strip(), value.strip()
                item = {key: _scalar(value)} if value else {key: None}
                pos += 1
                if value == "" and pos < len(items) and items[pos][1] > indent:
                    child, pos = _node(pos, items[pos][1])
                    item[key] = child
                elif pos < len(items) and items[pos][1] > indent and not items[pos][2].startswith("- "):
                    sub, pos = block(pos, items[pos][1])
                    item.update(sub)
                out.append(item)
            else:
                out.append(_scalar(rest))
                pos += 1
        return out, pos

    try:
        data, pos = block(0, 0)
    except _WorkflowSyntax as exc:
        return None, str(exc)
    if pos != len(items):
        return None, f"ligne {items[pos][0]} : inattendu `{items[pos][2]}`"
    return data, None


class _WorkflowSyntax(ValueError):
    pass


def read_conditions(project_root: Path) -> dict:
    """Indicateurs quality.* de sayrhazi.yaml et champs du plan (défaut False)."""
    conditions = {name: False for name in (
        "security_required", "visual_qa_required", "design_required",
        "frontend_qa_required", "frontend_qa_avant_backend")}
    config = project_root / ".opencode" / "sayrhazi.yaml"
    try:
        text = config.read_text(encoding="utf-8", errors="replace")
    except OSError:
        text = ""
    if text:
        mapping = {"security_required": "security_audit_required_by_default",
                   "visual_qa_required": "visual_qa_required"}
        for condition, key in mapping.items():
            match = re.search(r"^\s*" + re.escape(key) + r"\s*:\s*(\S+)", text, re.MULTILINE | re.IGNORECASE)
            if match and match.group(1).strip().lower() == "true":
                conditions[condition] = True
    # Le plan decide du moment de la QA frontend (jamais un agent seul).
    plan = project_root / ".opencode" / "resume" / "plan.txt"
    try:
        plan_text = plan.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return conditions
    match = re.search(r"^\s*frontend_qa\s*:\s*(\S+)", plan_text, re.MULTILINE | re.IGNORECASE)
    mode = match.group(1).strip().strip("\"'").lower() if match else ""
    if mode in ("avant_backend", "apres_integration"):
        conditions["frontend_qa_required"] = True
    if mode == "avant_backend":
        conditions["frontend_qa_avant_backend"] = True
    # Hierarchie : le plan de la tache active fait foi (controls_required puis
    # controls) ; sayrhazi.yaml ne sert que de defaut projet quand il se tait.
    required = report_flow_list(plan_text, "controls_required")
    declared = report_map(plan_text, "controls")
    if required:
        conditions["security_required"] = "security" in required
        conditions["visual_qa_required"] = "visual_qa" in required
    elif declared:
        for condition, name in (("security_required", "security"),
                                ("visual_qa_required", "visual_qa")):
            if name in declared:
                conditions[condition] = (declared[name].strip().upper() != "NON REQUIS")
    return conditions


def archived_task_ids(project_root: Path) -> set:
    """Tâches archivées (`.opencode/features/*.md` : `task_id:` ou titre)."""
    ids: set = set()
    features = Path(project_root) / ".opencode" / "features"
    if not features.is_dir():
        return ids
    for path in features.glob("*.md"):
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        match = (re.search(r"^task_id\s*:\s*(\S+)", text, re.MULTILINE)
                 or re.search(r"^#\s+(\S+)", text, re.MULTILINE))
        if match:
            ids.add(match.group(1))
    return ids


def prune_stale_triggers(triggers: dict, project_root: Path) -> list[str]:
    """Retire les déclencheurs d'une autre tâche que l'active, ou archivée.

    Retourne les messages à journaliser (jamais silencieux).
    """
    notes: list[str] = []
    active = (triggers.get("plan.txt") or {}).get("task_id")
    archived = archived_task_ids(project_root)
    for name in sorted(triggers):
        if name == "plan.txt":
            continue
        task_id = (triggers.get(name) or {}).get("task_id")
        if task_id and archived and task_id in archived:
            notes.append(f"{name} ignore (tache archivee {task_id})")
            del triggers[name]
        elif active and task_id and task_id != active:
            notes.append(f"{name} ignore (tache perimee {task_id} != {active})")
            del triggers[name]
    return notes


def output_covers(output_file: Path, task_id: str, trigger_mtime: float) -> bool:
    """Point 7 généralisé : le rapport de sortie couvre-t-il ce task_id ?

    Vrai si le fichier existe, mentionne le task_id et est plus récent que le
    déclencheur (un nouveau rapport déclencheur relance légitimement).
    """
    if not output_file.is_file():
        return False
    try:
        text = output_file.read_text(encoding="utf-8", errors="replace")
        mtime = output_file.stat().st_mtime
    except OSError:
        return False
    return task_id in text and mtime >= trigger_mtime


def fullstack_section_status(path: Path, section: str) -> str | None:
    """Lit le stage_status d'une section de fullstack.txt.

    Retourne le statut (ex. "TERMINÉ") ou None si la section est absente.
    """
    try:
        text = path.read_text(encoding="utf-8", errors="replace").lstrip("\ufeff")
    except OSError:
        return None
    current = None
    for raw in text.splitlines():
        m = SECTION_HEADER_RE.match(raw.strip())
        if m:
            current = m.group(1)
            continue
        if current == section:
            mm = re.match(r"^\s*stage_status\s*:\s*(\S.*)$", raw, re.IGNORECASE)
            if mm:
                return mm.group(1).strip().strip('"').strip("'")
    return None


def eligible_transitions(config: dict, triggers: dict, conditions: dict, outputs: dict,
                         fullstack_sections: dict | None = None,
                         invalidate: set | None = None,
                         reprise: dict | None = None) -> list:
    """Étapes éligibles, sans effet de bord (testable).

    config : workflow parsé. triggers : {rapport: {task_id, status, mtime,
    next, nexts, replay}} (rapports stables uniquement). conditions :
    {nom: bool}. outputs : {rapport: {task_id, mtime}} (rapports de sortie
    existants). fullstack_sections : {nom_section: statut} optionnel, pour
    verrouiller l'étape backend tant que la section frontend n'est pas TERMINÉ.
    invalidate : ids d'étapes dont l'ancien verdict ne compte plus (rejeu décidé
    par le plan), le contrôle anti-double est alors ignoré pour elles.
    Retourne [(stage, task_id, raison), ...] pour les stages auto: true.
    """
    eligible: list = []
    invalidate = set(invalidate or ())
    stages = config.get("stages") if isinstance(config, dict) else None
    if not isinstance(stages, list):
        return eligible
    for stage in stages:
        if not isinstance(stage, dict) or not stage.get("auto", False):
            continue
        sid = stage.get("id", "?")
        trigger = stage.get("trigger") or {}
        report, status = trigger.get("report"), trigger.get("status")
        current = triggers.get(report)
        if current is None:
            continue
        task_id = current.get("task_id")
        if not task_id:
            continue
        declared = (status or "").strip().upper()
        actual = current.get("status")
        legacy_ok = (report == "frontend.txt"
                     and actual in LEGACY_FRONTEND_STATUSES.get(declared, ()))
        if actual != declared and not legacy_ok:
            continue
        condition = stage.get("condition")
        if condition and not conditions.get(condition, False):
            continue
        # Sequence apres backend : review acceptee -> security (si requise) ->
        # QA integree. Un controle non accepte (ou CORRECTIONS) bloque la suite.
        if report == "backend.txt" and sid in CONTROL_SEQUENCE:
            ready = True
            for previous in CONTROL_SEQUENCE[:CONTROL_SEQUENCE.index(sid)]:
                if previous == "security" and not conditions.get("security_required", False):
                    continue
                prev = triggers.get(previous + ".txt") or {}
                if not (prev.get("task_id") == task_id and
                        (prev.get("status") or "") in ACCEPTED_VERDICTS):
                    ready = False
                    break
            if not ready:
                continue
        # Rework : Lawibrahim decide (plan.txt `next_agents`), le rapport du
        # controle ne fait que suggerer. Sans decision fraiche (plan plus recent
        # que le verdict), l'etape part en triage vers l'architecte. Une
        # decision sans destinataire = rejeu seul (aucun correcteur).
        if sid in REWORK_STAGES:
            plan = triggers.get("plan.txt") or {}
            if reprise:
                # Reprise identifiee : l'etat persistant decide, pas les mtimes.
                if reprise.get("status") == "pending":
                    targets = list(reprise.get("agents") or [])
                    if not targets:
                        continue  # decision « rejeu seul » : aucun correcteur
                elif reprise.get("superseded"):
                    targets = ["architect"]  # nouveau verdict : triage
                else:
                    continue  # reprise livree/acceptee : plus rien a lancer
            else:
                # Repli historique (plan sans champ `reprise`).
                fresh = plan.get("mtime", 0) > (current.get("mtime") or 0)
                targets = list(plan.get("nexts") or []) if fresh else []
                if fresh and not targets:
                    continue
                if not targets:
                    targets = ["architect"]
            for target in targets:
                routed = dict(stage)
                routed["agent"] = target
                if target != "architect":
                    output = ROLE_REPORT.get(target)
                    if not output:
                        continue
                    out = outputs.get(output)
                    decided_at = _iso_to_ts((reprise or {}).get("decision_at")) or float(plan.get("mtime") or 0)
                    if out and out.get("task_id") == task_id and out.get("mtime", 0) >= decided_at:
                        continue
                eligible.append((routed, task_id, f"{sid} prêt ({task_id}) -> {target}"))
            continue
        agent = stage.get("agent")
        output_report = ROLE_REPORT.get(agent or "")
        if not output_report:
            continue
        # Règle fullstack : l'étape backend ne démarre que si la section
        # frontend de fullstack.txt est TERMINÉ.
        if output_report == "fullstack.txt" and agent in ("backend", "build-back"):
            if fullstack_sections is None or fullstack_sections.get("frontend") != "TERMINÉ":
                continue
        # QA frontend requise avant le backend : Bamse attend un verdict accepte.
        if agent in ("backend", "build-back") and conditions.get("frontend_qa_avant_backend"):
            qa = triggers.get("qa.txt") or {}
            qa_ok = (qa.get("task_id") == task_id and
                     (qa.get("status") or "") in ("VALIDÉ", "VALIDÉ AVEC RÉSERVES"))
            if not qa_ok:
                continue
        if sid not in invalidate:
            out = outputs.get(output_report)
            if out and out.get("task_id") == task_id and out.get("mtime", 0) >= current.get("mtime", 0):
                continue
        eligible.append((stage, task_id, f"{sid} prêt ({task_id})"))
    return eligible


def replay_invalidation(triggers: dict, outputs: dict,
                        reprise: dict | None = None) -> set:
    """Etapes a rejouer selon la decision du plan (`controls_to_replay`).

    Avec `reprise` (identite persistante) : actif seulement si la reprise est
    encore `pending`, si la correction decidee a ete livree, et pour les
    controles dont le verdict est anterieur a la decision.
    Sans `reprise` (repli historique) : decision fraiche = plan plus recent
    que les verdicts de la meme tache.
    """
    plan = triggers.get("plan.txt") or {}
    if reprise is not None:
        if reprise.get("status") != "pending":
            return set()
        task_id = reprise.get("task_id")
        decided_at = _iso_to_ts(reprise.get("decision_at"))
        for agent in reprise.get("agents") or []:
            out = outputs.get(ROLE_REPORT.get(agent, "")) or {}
            if out.get("task_id") != task_id or out.get("mtime", 0) <= decided_at:
                return set()  # correction decidee pas encore livree
        invalid: set = set()
        for control in reprise.get("controls") or []:
            report = REPLAY_REPORTS.get(control)
            if not report:
                continue
            out = outputs.get(report) or {}
            if out.get("task_id") != task_id or out.get("mtime", 0) <= decided_at:
                invalid.add(REPLAY_STAGES.get(control, control))
        return invalid

    replay = set(plan.get("replay") or [])
    plan_mtime = plan.get("mtime", 0)
    if not replay or not plan_mtime:
        return set()
    task_id = plan.get("task_id")
    verdict_mtime = max([(triggers.get(rep) or {}).get("mtime", 0)
                         for rep in set(REPLAY_REPORTS.values())
                         if (triggers.get(rep) or {}).get("task_id") == task_id] or [0])
    if plan_mtime <= verdict_mtime:
        return set()  # nouveau verdict arrive : triage a refaire
    for name in plan.get("nexts") or []:
        report = ROLE_REPORT.get(name, "")
        if (outputs.get(report) or {}).get("mtime", 0) < plan_mtime:
            return set()  # correction decidee pas encore livree
    invalid = set()
    for control in replay:
        report = REPLAY_REPORTS.get(control)
        if not report:
            continue
        if (outputs.get(report) or {}).get("mtime", 0) < plan_mtime:
            invalid.add(REPLAY_STAGES.get(control, control))
    return invalid


def parse_report_file(path: Path) -> Tuple[Optional[str], Optional[str], Optional[float]]:
    """(task_id, status, mtime) d'un rapport, ou (None, None, None)."""
    data = parse_report_full(path)
    return (data["task_id"], data["status"], data["mtime"])


def parse_report_full(path: Path) -> dict:
    """(task_id, status, mtime, next_agents, checklist) d'un rapport.

    Les rapports sans `task_id` sont ignorés ({task_id: None, ...}).
    """
    empty = {"task_id": None, "status": None, "mtime": None, "next": "", "nexts": [],
             "replay": [], "reprise": "", "controls": {}, "completed_at": "",
             "completed": False,
             "checklist": {}}
    try:
        text = path.read_text(encoding="utf-8", errors="replace").lstrip(chr(0xFEFF))
        mtime = path.stat().st_mtime
    except OSError:
        return empty
    task = TASK_RE.search(text)
    status = STATUS_RE.search(text)
    if not task:
        return empty
    candidates = list(dict.fromkeys(report_next_agents(text)))
    expected = EXPECTED_DESTINATAIRE.get(f"{path.name}:{(status.group(1).strip().upper() if status else '')}")
    declared = candidates[0] if candidates else ""
    next_agent = declared or (expected or "")
    return {"task_id": task.group(1).strip(),
            "status": status.group(1).strip().upper() if status else None,
            "mtime": mtime, "next": next_agent, "nexts": candidates,
            "replay": report_flow_list(text, "controls_to_replay"),
            "reprise": (REPRISE_RE.search(text).group(1).strip() if REPRISE_RE.search(text) else ""),
            "controls": report_map(text, "controls"),
            "completed_at": (COMPLETED_RE.search(text).group(1).strip().strip(chr(34)).strip(chr(39))
                             if COMPLETED_RE.search(text) else ""),
            "completed": bool(COMPLETED_RE.search(text)),
            "checklist": report_checklist(text)}


def _engine_dir() -> Optional[Path]:
    """engine/ du noyau installe (a cote de runtimes/), ou None."""
    try:
        root = Path(__file__).resolve().parents[3]
    except IndexError:
        return None
    candidate = root / "engine"
    return candidate if candidate.is_dir() else None


def checklist_blocks(project_root: Path, declared: dict, stage_status: str) -> list[str]:
    """Points de checklist obligatoires declares KO : interdisent TERMINE.

    Ne bloque que sur un KO declare (un ancien rapport sans checklist reste lu).
    Retourne [] si le moteur de skills n'est pas disponible.
    """
    if not declared or str(stage_status or "").strip().upper() != "TERMINÉ":
        return []
    engine = _engine_dir()
    if engine is None:
        return []
    try:
        if str(engine) not in sys.path:
            sys.path.insert(0, str(engine))
        import skill_registry
    except Exception:
        return []
    opencode = project_root / ".opencode"
    catalog, _notes = skill_registry.load_catalog(opencode / "skills")
    if not catalog:
        return []
    config_file = opencode / "sayrhazi.yaml"
    config_text = ""
    if config_file.is_file():
        try:
            config_text = config_file.read_text(encoding="utf-8", errors="replace")
        except OSError:
            config_text = ""
    plan_ids: list = []
    plan = opencode / "resume" / "plan.txt"
    if plan.is_file():
        try:
            plan_ids = skill_registry.plan_skills(plan.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            plan_ids = []
    active, _ = skill_registry.resolve_skills(
        catalog, skill_registry.config_from_text(config_text), plan_ids, "build-front")
    return [item["id"] for item in skill_registry.checklist_items(active)
            if item.get("required") and declared.get(item["id"]) == "KO"]


def select_auto_stages(config: Optional[dict]) -> Tuple[list, list]:
    """Étapes automatiques utilisables + notes (étapes cassées ignorées)."""
    notes: list = []
    usable: list = []
    stages = config.get("stages") if isinstance(config, dict) else None
    if not isinstance(stages, list) or not stages:
        return [], ["stages: liste non vide requise"]
    known_reports = set(ROLE_REPORT.values())
    for i, stage in enumerate(stages):
        where = f"stages[{i}]"
        if not isinstance(stage, dict) or not stage.get("id"):
            notes.append(f"{where} ignorée (id absent)")
            continue
        if stage.get("agent") not in ROLE_AGENT_FILE:
            notes.append(f"{where} ignorée (agent `{stage.get('agent')}` inconnu)")
            continue
        if not stage.get("auto", False):
            continue
        trigger = stage.get("trigger") or {}
        if trigger.get("report") not in known_reports:
            notes.append(f"{where} ignorée (trigger.report `{trigger.get('report')}` inconnu)")
            continue
        if not trigger.get("status"):
            notes.append(f"{where} ignorée (trigger.status absent)")
            continue
        usable.append(stage)
    _reroute_without_backend(usable)
    return usable, notes


def _reroute_without_backend(usable: list) -> None:
    """Chaîne naturelle sans Bamse : les étapes déclenchées sur `backend.txt`
    deviennent déclenchées sur `frontend.txt` quand la chaîne automatique
    comprend Ali (`build-front`, `auto: true`).

    Soit : Lawibrahim → plan.txt, Ali → frontend.txt, « les autres agents »
    suite — le watcher suit alors cette automation au lieu d'attendre un
    rapport de Bamse qui n'existe pas dans ce projet. Le statut du déclencheur
    devient celui que Ali écrit (`TERMINÉ` pour le rapport build-front ;
    `VALIDÉ` reste reconnu pour les anciens rapports).
    """
    front_report = ROLE_REPORT.get("build-front") or "frontend.txt"
    front_status = (ROLE_STATUS_OK.get("build-front") or ("TERMINÉ",))[0]
    # Seule l'étape de conception (déclenchée par plan.txt) compte : une étape
    # de rework frontend automatique ne doit pas rerouter toute la chaîne.
    if not any(isinstance(s, dict) and s.get("agent") == "build-front"
               and s.get("auto") and (s.get("trigger") or {}).get("report") == "plan.txt"
               for s in usable):
        return
    for stage in usable:
        trig = stage.get("trigger")
        if isinstance(trig, dict) and trig.get("report") == "backend.txt":
            trig["report"] = front_report
            trig["status"] = front_status


def lock_path(project_root: Path) -> Path:
    return project_root / ".opencode" / "state" / "watcher.lock"


def lock_holder_pid(project_root: Path) -> Optional[int]:
    """PID inscrit dans le verrou, ou None si illisible."""
    try:
        content = lock_path(project_root).read_text(encoding="utf-8", errors="replace").strip()
        return int(content.split()[0])
    except (OSError, ValueError, IndexError):
        return None


def _pid_alive(pid: int) -> bool:
    """Processus vivant ? Sans os.kill (bloquant sur Windows si mort)."""
    if IS_WINDOWS:
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.OpenProcess(0x00100000, False, pid)
            if not handle:
                return False
            kernel32.CloseHandle(handle)
            return True
        except Exception:
            return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def holder_alive(project_root: Path) -> bool:
    """Le détenteur du verrou respire-t-il encore ? (anti-purge abusive)."""
    pid = lock_holder_pid(project_root)
    if pid is None:
        return False
    return _pid_alive(pid)


def touch_lock(project_root: Path) -> None:
    """Heartbeat : prouve qu'on est vivant (verrou jamais périmé à tort)."""
    try:
        if lock_holder_pid(project_root) == os.getpid():
            os.utime(str(lock_path(project_root)), None)
    except OSError:
        pass


def acquire_lock(project_root: Path) -> bool:
    """Verrou d'instance unique.

    Un verrou périmé (10 min) n'est purgé que si son détenteur est mort :
    un run Hadji de plus de 10 min reste protégé (heartbeat + PID vivant).
    """
    path = lock_path(project_root)
    try:
        os.makedirs(str(path.parent), exist_ok=True)
    except OSError:
        return True
    for _ in range(2):
        try:
            fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, f"{os.getpid()} {datetime.now().isoformat()}".encode("utf-8"))
            finally:
                os.close(fd)
            return True
        except FileExistsError:
            try:
                age = time.time() - path.stat().st_mtime
            except OSError:
                return False
            if age >= LOCK_STALE_SECONDS and not holder_alive(project_root):
                try:
                    path.unlink()
                except OSError:
                    return False
                continue
            return False
        except OSError:
            return True
    return False


def release_lock(project_root: Path) -> None:
    """Ne libère que SON verrou (jamais celui d'une instance plus récente)."""
    if lock_holder_pid(project_root) == os.getpid():
        try:
            lock_path(project_root).unlink()
        except OSError:
            pass


def clean_stop_path(project_root: Path) -> Path:
    return project_root / ".opencode" / "state" / "clean_stop"


def write_clean_stop(project_root: Path) -> None:
    """Marqueur d'arrêt propre (Ctrl+C géré). Absent = arrêt brutal."""
    try:
        path = clean_stop_path(project_root)
        os.makedirs(str(path.parent), exist_ok=True)
        path.write_text(datetime.now().astimezone().replace(microsecond=0).isoformat(),
                        encoding="utf-8")
    except OSError:
        pass


def read_clean_stop(project_root: Path) -> Optional[str]:
    try:
        text = clean_stop_path(project_root).read_text(encoding="utf-8", errors="replace").strip()
        return text or None
    except OSError:
        return None


def clear_clean_stop(project_root: Path) -> None:
    try:
        clean_stop_path(project_root).unlink()
    except OSError:
        pass


def diagnose_restart(project_root: Path) -> None:
    """Diagnostic `--continue` : causes de l'arrêt précédent, purge, reprise.

    Preuves durables uniquement (journal append-only, état, marqueur) :
    un Ctrl+C au repos laisse un marqueur propre et aucun agent en cours ;
    un arrêt brutal laisse des agents en cours et/ou des appels sans
    terminaison au journal. Purge les marqueurs périmés, la boucle
    normale reprend le travail inachevé.
    """
    log("diagnostic --continue : analyse de l'arrêt précédent...")
    state = read_state_minimal(project_root)
    task_id = str(state.get("task_id") or "")
    running = state.get("running_agents")
    running = running if isinstance(running, list) else _flow_items(running or "[]")
    marker = read_clean_stop(project_root)
    clear_clean_stop(project_root)
    if marker:
        log(f"arrêt propre (Ctrl+C) le {marker}.")
    else:
        log("pas de marqueur d'arrêt propre (terminal fermé ou processus tué ?).")
    if running and task_id:
        log(f"interruption : {', '.join(running)} retrouvé(s) en cours sur {task_id}"
            f" - purge, reprise au prochain cycle.")
        journal(project_root, f"interruption détectée (--continue) : {', '.join(running)}"
                              f" en cours sur {task_id}, purge")
        with _SHARED_LOCK:
            write_state_minimal(project_root, {"running_agents": []})
    elif task_id:
        log(f"aucun agent en cours sur {task_id}.")
    else:
        log("aucune tâche suivie.")
    try:
        lines = (project_root / ".opencode" / "history" / "workflow-log.md").read_text(
            encoding="utf-8", errors="replace").splitlines()[-40:]
    except OSError:
        lines = []
    pending: dict = {}
    for line in lines:
        match = re.search(r"appel de (\w+)", line)
        if match:
            pending[match.group(1)] = line
            continue
        done = re.search(r"(\w+) (terminé|terminée|échoué|échouée)\b", line)
        if done and done.group(1) in pending:
            pending.pop(done.group(1), None)
            continue
        if "timeout" in line.lower() or "QUOTA" in line or "rotation" in line:
            for name in list(pending):
                if name in line:
                    pending.pop(name, None)
    for name in sorted(pending):
        log(f"interruption en cours de {name} (appel sans terminaison au journal).")
    if any("QUOTA" in line for line in lines):
        log("pause quota enregistrée (oubliée au redémarrage : la reprise retentera).")
    journal(project_root, "diagnostic --continue effectué.")


def journal(project_root: Path, message: str) -> None:
    """Archive un événement dans history/workflow-log.md."""
    try:
        history = project_root / ".opencode" / "history" / "workflow-log.md"
        os.makedirs(str(history.parent), exist_ok=True)
        with open(history, "a", encoding="utf-8") as fh:
            fh.write(f"- [{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {message}\n")
    except OSError as exc:
        log(f"ATTENTION : journal inaccessible ({exc})")


STATE_KEYS = ("task_id", "status", "started_at", "current_stages", "completed_stages",
              "pending_stages", "blocked_stages", "running_agents", "quota_hit", "quota_agent")


def _qscalar(value) -> str:
    text = "" if value is None else str(value)
    if text == "" or any(c in text for c in ":#{}[],&*?|-<>!=@`\"'"):
        return '"' + text.replace('"', '\\"') + '"'
    return text


def _flow_items(text: str) -> list:
    stripped = (text or "").strip()
    if stripped.startswith("[") and stripped.endswith("]"):
        inner = stripped[1:-1].strip()
        if not inner:
            return []
        return [_unquote(part) for part in inner.split(",")]
    return [stripped] if stripped else []


def _unquote(text: str) -> str:
    stripped = text.strip()
    if len(stripped) >= 2 and stripped[0] == stripped[-1] and stripped[0] in ("'", '"'):
        return stripped[1:-1]
    return stripped


def read_state_minimal(project_root: Path) -> dict:
    """Lit les clefs connues de workflow-state.yaml (sans dépendance).

    L'état ne décrit plus de session : les métriques d'appel vivent dans la
    base d'OpenCode et le bloc `session:` d'un ancien état est volontairement
    ignoré (lu comme une clef inconnue), jamais réécrit.
    """
    path = project_root / ".opencode" / "state" / "workflow-state.yaml"
    data: dict = {}
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return data
    for line in lines:
        match = re.match(r"^\s{2}(\w+)\s*:\s*(.*)$", line)
        if match and match.group(1) in STATE_KEYS:
            data[match.group(1)] = _unquote(match.group(2))
    data.setdefault("quota_hit", False)
    data.setdefault("quota_agent", "")
    return data


def write_state_minimal(project_root: Path, values: dict) -> bool:
    """Fusionne values dans workflow-state.yaml (clefs connues uniquement).

    Mise à jour minimale d'exécution (running_agents, tâche, statut) ; la
    réconciliation complète des étapes reste engine/state.py --reconcile.
    """
    path = project_root / ".opencode" / "state" / "workflow-state.yaml"
    try:
        os.makedirs(str(path.parent), exist_ok=True)
    except OSError:
        return False
    merged = read_state_minimal(project_root)
    for key, value in values.items():
        if key in STATE_KEYS:
            merged[key] = value
    if not merged.get("started_at"):
        merged["started_at"] = datetime.now().astimezone().replace(microsecond=0).isoformat()
    lines = ["workflow:"]
    for key in STATE_KEYS:
        value = merged.get(key)
        if key.endswith("_stages") or key == "running_agents":
            items = value if isinstance(value, list) else _flow_items(value or "[]")
            lines.append("  " + key + ": [" + ", ".join(_qscalar(x) for x in items) + "]")
        else:
            lines.append("  " + key + ": " + _qscalar(value))
    try:
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except OSError:
        return False
    return True


def note_state_running(project_root: Path, task_id: str, agent: Optional[str]) -> None:
    """Signale un agent en cours (ou la fin si agent None). Chemin historique."""
    running = [agent] if agent else []
    current = read_state_minimal(project_root)
    values: dict = {"task_id": task_id, "status": "IN_PROGRESS", "running_agents": running}
    if agent is None:
        if current.get("task_id") != task_id:
            return
        values = {"running_agents": running}
    write_state_minimal(project_root, values)


_SHARED_LOCK = threading.Lock()
_SESSION_STATE_LOCK = threading.Lock()


def state_agents_add(project_root: Path, task_id: str, agent: Optional[str]) -> None:
    """Ajoute un agent aux running_agents (parallélisme, thread-safe)."""
    if not agent:
        return
    with _SHARED_LOCK:
        current = read_state_minimal(project_root)
        items = current.get("running_agents")
        running = items if isinstance(items, list) else _flow_items(items or "[]")
        if agent not in running:
            running.append(agent)
        write_state_minimal(project_root, {"task_id": task_id, "status": "IN_PROGRESS",
                                           "running_agents": running})


def state_agents_remove(project_root: Path, task_id: str, agent: Optional[str]) -> None:
    """Retire un agent des running_agents (parallélisme, thread-safe)."""
    if not agent:
        return
    with _SHARED_LOCK:
        current = read_state_minimal(project_root)
        if current.get("task_id") != task_id:
            return
        items = current.get("running_agents")
        running = items if isinstance(items, list) else _flow_items(items or "[]")
        if agent in running:
            running.remove(agent)
        write_state_minimal(project_root, {"running_agents": running})


def _iso_now() -> str:
    return datetime.now().astimezone().replace(microsecond=0).isoformat()


# --- Appels watcher en cours, publiés pour /activity -------------------------
# Un run `opencode run` est un processus séparé : le serveur OpenCode ne connaît
# pas son statut. Le watcher publie donc ce qu'il a lancé (titre unique, PID),
# et Sayrhazi associe ensuite la session OpenCode par son titre.

_RUNNING_CALLS_LOCK = threading.Lock()


def running_calls_path(project_root: Path) -> Path:
    return project_root / ".opencode" / "state" / "running-calls.json"


def read_running_calls(project_root: Path) -> list:
    try:
        data = json.loads(running_calls_path(project_root).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    calls = data.get("calls") if isinstance(data, dict) else None
    return calls if isinstance(calls, list) else []


def write_running_calls(project_root: Path, calls: list) -> None:
    path = running_calls_path(project_root)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + f".{os.getpid()}.{threading.get_ident()}.tmp")
        # JSON lisible (une entrée par bloc) plutôt qu'une seule ligne.
        tmp.write_text(json.dumps({"calls": calls}, ensure_ascii=False, indent=2) + "\n",
                       encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


def publish_running_call(project_root: Path, task_id: str, agent_file: str,
                         title: str, run_id: str, session_id: str = "",
                         stage: str = "", report: str = "", model: str = "") -> str:
    """Enregistre un appel watcher en cours ; retourne son jeton de nettoyage."""
    token = f"{run_id}:{os.getpid()}:{threading.get_ident()}"
    now = int(time.time() * 1000)
    entry = {
        "id": token, "run_id": str(run_id), "task_id": str(task_id),
        "agent": str(agent_file), "title": str(title), "pid": os.getpid(),
        "started_at": now, "heartbeat_at": now,
        "session_id": str(session_id or ""),
        "stage": str(stage or ""), "report": str(report or ""),
        "model": str(model or ""),
    }
    with _RUNNING_CALLS_LOCK:
        calls = [c for c in read_running_calls(project_root)
                 if isinstance(c, dict) and c.get("id") != token]
        calls.append(entry)
        write_running_calls(project_root, calls)
    return token


def touch_running_call(project_root: Path, token: str) -> None:
    """Met à jour le heartbeat de l'appel (le processus travaille encore)."""
    if not token:
        return
    with _RUNNING_CALLS_LOCK:
        calls = read_running_calls(project_root)
        changed = False
        for call in calls:
            if isinstance(call, dict) and call.get("id") == token:
                call["heartbeat_at"] = int(time.time() * 1000)
                changed = True
        if changed:
            write_running_calls(project_root, calls)


def clear_running_call(project_root: Path, token: str) -> None:
    if not token:
        return
    with _RUNNING_CALLS_LOCK:
        calls = [c for c in read_running_calls(project_root)
                 if not (isinstance(c, dict) and c.get("id") == token)]
        write_running_calls(project_root, calls)


def watcher_state_path(project_root: Path) -> Path:
    return project_root / ".opencode" / "state" / "watcher-state.yaml"


def _new_watcher_state(task_id: str) -> dict:
    return {"task_id": task_id, "sessions": {}}


def read_watcher_state(project_root: Path, task_id: str) -> dict:
    """Lit .opencode/state/watcher-state.yaml ; réinitialise si la tâche change."""
    path = watcher_state_path(project_root)
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return _new_watcher_state(task_id)
    try:
        data, err = parse_workflow_minimal(path)
    except Exception:
        return _new_watcher_state(task_id)
    if err or not isinstance(data, dict):
        return _new_watcher_state(task_id)
    watcher = data.get("watcher")
    if not isinstance(watcher, dict) or str(watcher.get("task_id")) != task_id:
        return _new_watcher_state(task_id)
    sessions = watcher.get("sessions")
    if not isinstance(sessions, dict):
        sessions = {}
    return {"task_id": task_id, "sessions": sessions}


def write_watcher_state(project_root: Path, state: dict) -> bool:
    path = watcher_state_path(project_root)
    try:
        os.makedirs(str(path.parent), exist_ok=True)
    except OSError:
        return False
    sessions = state.get("sessions") if isinstance(state.get("sessions"), dict) else {}
    lines = ["watcher:"]
    lines.append("  task_id: " + _qscalar(state.get("task_id")))
    lines.append("  sessions:")
    for agent in sorted(sessions):
        entry = sessions.get(agent)
        entry = entry if isinstance(entry, dict) else {}
        lines.append("    " + _qscalar(agent) + ":")
        lines.append("      session_id: " + _qscalar(entry.get("session_id")))
        lines.append("      created_at: " + _qscalar(entry.get("created_at")))
        lines.append("      last_usage_pct: " + _qscalar(entry.get("last_usage_pct")))
        lines.append("      last_checked: " + _qscalar(entry.get("last_checked")))
        lines.append("      rotation_pending: "
                     + ("true" if entry.get("rotation_pending") is True else "false"))
        lines.append("      last_time_compacting: " + _qscalar(entry.get("last_time_compacting")))
    try:
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except OSError:
        return False
    return True


def session_max_usage(project_root: Path) -> int:
    """Seuil de rotation (%) depuis .opencode/sayrhazi.yaml (session.max_usage, défaut 85)."""
    config = project_root / ".opencode" / "sayrhazi.yaml"
    try:
        text = config.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return 85
    in_session = False
    for raw in text.splitlines():
        line = raw.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent == 0 and stripped == "session:":
            in_session = True
            continue
        if in_session:
            if indent == 0:
                break
            match = re.match(r"^\s*max_usage\s*:\s*(\d+)\s*$", line)
            if match:
                try:
                    value = int(match.group(1))
                    return max(1, min(100, value))
                except ValueError:
                    pass
    return 85


def session_usage_ratio(project_root: Path, db_path, session_id: str):
    """(pct, tokens, limit, model_key) du dernier message assistant d'une session.

    Les tokens viennent d'OpenCode (message_context_tokens : input + output +
    reasoning + cache.read + cache.write) ; la fenêtre est le registre statique
    de Sayrhazi (load_model_limits). Aucun pourcentage n'est estimé.
    """
    if (last_assistant_message is None or message_context_tokens is None
            or load_model_limits is None or message_model_key is None):
        return (None, None, None, "")
    payload = last_assistant_message(db_path, session_id)
    if payload is None:
        return (None, None, None, "")
    tokens = message_context_tokens(payload)
    model_key = message_model_key(payload) or ""
    limits = load_model_limits(project_root) or {}
    limit = limits.get(model_key)
    pct = (tokens / limit) if (isinstance(limit, int) and limit > 0) else None
    return (pct, tokens, limit, model_key)


def max_parallel_agents(config: Optional[dict]) -> int:
    """Garde-fou machine (défaut 3)."""
    try:
        value = (config or {}).get("workflow", {}).get("max_parallel_agents", 3)
    except AttributeError:
        return 3
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        return 3
    return value


def classify_failure(result) -> str:
    """Classe une réponse d'erreur d'opencode : quota | timeout | network | other."""
    text = (str(getattr(result, "stdout", "") or "") + " "
            + str(getattr(result, "stderr", "") or "")).lower()
    lower = text
    for marker in ("rate limit", "quota", "429", "resource_exhausted", "insufficient_quota"):
        if marker in lower:
            return "quota"
    for marker in ("timed out", "timeout", "econn", "enotfound", "unreachable", "network"):
        if marker in lower:
            return "network"
    return "other"


def _run_branch(project_root: Path, stage: dict, task_id: str, trigger_func=None) -> Tuple[bool, str]:
    """Exécute une transition (journal + état + déclenchement). (ok, kind)."""
    sid = stage.get("id", "?")
    journal(project_root, f"{sid} déclenchée pour {task_id}")
    state_agents_add(project_root, task_id, stage.get("agent"))
    try:
        if trigger_func is None:
            trigger_func = trigger_stage
        ok, kind = trigger_func(project_root, stage, task_id)
    finally:
        state_agents_remove(project_root, task_id, stage.get("agent"))
    journal(project_root, f"{sid} {'terminée' if ok else 'échouée'} pour {task_id}")
    return ok, kind


def run_branches(project_root: Path, items: list, workers: int, trigger_func=None) -> tuple:
    """Exécute les transitions éligibles : séquentiel si 1, parallèle sinon.

    items : [(cle, stage, task_id, raison), ...]. Retourne (ok_quelconque,
    [clés réussies], [clés échouées]). Un échec n'empêche jamais les autres.
    """
    done: list = []
    failed: list = []
    if not items:
        return False, done, failed

    if trigger_func is None:
        trigger_func = trigger_stage

    sids = sorted({(stage.get("id", "?") or "?") for _k, stage, _t, _w in items})
    wave = f"vague : {', '.join(sids)} ({items[0][2]})"
    print()
    log("########## " + wave + " ##########")
    journal(project_root, wave)

    if len(items) <= 1:
        for key, stage, task_id, why in items:
            log(f"État : {why}")
            ok, kind = _run_branch(project_root, stage, task_id, trigger_func)
            if ok:
                done.append(key)
            else:
                failed.append((key, stage.get("id", "?"), kind))
                if kind == "quota":
                    log(f"⚠ QUOTA atteint par {stage.get('agent')} - attente de réinitialisation.")
                    journal(project_root, f"QUOTA : pause ({stage.get('agent')})")
                    return False, done, failed
                log("Échec déclenchement, on réessaiera au prochain passage.")
        return bool(done), done, failed

    # Plusieurs étapes : exécution parallèle bornée par max_parallel_agents
    quota_hit = False
    quota_agent = None
    quota_stage = None
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers),
                                               thread_name_prefix="sayrhazi") as pool:
        futures = {pool.submit(_run_branch, project_root, stage, task_id, trigger_func): (key, stage.get("id", "?"))
                   for key, stage, task_id, _why in items}
        quota_hit = False
        quota_agent = None
        quota_stage = None
        for future in concurrent.futures.as_completed(futures):
            key, sid = futures[future]
            try:
                ok, kind = future.result()
            except Exception as exc:
                log(f"État : {sid} erreur inattendue ({exc})")
                journal(project_root, f"{sid} erreur inattendue ({exc})")
                ok, kind = False, "other"
            if ok:
                done.append(key)
            else:
                failed.append((key, sid, kind))
                if kind == "quota":
                    quota_hit = True
                    quota_agent = next((s.get("agent") for k, s, _t, _w in items if k == key), None)
                    quota_stage = next((s.get("id", "?") for k, s, _t, _w in items if k == key), sid)
                    log(f"⚠ QUOTA atteint par {quota_agent} - mise en pause de la vague.")
    if quota_hit:
        log(f"⚠ QUOTA global détecté ({quota_agent}) - vague en pause. Attente de réinitialisation du quota.")
        journal(project_root, f"QUOTA global : pause vague ({quota_agent})")
        return False, done, failed
    names = {key: stage.get("id", "?") for key, stage, _t, _w in items}
    kinds = {key: kind for key, _sid, kind in failed}
    parts = ([f"{names[k]} OK" for k in sorted(done, key=names.get)]
             + [f"{names[k]} ÉCHEC" + (f" ({kinds[k]})" if kinds.get(k) not in (None, 'other') else "")
                for k in sorted([f for f, _s, _k in failed], key=names.get)])
    log(f"Convergence : {', '.join(parts)} ({len(done)}/{len(items)})")
    journal(project_root, f"convergence ({len(done)}/{len(items)}) : {', '.join(parts)}")
    return bool(done), done, failed


def check_opencode_available() -> bool:
    try:
        cmd = "opencode --version" if IS_WINDOWS else ["opencode", "--version"]
        result = subprocess.run(cmd, capture_output=True, text=True, shell=IS_WINDOWS, encoding="utf-8", errors="replace")
        if result.returncode == 0:
            log(f"opencode détecté : {result.stdout.strip()}")
            return True
        log("ATTENTION : 'opencode --version' a échoué.")
        return False
    except FileNotFoundError:
        log("ATTENTION : commande 'opencode' introuvable dans le PATH.")
        return False


def build_command(agent_file: str, prompt: str, title: str, model: str,
                  session_id: Optional[str] = None) -> list:
    """Commande `opencode run` : agent, titre unique ou session réutilisée, modèle.

    Quand `session_id` est donné, l'appel réutilise cette session OpenCode
    (`--session`) et conserve son contexte ; sinon une session neuve est
    ouverte et titrée de façon déterministe
    (`Sayrhazi <task_id> <agent> <run_id>`). Le modèle du frontmatter
    reste la source de vérité : changer de modèle impose d'éditer la fiche
    de l'agent, jamais un paramètre d'exécution.
    """
    cmd = ["opencode", "run", "--agent", agent_file]
    if session_id:
        cmd += ["--session", session_id]
    else:
        cmd += ["--title", title]
    if model:
        cmd += ["--model", model]
    return cmd + [prompt]


def output_verified(project_root: Path, output_report: str, task_id: str) -> bool:
    """Le rapport de sortie couvre-t-il le task_id ? (fichier + mention)."""
    if not output_report:
        return True
    output = project_root / ".opencode" / "resume" / output_report
    if not output.is_file():
        return False
    try:
        text = output.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    return task_id in text


def decide_session(project_root, task_id, agent_file, db_path):
    """Decide si une session existante peut etre reutilisee (pre-appel).

    Retourne (session_id_to_use, rotation, stored_compacting).
    rotation=True => nouvelle session. Traite pct=None comme rotation
    conservatrice (metriques non exploitables).
    """
    watcher = read_watcher_state(project_root, task_id)
    sessions = watcher.get("sessions") if isinstance(watcher.get("sessions"), dict) else {}
    stored = sessions.get(agent_file)
    stored = stored if isinstance(stored, dict) else {}
    stored_sid = str(stored.get("session_id") or "")
    stored_compacting = stored.get("last_time_compacting") or None
    rotate = False
    if db_path is None or last_assistant_message is None:
        rotate = True
    elif stored.get("rotation_pending") is True:
        rotate = True
    elif stored_sid:
        pct, _tokens, _limit, _model_key = session_usage_ratio(project_root, db_path, stored_sid)
        max_usage = session_max_usage(project_root)
        if pct is None:
            rotate = True
        elif pct >= max_usage / 100.0:
            rotate = True
        else:
            current_compacting = (session_time_compacting(db_path, stored_sid)
                                  if session_time_compacting else None)
            if (stored_compacting is not None and current_compacting is not None
                    and current_compacting != stored_compacting):
                rotate = True
    session_id_to_use = None if rotate else (stored_sid or None)
    return session_id_to_use, rotate, stored_compacting


def trigger_stage(project_root: Path, stage: dict, task_id: str) -> Tuple[bool, str]:
    """Déclenche l'agent d'une étape et vérifie son rapport de sortie. (ok, kind)."""
    agent = (stage.get("agent") or "").strip().lower()
    agent_file = ROLE_AGENT_FILE.get(agent, agent or AGENT_TO_TRIGGER)
    output_report = ROLE_REPORT.get(agent, "")
    trigger = stage.get("trigger") or {}
    prompt = AGENT_PROMPTS.get(agent, "Sayrhazi task {task} : avance l'étape " + str(stage.get("id", "?")))
    prompt = prompt.format(task=task_id) + " " + isolation_clause(agent)

    # Décision de session OpenCode (rotation des sessions) : prise avant
    # l'appel, jamais pendant l'exécution de l'agent.
    db_path = opencode_db_path() if opencode_db_path else None
    session_id_to_use: Optional[str] = None
    rotation_applied = False
    stored_compacting = None
    prefix = f"Sayrhazi {task_id} {agent_file} "
    try:
        session_id_to_use, rotation_applied, stored_compacting = decide_session(
            project_root, task_id, agent_file, db_path)
        if rotation_applied and (db_path is None or last_assistant_message is None):
            log(f"{agent_file} : usage OpenCode indisponible - rotation conservatrice ({task_id})")
    except Exception as exc:  # garde-fou : la décision de session ne bloque jamais l'appel
        log(f"ATTENTION : décision de session ignorée ({exc})")
        session_id_to_use = None
        rotation_applied = False
        stored_compacting = None

    full_model, model_short = agent_model(project_root, agent_file)
    start = time.time()
    timeout_s = call_timeout(project_root)
    run_id = build_run_id(start)
    title = session_title(task_id, agent_file, run_id)
    call = f"{trigger.get('report')} {trigger.get('status')} ({task_id}) -> appel de {agent_file}"
    if model_short:
        call += f" [{model_short}]"
    journal(project_root, call + (f" (modèle {full_model})" if model_short else "")
            + f" [session {title}]")
    log(call + "...")
    stop_tick = threading.Event()

    call_token = publish_running_call(project_root, task_id, agent_file, title, run_id,
                                      session_id=session_id_to_use or "",
                                      stage=str(stage.get("id") or ""),
                                      report=output_report, model=full_model)

    def tick() -> None:
        while not stop_tick.wait(TICK_SECONDS):
            touch_lock(project_root)
            touch_running_call(project_root, call_token)
            log(f"{agent_file} en cours... {format_duration(time.time() - start)} ecoulees ({task_id})")

    ticker = threading.Thread(target=tick, daemon=True)
    ticker.start()

    def _invoke():
        return run_command(build_command(agent_file, prompt, title, full_model,
                                         session_id=session_id_to_use), project_root,
                           timeout=timeout_s)

    try:
        try:
            result = _invoke()
        except FileNotFoundError:
            log("ERREUR : commande 'opencode' introuvable.")
            stop_tick.set()
            ticker.join()
            return False, "opencode_missing"
        except subprocess.TimeoutExpired:
            log(f"ERREUR : timeout {timeout_s}s sur appel {agent_file} ({task_id}, {format_duration(time.time() - start)} ecoulees).")
            stop_tick.set()
            ticker.join()
            if output_verified(project_root, output_report, task_id):
                log(f"{output_report} produit malgré le timeout (processus bloqué après écriture).")
                journal(project_root, f"{output_report} produit malgré le timeout pour {task_id}.")
                return True, "ok"
            return False, "timeout"
        except Exception as exc:
            log(f"ERREUR inattendue : {exc}")
            stop_tick.set()
            ticker.join()
            return False, "other"
    finally:
        clear_running_call(project_root, call_token)
    stop_tick.set()
    ticker.join()

    # Mise à jour de l'état de session après l'appel (dernière session connue,
    # usage mesuré, rotation en attente). Ne fait jamais échouer l'appel.
    try:
        final_sid = session_id_to_use
        if final_sid is None and db_path is not None and find_sessions is not None:
            found = find_sessions(db_path, str(project_root), agent_file, prefix)
            matches = [str(s.get("id")) for s in (found or [])
                       if str(s.get("title") or "") == title]
            if matches:
                final_sid = matches[0]
            else:
                auto = latest_auto_session(found or [])
                final_sid = str(auto.get("id")) if auto else None
        watcher = read_watcher_state(project_root, task_id)
        sessions = watcher.get("sessions") if isinstance(watcher.get("sessions"), dict) else {}
        entry = sessions.get(agent_file)
        entry = entry if isinstance(entry, dict) else {}
        reuse = bool(final_sid) and entry.get("session_id") == final_sid
        pct = tokens = None
        if db_path is not None and final_sid is not None:
            pct, tokens, _limit, _model_key = session_usage_ratio(project_root, db_path, final_sid)
        compacting_now = (session_time_compacting(db_path, final_sid)
                          if (db_path is not None and final_sid is not None
                              and session_time_compacting is not None)
                          else None)
        rotation_pending = False
        max_usage = session_max_usage(project_root)
        # Metriques non exploitables : rotation conservatrice, meme apres une
        # rotation (la nouvelle session reste a mesurer).
        if pct is None:
            rotation_pending = True
        elif pct >= max_usage / 100.0:
            rotation_pending = True
        if (compacting_now is not None and stored_compacting is not None
                and compacting_now != stored_compacting):
            rotation_pending = True
        sessions[agent_file] = {
            "session_id": final_sid,
            "created_at": entry.get("created_at") if reuse else _iso_now(),
            "last_usage_pct": (f"{pct * 100:.0f} %" if pct is not None else "-"),
            "last_checked": _iso_now(),
            "rotation_pending": rotation_pending,
            "last_time_compacting": compacting_now,
        }
        watcher["sessions"] = sessions
        with _SESSION_STATE_LOCK:
            write_watcher_state(project_root, watcher)
    except Exception as exc:  # garde-fou : l'état de session ne bloque jamais l'appel
        log(f"ATTENTION : mise à jour watcher-state ignorée ({exc})")
    if result.stdout:
        print()
        log(f"============ AGENT · {agent_file} ============")
        sys.stdout.write(result.stdout + ("" if result.stdout.endswith("\n") else "\n"))
        sys.stdout.flush()
        log(f"============ FIN · {agent_file} ============")
        print()
    if result.returncode != 0:
        log(f"opencode erreur {result.returncode} :")
        if result.stderr:
            print(result.stderr)
        return False, classify_failure(result)
    log(f"{agent_file} terminé pour {task_id} en {format_duration(time.time() - start)}.")
    if not output_report:
        return True, "ok"
    output = project_root / ".opencode" / "resume" / output_report
    if not output.is_file():
        log(f"ATTENTION : {output_report} absent après déclenchement. Vérifie la session {agent_file}.")
        return False, "other"
    try:
        text = output.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        log(f"ATTENTION : {output_report} illisible ({exc}).")
        return False, "other"
    if task_id not in text:
        log(f"ATTENTION : {output_report} ne mentionne pas {task_id}.")
        return False, "other"
    log(f"{output_report} vérifié pour {task_id}.")
    return True, "ok"


def trigger_agent(project_root: Path, task_id: str) -> bool:
    """Chemin historique backend.txt TERMINÉ -> Hadji (repli sans config)."""
    ok, _kind = trigger_stage(project_root, {"id": "review", "agent": "reviewer",
                                             "trigger": {"report": "backend.txt", "status": "TERMINÉ"}},
                              task_id)
    return ok


def should_trigger(report_file: Path, last_trigger: str) -> Tuple[bool, str, Optional[str]]:
    """Retourne (déclencher?, clé_unique, raison)."""
    current_hash = file_hash(report_file)
    if current_hash is None:
        return False, last_trigger, "backend.txt absent"
    # Stabilité : relire après debounce
    time.sleep(DEBOUNCE_SECONDS)
    stable_hash = file_hash(report_file)
    if stable_hash != current_hash:
        return False, last_trigger, "fichier instable (écriture en cours)"
    task_id, status = parse_backend_report(report_file)
    if not task_id:
        return False, last_trigger, "task_id absent - rapport incomplet, refusé"
    if status != "TERMINÉ":
        return False, last_trigger, f"status={status or 'absent'} - attendu TERMINÉ, refusé"
    # Point 7 du contrat : un review.txt plus récent que backend.txt et mentionnant
    # le même task_id prouve que Hadji a déjà traité cette version (même après
    # redémarrage du watcher, où l'anti-double en mémoire est perdu). Un nouveau
    # build de Bamse (mtime plus récent) relance légitimement la transition.
    review_file = report_file.parent / "review.txt"
    if review_file.is_file():
        try:
            review_text = review_file.read_text(encoding="utf-8", errors="replace")
        except OSError:
            review_text = ""
        if task_id in review_text:
            try:
                if review_file.stat().st_mtime >= report_file.stat().st_mtime:
                    return False, last_trigger, f"review.txt existe déjà pour {task_id} - déjà traité"
            except OSError:
                pass
    key = f"{task_id}:{stable_hash}"
    if key == last_trigger:
        return False, last_trigger, f"{task_id} déjà déclenché"
    return True, key, f"{task_id} prêt"


def main() -> int:
    parser = argparse.ArgumentParser(description="Moteur de transitions Sayrhazi (workflow.yaml, repli backend.txt -> Hadji)")
    parser.add_argument("--once", action="store_true", help="une seule vérification")
    parser.add_argument("--check", action="store_true", help="valide config sans surveiller")
    parser.add_argument("--timeout", type=int, default=0, help="durée max en secondes (0=infini)")
    parser.add_argument("--continue", dest="cont", action="store_true",
                        help="diagnostic de l'arrêt précédent puis reprise")
    args = parser.parse_args()

    root = find_project_root(Path.cwd())
    if root is None:
        log("ERREUR : racine projet introuvable (.opencode/sayrhazi.yaml absent). Lance depuis le projet.")
        return 2
    log(f"Racine du projet : {root}")
    report_file = root / ".opencode" / "resume" / "backend.txt"

    if not (root / ".opencode" / "sayrhazi.yaml").is_file():
        log("ERREUR : .opencode/sayrhazi.yaml absent.")
        return 2
    if args.check:
        ok = check_opencode_available()
        task_id, status = parse_backend_report(report_file) if report_file.is_file() else (None, None)
        log(f"check: backend.txt task_id={task_id} status={status}")
        config, werr = parse_workflow_minimal(root / ".opencode" / "workflow.yaml")
        if werr or config is None:
            log(f"check: workflow.yaml inutilisable ({werr or 'absent'}) : repli backend.txt -> Hadji")
        else:
            usable, notes = select_auto_stages(config)
            for note in notes:
                log(f"check: étape ignorée : {note}")
            log(f"check: workflow.yaml {len(usable)} étape(s) automatique(s) : "
                + ", ".join(s.get("id", "?") for s in usable))
        log("check OK" if ok else "check OK (opencode absent, surveillance possible)")
        return 0

    check_opencode_available()
    if not os.access(root, os.W_OK):
        log("ERREUR : racine projet non inscriptible.")
        return 2

    if not acquire_lock(root):
        holder = lock_holder_pid(root)
        if holder is not None:
            log(f"Une instance tourne déjà (PID {holder}, verrou .opencode/state/watcher.lock). Arrêt.")
        else:
            log("Une instance tourne déjà (verrou .opencode/state/watcher.lock). Arrêt.")
        return 1
    try:
        config, werr = parse_workflow_minimal(root / ".opencode" / "workflow.yaml")
        usable, notes = select_auto_stages(config) if config else ([], [werr or "absent"])
        if not usable:
            if notes:
                log(f"ATTENTION : workflow.yaml inutilisable ({notes[0]}) : repli backend.txt -> Hadji.")
            return run_legacy(root, args, report_file)
        for note in notes:
            log(f"ATTENTION : {note}")
        log(f"Workflow : {len(usable)} étape(s) automatique(s) : "
            + ", ".join(s.get("id", "?") for s in usable))
        return run_generic(root, args, config, usable)
    finally:
        release_lock(root)


def fullstack_complete(path: Path) -> Optional[dict]:
    """Declencheur backend equivalent si les deux sections fullstack sont TERMINE.

    Retourne {task_id, status, mtime} ou None. Les deux sections doivent etre
    `stage_status: TERMINÉ` : Ali et Bamse ont fini leur partie.
    """
    try:
        text = path.read_text(encoding="utf-8", errors="replace").lstrip(chr(0xFEFF))
        mtime = path.stat().st_mtime
    except OSError:
        return None
    task = TASK_RE.search(text)
    if not task:
        return None
    statuses: dict = {}
    current = None
    head_agent = ""
    head_stage = ""
    for raw in text.splitlines():
        header = SECTION_HEADER_RE.match(raw.strip())
        if header:
            current = header.group(1)
            continue
        if current is None:
            # Ancienne forme : bloc machine Ali avant l'en-tete de section.
            if not head_agent:
                ma = re.match(r"^\s*agent\s*:\s*(\S+)\s*$", raw, re.IGNORECASE)
                if ma:
                    head_agent = ma.group(1).strip().strip('"').strip("'").lower()
            if not head_stage:
                ms = re.match(r"^\s*(?:stage_status|status)\s*:\s*(\S.*)$", raw, re.IGNORECASE)
                if ms:
                    head_stage = ms.group(1).strip().strip('"').strip("'").upper()
            continue
        if current not in statuses:
            mm = re.match(r"^\s*stage_status\s*:\s*(\S.*)$", raw, re.IGNORECASE)
            if mm:
                statuses[current] = mm.group(1).strip().strip('"').strip("'").upper()
    if "frontend" not in statuses and head_stage == "TERMINÉ" \
            and head_agent in ("build-front", "frontend", "designer"):
        statuses["frontend"] = "TERMINÉ"
    if statuses.get("frontend") == "TERMINÉ" and statuses.get("backend") == "TERMINÉ":
        return {"task_id": task.group(1).strip(), "status": "TERMINÉ", "mtime": mtime}
    return None


def fullstack_frontend_done(path: Path) -> Optional[dict]:
    """Declencheur frontend equivalent si la section frontend fullstack est TERMINE."""
    try:
        text = path.read_text(encoding="utf-8", errors="replace").lstrip(chr(0xFEFF))
        mtime = path.stat().st_mtime
    except OSError:
        return None
    task = TASK_RE.search(text)
    if not task:
        return None
    current = None
    done = False
    section_lines: list[str] = []
    for raw in text.splitlines():
        header = SECTION_HEADER_RE.match(raw.strip())
        if header:
            current = header.group(1)
            continue
        if current == "frontend":
            section_lines.append(raw)
            mm = re.match(r"^\s*stage_status\s*:\s*(\S.*)$", raw, re.IGNORECASE)
            if mm and mm.group(1).strip().strip('"').strip("'").upper() == "TERMINÉ":
                done = True
    if not done:
        return None
    return {"task_id": task.group(1).strip(), "status": "TERMINÉ", "mtime": mtime,
            "checklist": report_checklist("\n".join(section_lines))}


def watched_reports(usable: list) -> list:
    """Rapports déclencheurs des étapes automatiques, triés et uniques.

    `fullstack.txt` est surveillé dès qu'une étape déclenche sur `backend.txt` :
    ses deux sections TERMINÉ satisfont ce déclencheur (fullstack complet).
    """
    names = []
    for stage in usable:
        report = (stage.get("trigger") or {}).get("report")
        if report and report not in names:
            names.append(report)
    if "backend.txt" in names and "fullstack.txt" not in names:
        names.append("fullstack.txt")
    if "frontend.txt" in names and "qa.txt" not in names:
        names.append("qa.txt")  # verrou QA frontend avant backend
    if "plan.txt" not in names:
        names.append("plan.txt")  # tache active, triage et filtre des rapports perimes
    return sorted(names)


def build_snapshot(resume: Path, watched: list, root: Optional[Path] = None) -> Tuple[dict, dict]:
    """(triggers, outputs) depuis les rapports surveilles.

    Inclut les syntheses fullstack (complet -> backend.txt TERMINÉ, section
    frontend TERMINÉ -> frontend.txt TERMINÉ) et, si `root` est fourni, le
    blocage checklist (point obligatoire KO -> TERMINÉ compte BLOQUÉ).
    Partage par la boucle standalone et le watcher du dashboard.
    """
    triggers: dict = {}
    outputs: dict = {}
    for name in watched:
        path = resume / name
        parsed = parse_report_full(path)
        if parsed["task_id"] is None:
            continue
        status = parsed["status"]
        if (root is not None and name == "frontend.txt"
                and checklist_blocks(root, parsed["checklist"], status or "")):
            status = "BLOQUÉ"
        triggers[name] = {"task_id": parsed["task_id"], "status": status,
                          "mtime": parsed["mtime"] or 0.0, "next": parsed["next"],
                          "nexts": parsed["nexts"], "replay": parsed["replay"],
                          "reprise": parsed["reprise"], "controls": parsed["controls"],
                          "completed_at": parsed["completed_at"],
                          "hash": file_hash(path)}
    complete = fullstack_complete(resume / "fullstack.txt")
    if complete is not None:
        current = triggers.get("backend.txt")
        if current is None or current.get("mtime", 0.0) <= complete["mtime"]:
            triggers["backend.txt"] = {
                "task_id": complete["task_id"], "status": complete["status"],
                "mtime": complete["mtime"], "next": "", "nexts": [], "replay": [],
                "hash": file_hash(resume / "fullstack.txt")}
    front_done = fullstack_frontend_done(resume / "fullstack.txt")
    if front_done is not None:
        status = front_done["status"]
        if root is not None and checklist_blocks(root, front_done.get("checklist") or {}, status):
            status = "BLOQUÉ"
        current = triggers.get("frontend.txt")
        if current is None or current.get("mtime", 0.0) <= front_done["mtime"]:
            triggers["frontend.txt"] = {
                "task_id": front_done["task_id"], "status": status,
                "mtime": front_done["mtime"], "next": "", "nexts": [], "replay": [],
                "hash": file_hash(resume / "fullstack.txt")}
    for name in ROLE_REPORT.values():
        path = resume / name
        if not path.is_file():
            continue
        task_id, _status, mtime = parse_report_file(path)
        if task_id is not None:
            outputs[name] = {"task_id": task_id, "mtime": mtime or 0.0}
    return triggers, outputs


def run_generic(root: Path, args, config: Optional[dict], usable: list) -> int:
    """Boucle moteur : toute transition déclarée et éligible est déclenchée."""
    if getattr(args, "cont", False):
        diagnose_restart(root)
    watched = watched_reports(usable)
    log("Surveillance de : " + ", ".join(str(root / ".opencode" / "resume" / name) for name in watched))
    resume = root / ".opencode" / "resume"
    last_keys: set = set()
    last_hashes: dict = {}
    counters: dict = load_counters(root)
    escalated: set = set()
    escalated_consumption: set = set()
    stale_logged: set = set()
    attempts: dict = {}
    retry_due: dict = {}
    quota_blocked: set = set()
    exhausted: set = set()
    start = time.time()

    MAX_ATTEMPTS = 3
    BACKOFF = (30, 90, 270)
    last_desc = [""]

    def snapshot() -> Tuple[dict, dict]:
        return build_snapshot(resume, watched, root)

    def describe(triggers: dict) -> str:
        return "; ".join(f"{name} {info.get('task_id')}/{info.get('status')}"
                         for name, info in sorted(triggers.items())) or "aucun rapport"

    def evaluate() -> bool:
        triggers, outputs = snapshot()
        for note in prune_stale_triggers(triggers, root):
            log(f"État : {note}")
        conditions = read_conditions(root)
        reprise = track_reprise(root, triggers, outputs)
        found = eligible_transitions({"stages": usable}, triggers, conditions, outputs,
                                     invalidate=replay_invalidation(triggers, outputs, reprise),
                                     reprise=reprise)
        found, consumption_keys = consumption_cycle(root, triggers, found, escalated_consumption)
        desc = describe(triggers)
        if desc != last_desc[0]:
            log(f"État : {desc}")
            last_desc[0] = desc
        todo = []
        seen_targets: set = set()
        sources_snapshot: dict | None = None
        for stage, task_id, why in found:
            trigger_report = (stage.get("trigger") or {}).get("report")
            key = f"{stage.get('id')}:{task_id}:{triggers.get(trigger_report, {}).get('hash')}"
            if stage.get("id") in REWORK_STAGES:
                # La decision du plan fait partie de l'identite du declenchement :
                # apres triage, la meme etape devient eligible vers le correcteur.
                key += f":{triggers.get('plan.txt', {}).get('hash')}"
            if key in last_keys:
                log(f"État : {task_id} déjà déclenché pour {stage.get('id')}")
                continue
            if key in quota_blocked:
                log(f"État : {stage.get('agent')} bloqué quota (voir ci-dessus), pas de relance auto")
                continue
            if key in exhausted:
                continue
            # Un seul lancement par (agent cible, tache) et par cycle : deux
            # etapes de rework ne doivent pas lancer deux fois le meme agent.
            marker = f"{stage.get('agent')}:{task_id}"
            if marker in seen_targets:
                continue
            seen_targets.add(marker)
            # Garde de boucle : au plus MAX_REWORK vacations par etape/tache
            # sans changement de sources, puis escalade humaine (persistante).
            if stage.get("id") in REWORK_STAGES:
                if sources_snapshot is None:
                    sources_snapshot = _content_hashes(root)
                ckey = f"{stage.get('id')}:{task_id}"
                entry = counters.get(ckey)
                blocked = False
                if entry is None:
                    counters[ckey] = {"count": 1, "sources": sources_snapshot}
                elif entry.get("sources") != sources_snapshot:
                    entry["count"] = 1
                    entry["sources"] = sources_snapshot
                else:
                    entry["count"] = int(entry.get("count") or 0) + 1
                    if entry["count"] > MAX_REWORK:
                        blocked = True
                save_counters(root, counters)
                if blocked:
                    if ckey not in escalated:
                        escalated.add(ckey)
                        msg = (f"rework {stage.get('id')} ({task_id}) : {MAX_REWORK} vacations "
                               f"sans changement de sources - escalade humaine, pas de relance auto")
                        log(f"État : {msg}")
                        journal(root, msg)
                    continue
            todo.append((key, stage, task_id, why))
        if not todo:
            return False
        workers = min(max_parallel_agents(config), len(todo))
        ok_any, done_keys, failed_keys = run_branches(root, todo, workers)
        record_consumption(root, consumption_keys, todo, set(done_keys), triggers)
        if reprise.get("id"):
            # Audit de la reprise : un lancement interrompu (arret du watcher)
            # reste trace, sans changer la decision.
            outcomes: dict = {key: "ok" for key in done_keys}
            for key, _sid, kind in failed_keys:
                outcomes[key] = kind or "failed"
            for key, stage, _task, _why in todo:
                record_reprise_attempt(root, reprise["id"],
                                       str(stage.get("agent") or ""),
                                       outcomes.get(key) or "interrupted")
        for key in done_keys:
            last_keys.add(key)
            attempts.pop(key, None)
            retry_due.pop(key, None)
            exhausted.discard(key)
        for key, sid, kind in failed_keys:
            attempts[key] = attempts.get(key, 0) + 1
            if kind in ("timeout", "network") and attempts[key] < MAX_ATTEMPTS:
                delay = BACKOFF[min(attempts[key] - 1, len(BACKOFF) - 1)]
                retry_due[key] = time.time() + delay
                log(f"{sid} : erreur réseau/timeout. Nouvelle tentative dans {delay}s ({attempts[key]}/{MAX_ATTEMPTS})...")
            elif kind in ("timeout", "network"):
                exhausted.add(key)
                log(f"{sid} : 3 tentatives épuisées, échec normal pour cette version.")
            elif kind == "quota":
                quota_blocked.add(key)
                log(f"{sid} : échec - quota/rate limit du provider atteint.")
                log("Aucun retry automatique pour éviter une boucle sur le quota.")
                log("Réessayez plus tard ou relancez le watcher.")
            else:
                log(f"{sid} : échec normal ({kind}), journalisé.")
        if ok_any:
            log("En attente d'une autre tâche... (Ctrl+C pour arrêter)")
        return ok_any

    def one_cycle() -> bool:
        changed = False
        for name in watched:
            current = file_hash(resume / name)
            if current != last_hashes.get(name):
                last_hashes[name] = current
                if current is None:
                    changed = True
                    continue
                time.sleep(DEBOUNCE_SECONDS)
                stable = file_hash(resume / name)
                if stable != current:
                    log(f"État : {name} instable (écriture en cours)")
                    last_hashes[name] = stable
                    continue
                last_hashes[name] = stable
                changed = True
        if not changed:
            now = time.time()
            due_keys = [key for key, ts in retry_due.items() if ts <= now]
            if not due_keys:
                return False
            for key in due_keys:
                retry_due.pop(key, None)
        return evaluate()

    if args.once:
        return 0 if one_cycle() else 1

    log("En attente... (Ctrl+C pour arrêter)")
    last_touch = start
    while True:
        if args.timeout and (time.time() - start) > args.timeout:
            log("Timeout atteint, arrêt.")
            return 1
        one_cycle()
        if time.time() - last_touch >= 60:
            touch_lock(root)
            last_touch = time.time()
        time.sleep(POLL_INTERVAL_SECONDS)


def run_legacy(root: Path, args, report_file: Path) -> int:
    """Chemin historique backend.txt TERMINÉ -> Hadji (sans config)."""
    if getattr(args, "cont", False):
        diagnose_restart(root)
    log(f"Surveillance de : {report_file}")
    last_trigger = ""
    last_touch = time.time()
    start = time.time()

    def one_pass() -> bool:
        nonlocal last_trigger
        trigger, key, reason = should_trigger(report_file, last_trigger)
        log(f"État : {reason}")
        if trigger and trigger_agent(root, parse_backend_report(report_file)[0] or "UNKNOWN"):
            last_trigger = key
            return True
        if trigger:
            log("Échec déclenchement, on réessaiera au prochain passage.")
        return False

    if args.once:
        return 0 if one_pass() else 1

    log("En attente... (Ctrl+C pour arrêter)")
    last_hash_seen: Optional[str] = None
    while True:
        if args.timeout and (time.time() - start) > args.timeout:
            log("Timeout atteint, arrêt.")
            return 1
        current = file_hash(report_file)
        if current != last_hash_seen:
            last_hash_seen = current
            if one_pass():
                log("En attente d'une autre tâche... (Ctrl+C pour arrêter)")
        if time.time() - last_touch >= 60:
            touch_lock(root)
            last_touch = time.time()
        time.sleep(POLL_INTERVAL_SECONDS)


if __name__ == "__main__":
    sys.exit(main())
