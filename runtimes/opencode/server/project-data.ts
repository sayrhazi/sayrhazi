// Données du dashboard (« /api/data », historique chat) construites depuis
// les rapports du projet et la base OpenCode v2. Port TypeScript des
// fonctions de lecture de (même forme de réponse).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseReport } from "../../../engine/reports/report.js";
import {
  findSessions,
  formatCost,
  formatTokens,
  lastAssistantMessage,
  lastMessageOfSession,
  messageContextTokens,
  messageModelKey,
  opencodeDbPath,
} from "../shared/opencode-db.js";
import { formatTimeMs } from "./messages-transform.js";
import { resumeDir, stateDir } from "../../../engine/paths.js";
import { loadModelLimits } from "../../../engine/config/models.js";

export const ROLE_ORDER = [
  "architect",
  "build-front",
  "build-back",
  "reviewer",
  "security",
  "qa",
] as const;

export const ROLE_AGENT_FILE: Record<string, string> = {
  architect: "nasuya",
  "build-front": "ali",
  "build-back": "bamse",
  reviewer: "hadji",
  security: "hifadhui",
  qa: "zawadi",
  frontend: "ali",
  backend: "bamse",
};

export const ROLE_REPORT: Record<string, string> = {
  architect: "plan.txt",
  "build-front": "frontend.txt",
  "build-back": "backend.txt",
  reviewer: "review.txt",
  security: "security.txt",
  qa: "qa.txt",
  frontend: "fullstack.txt",
  backend: "fullstack.txt",
};

const CONTROL_AGENTS: Record<string, string> = {
  review: "reviewer",
  security: "security",
  visual_qa: "qa",
  integrated: "qa",
};

const STATE_KEYS = ["task_id", "status", "running_agents", "quota_hit", "quota_agent"];

function unquote(text: string): string {
  const s = (text ?? "").trim();
  if (s.length >= 2 && s[0] === s[s.length - 1] && (s[0] === "'" || s[0] === '"')) {
    return s.slice(1, -1);
  }
  return s;
}

function flowItems(text: string): string[] {
  const s = (text ?? "").trim();
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((p) => unquote(p));
  }
  return s ? [s] : [];
}

export function readTextSafe(path: string): string | null {
  try {
    return readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

export function readStateMinimal(projectRoot: string): Record<string, unknown> {
  const path = join(stateDir(projectRoot), "workflow-state.yaml");
  const data: Record<string, unknown> = {};
  const text = readTextSafe(path);
  if (text === null) {
    data["quota_hit"] = false;
    data["quota_agent"] = "";
    return data;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s{2}(\w+)\s*:\s*(.*)$/);
    if (m && STATE_KEYS.includes(m[1])) {
      data[m[1]] = unquote(m[2]);
    }
  }
  data["quota_hit"] ??= false;
  data["quota_agent"] ??= "";
  return data;
}

function pidAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function lockInfo(projectRoot: string): { pid: number | null; age: number | null } {
  const path = join(stateDir(projectRoot), "watcher.lock");
  try {
    const content = readTextSafe(path)?.trim() ?? "";
    const pid = Number.parseInt(content.split(/\s+/)[0], 10);
    if (!Number.isFinite(pid)) return { pid: null, age: null };
    const age = Date.now() / 1000 - statSync(path).mtimeMs / 1000;
    if (!pidAlive(pid)) return { pid: null, age };
    return { pid, age };
  } catch {
    return { pid: null, age: null };
  }
}

export function readPlanScope(projectRoot: string): {
  scope: string | null;
  controls: Record<string, string>;
} {
  const text = readTextSafe(join(resumeDir(projectRoot), "plan.txt"));
  if (text === null) return { scope: null, controls: {} };
  const known = ["review", "security", "visual_qa", "integrated"];
  const scopeMatch = text.match(/^\s*scope\s*:\s*(\S+)/im);
  const scope = scopeMatch ? scopeMatch[1].trim() : null;
  const controls: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const inline = line.match(/^\s*controls\s*:\s*\{(.*)\}\s*$/i);
    if (inline) {
      for (const part of inline[1].split(",")) {
        const idx = part.indexOf(":");
        if (idx < 0) continue;
        const key = part.slice(0, idx).trim();
        const value = part.slice(idx + 1).trim();
        if (known.includes(key) && !(key in controls)) controls[key] = value;
      }
      continue;
    }
    const m = line.match(/^\s{2}(\w+)\s*:\s*(\S.*?)\s*$/);
    if (m && known.includes(m[1]) && !(m[1] in controls)) {
      controls[m[1]] = m[2].trim();
    }
  }
  return { scope, controls };
}

export function readArchivedTaskIds(projectRoot: string): string[] {
  const ids = new Set<string>();
  const log = readTextSafe(join(projectRoot, ".opencode", "history", "fullstack-log.md"));
  if (log !== null) {
    for (const m of log.matchAll(/^## Tâche (\S+)$/gm)) ids.add(m[1]);
  }
  const features = join(projectRoot, ".opencode", "features");
  if (existsSync(features)) {
    for (const name of readdirSync(features).filter((f) => f.endsWith(".md"))) {
      const text = readTextSafe(join(features, name));
      if (text === null) continue;
      const m = text.match(/^task_id:\s*(\S+)/m) ?? text.match(/^#\s+(\S+)/m);
      if (m) ids.add(m[1]);
    }
  }
  return [...ids].sort();
}

const TASK_LINE_RE = /^\s*task_id\s*:\s*(\S+)\s*$/im;
const STATUS_LINE_RE = /^\s*status\s*:\s*(\S.*?)\s*$/im;
const SECTION_HEADER_RE = /^## Étape (frontend|backend) - (Ali|Bamse)$/;

function parseReportPath(
  path: string,
): { task: string | null; status: string | null } {
  const text = readTextSafe(path);
  if (text === null) return { task: null, status: null };
  const task = text.match(TASK_LINE_RE)?.[1]?.trim() ?? null;
  const status = text.match(STATUS_LINE_RE)?.[1]?.trim().toUpperCase() ?? null;
  return { task, status };
}

function parseFullstackSection(
  path: string,
  section: string,
): { task: string | null; status: string | null } {
  const text = readTextSafe(path);
  if (text === null) return { task: null, status: null };
  let current: string | null = null;
  let taskID: string | null = null;
  const stageStatusRe = /^\s*stage_status\s*:\s*(\S.*?)\s*$/i;
  for (const raw of text.split(/\r?\n/)) {
    const header = raw.trim().match(SECTION_HEADER_RE);
    if (header) {
      current = header[1];
      continue;
    }
    if (current === section) {
      const tm = raw.match(TASK_LINE_RE);
      if (tm) taskID = tm[1].trim();
      const sm = raw.match(stageStatusRe);
      if (sm) return { task: taskID, status: sm[1].trim().toUpperCase() };
    }
  }
  return { task: taskID, status: null };
}

export function formatAge(mtimeSec: number): string {
  if (!mtimeSec) return "-";
  const delta = Math.max(0, Math.trunc(Date.now() / 1000 - mtimeSec));
  if (delta < 60) return `${delta}s`;
  const minutes = Math.floor(delta / 60);
  const rest = delta % 60;
  if (minutes < 60) return rest === 0 ? `${minutes}m` : `${minutes}m${String(rest).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
}

export function agentColor(projectRoot: string, agentFile: string): string {
  const name = agentFile.endsWith(".md") ? agentFile : `${agentFile}.md`;
  const path = join(projectRoot, ".opencode", "agent", name);
  const text = readTextSafe(path);
  if (text === null) return "";
  for (const line of text.split(/\r?\n/).slice(0, 20)) {
    const m = line.match(/^color:\s*["']?(#[0-9A-Fa-f]{6})["']?\s*$/);
    if (m) return m[1].toUpperCase();
  }
  return "";
}

export function nextAgentLabels(entry: Record<string, unknown>): string[] {
  if (!entry || typeof entry !== "object") return [];
  const controlsByAgent = new Map<string, string[]>();
  const controls = Array.isArray(entry["controls"]) ? entry["controls"] : [];
  for (const raw of controls) {
    const name = String(raw ?? "").trim().toLowerCase();
    const agent = CONTROL_AGENTS[name] ?? "";
    if (!agent) continue;
    const list = controlsByAgent.get(agent) ?? [];
    list.push(name);
    controlsByAgent.set(agent, list);
  }
  const labels: string[] = [];
  const agents = Array.isArray(entry["agents"]) ? entry["agents"] : [];
  for (const raw of agents) {
    const agent = String(raw ?? "").trim();
    if (!agent) continue;
    if (agent === "qa" && controlsByAgent.get("qa")) {
      labels.push("qa (" + controlsByAgent.get("qa")!.join(", ") + ")");
      controlsByAgent.delete("qa");
    } else if (!labels.includes(agent)) {
      labels.push(agent);
    }
  }
  for (const [agent, names] of controlsByAgent) {
    if (agent === "qa" && names.length > 0) {
      labels.push("qa (" + names.join(", ") + ")");
    } else if (!labels.includes(agent)) {
      labels.push(agent);
    }
  }
  return labels;
}

export function readNextAgent(projectRoot: string): string {
  let state: Record<string, unknown> = {};
  const raw = readTextSafe(join(stateDir(projectRoot), "reprise-state.json"));
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") state = parsed;
    } catch {
      state = {};
    }
  }
  let entry: Record<string, unknown> | null = null;
  for (const key of Object.keys(state).sort()) {
    const item = state[key];
    if (item && typeof item === "object" && (item as Record<string, unknown>)["status"] === "pending") {
      entry = item as Record<string, unknown>;
    }
  }
  if (entry) {
    const names = nextAgentLabels(entry);
    if (names.length > 0) return names.join(", ");
  }
  const plan = readTextSafe(join(resumeDir(projectRoot), "plan.txt"));
  if (plan === null) return "-";
  const m = plan.match(/^\s*next_agents\s*:\s*\[(.*?)\]/im);
  if (m) {
    const names = m[1].split(",").map((n) => n.trim()).filter(Boolean);
    if (names.length > 0) return names.join(", ");
  }
  return "-";
}

/** Racine du noyau installé (recherche ascendante depuis ce fichier). */
export function kernelRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "core", "agents"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dir;
}

export { loadModelLimits };

export interface BuildDashboardOptions {
  dbPath?: string | null;
  kernelRootDir?: string;
}

export function buildDashboardData(
  projectRoot: string,
  opts: BuildDashboardOptions = {},
): Record<string, unknown> {
  const state = readStateMinimal(projectRoot);
  const taskID = String(state["task_id"] ?? "-");
  const status = String(state["status"] ?? "-");
  const resume = resumeDir(projectRoot);

  const { pid } = lockInfo(projectRoot);
  const { scope, controls } = readPlanScope(projectRoot);
  const archived = readArchivedTaskIds(projectRoot);
  const watcherStatus = pid === null ? "arrêté" : `en cours (PID ${pid})`;

  const dbPath = opts.dbPath !== undefined ? opts.dbPath : opencodeDbPath();
  const limits = loadModelLimits(projectRoot, opts.kernelRootDir ?? kernelRoot());

  let running: string[] = [];
  {
    const raw = state["running_agents"];
    running = Array.isArray(raw) ? raw.map(String) : flowItems(String(raw ?? "[]"));
  }
  if (pid === null) running = [];

  const agents: Record<string, unknown>[] = [];

  for (const role of ROLE_ORDER) {
    const agentFile = ROLE_AGENT_FILE[role] ?? role;
    const reportFile = ROLE_REPORT[role] ?? `${role}.txt`;
    const reportPath = join(resume, reportFile);

    let rTask: string | null = null;
    let rStatus: string | null = null;
    if (reportFile === "fullstack.txt") {
      const r = parseFullstackSection(reportPath, role);
      rTask = r.task;
      rStatus = r.status;
    } else {
      const r = parseReportPath(reportPath);
      rTask = r.task;
      rStatus = r.status;
    }

    let reportContent = "";
    if (existsSync(reportPath)) {
      reportContent = readTextSafe(reportPath) ?? "(impossible de lire le rapport)";
    }

    let etat: string;
    let etatColor: string;
    if (running.includes(agentFile)) {
      etat = "EN COURS";
      etatColor = "#17a2b8";
    } else if (rTask && taskID && rTask === taskID) {
      etat = String(rStatus ?? "OK");
      etatColor = etat === "VALIDÉ" ? "#28a745" : "#ffc107";
    } else if (rTask) {
      etat = "attente";
      etatColor = "#6c757d";
    } else {
      etat = "-";
      etatColor = "#888";
    }

    let calls = 0;
    let manualCalls = 0;
    let origine = "-";
    let sid = "-";
    let titre = "-";
    let usagePct = "-";
    let tokens = "n/d";
    let coutSess = "n/d";
    let coutProjet = "n/d";

    if (dbPath) {
      const prefixe = taskID !== "-" ? `Sayrhazi ${taskID} ${agentFile} ` : "";
      const prefixes =
        agentFile === "nasuya" && taskID !== "-"
          ? [prefixe, `Sayrhazi ${taskID} lawibrahim `]
          : prefixe;
      let sessions = prefixe
        ? findSessions(dbPath, projectRoot, agentFile, prefixes)
        : [];
      if (sessions.length === 0) {
        sessions = findSessions(dbPath, projectRoot, agentFile, "");
      }
      if (sessions.length > 0) {
        const autoList = sessions.filter((s) => s.auto);
        const manualList = sessions.filter((s) => !s.auto);
        calls = autoList.length;
        manualCalls = manualList.length;
        const latestOf = (list: typeof sessions) =>
          list.length
            ? list.reduce((a, b) => ((b.time_updated || b.time_created) >= (a.time_updated || a.time_created) ? b : a))
            : null;
        const auto = latestOf(autoList);
        const manuel = latestOf(manualList);
        const candidates = [auto, manuel].filter(Boolean) as typeof sessions;
        const courante = candidates.reduce((a, b) =>
          (b.time_updated || b.time_created) >= (a.time_updated || a.time_created) ? b : a,
        );
        origine = courante.auto ? "watcher" : "manuel";
        sid = courante.id ? courante.id.slice(-10) : "-";
        titre = String(courante.title ?? "").slice(0, 40);

        const payload = lastAssistantMessage(dbPath, courante.id);
        if (payload) {
          const ctx = messageContextTokens(payload);
          if (ctx > 0) tokens = formatTokens(ctx);
          const limit = limits[messageModelKey(payload)];
          if (typeof limit === "number" && limit > 0) {
            usagePct = `${Math.round((ctx / limit) * 100)} %`;
          }
          if (courante.cost !== null && courante.cost !== undefined) {
            coutSess = formatCost(courante.cost);
          }
        }
        let cumul = 0;
        for (const s of sessions) {
          cumul += Number(s.cost ?? 0) || 0;
          coutProjet = formatCost(cumul);
        }
      }
    }

    agents.push({
      agent_file: agentFile,
      role,
      color: agentColor(projectRoot, agentFile),
      sid,
      origine,
      titre,
      usage_pct: usagePct,
      tokens,
      cout_sess: coutSess,
      calls,
      manual_calls: manualCalls,
      cout_projet: coutProjet,
      report: reportFile,
      rapport_etat: rTask ? `${rStatus ?? "-"} · ${formatAge(0)}` : "-",
      etat,
      etat_color: etatColor,
      report_content: reportContent,
    });
  }

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const nowStr =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  return {
    task_id: taskID,
    status,
    watcher: watcherStatus,
    scope: scope ?? "non déclaré",
    controls,
    archived,
    next_agent: readNextAgent(projectRoot),
    root: projectRoot,
    agents,
    running,
    quota_hit: Boolean(state["quota_hit"] && state["quota_hit"] !== "false"),
    quota_agent: String(state["quota_agent"] ?? ""),
    now: nowStr,
  };
}

function isDefaultSessionTitle(title: string): boolean {
  return title.startsWith("New session") || title.startsWith("Child session");
}

export interface ChatHistoryEntry {
  role: string;
  text: string;
  time: string;
  created: number;
  updated: number;
  session: string;
  title: string;
  default_title: boolean;
  tokens: number | string;
  tokens_pct: string;
  tokens_limit: number | null;
  model: string;
  cost: string;
  auto: boolean;
  metrics_only: boolean;
}

/** Historique des conversations d'un agent (sidebar chat), borné au projet. */
export function getChatHistory(
  projectRoot: string,
  agentFile: string,
  opts: { dbPath?: string | null; kernelRootDir?: string } = {},
): ChatHistoryEntry[] {
  const dbPath = opts.dbPath !== undefined ? opts.dbPath : opencodeDbPath();
  if (!dbPath) return [];
  const limits = loadModelLimits(projectRoot, opts.kernelRootDir ?? kernelRoot());
  const sessions = findSessions(dbPath, projectRoot, agentFile, "", "desc").slice(0, 10);
  const messages: ChatHistoryEntry[] = [];

  for (const s of sessions) {
    const title = String(s.title ?? "");
    const created = s.time_created || s.time_updated;
    const lastAny = lastMessageOfSession(dbPath, s.id);
    const lastAssistant = lastAssistantMessage(dbPath, s.id);
    const costStr = s.cost !== null && s.cost !== undefined ? formatCost(s.cost) : "n/d";

    if (!lastAny && !lastAssistant) {
      messages.push({
        role: "system",
        text: `Session ${title} ouverte (aucun message stocké).`,
        time: formatTimeMs(s.time_updated || s.time_created),
        created,
        updated: s.time_updated || s.time_created,
        session: s.id,
        title,
        default_title: isDefaultSessionTitle(title),
        tokens: "n/d",
        tokens_pct: "n/d",
        tokens_limit: null,
        model: "n/d",
        cost: costStr,
        auto: title.startsWith("Sayrhazi Chat"),
        metrics_only: false,
      });
      continue;
    }

    // Dernier message utile (utilisateur ou assistant) pour l'affichage ;
    // les lignes terminales systeme/idle des sessions converties ne
    // portent ni texte ni métriques.
    const display: { type: string; data: Record<string, unknown> } =
      lastAny && (lastAny.type === "user" || lastAny.type === "assistant")
        ? lastAny
        : lastAssistant
          ? { type: "assistant", data: lastAssistant }
          : (lastAny as { type: string; data: Record<string, unknown> });
    const data = display.data;
    let text = "";
    if (display.type === "user") {
      text = String(data["text"] ?? "");
    } else if (display.type === "assistant") {
      const content = Array.isArray(data["content"]) ? (data["content"] as any[]) : [];
      text = content
        .filter((c) => c && typeof c === "object" && c["type"] === "text")
        .map((c) => String(c["text"] ?? ""))
        .join(" ");
      if (!text && Array.isArray(data["parts"])) {
        text = (data["parts"] as any[])
          .filter((c) => c && typeof c === "object" && c["type"] === "text")
          .map((c) => String(c["text"] ?? ""))
          .join(" ");
      }
    }
    const metricsPayload = lastAssistant ?? data;
    const tokens = messageContextTokens(metricsPayload);
    const modelKey = messageModelKey(metricsPayload);
    const limit = modelKey ? limits[modelKey] ?? null : null;
    const pct =
      typeof limit === "number" && limit > 0 && tokens > 0 ? tokens / limit : null;

    messages.push({
      role: display.type === "assistant" ? "assistant" : display.type,
      text: text || "(message vide)",
      time: formatTimeMs(s.time_updated || s.time_created),
      created,
      updated: s.time_updated || s.time_created,
      session: s.id,
      title,
      default_title: isDefaultSessionTitle(title),
      tokens,
      tokens_pct: pct !== null ? `${Math.round(pct * 100)}` : "n/d",
      tokens_limit: limit,
      model: modelKey || "n/d",
      cost: costStr,
      auto: title.startsWith("Sayrhazi Chat"),
      metrics_only: String((lastAny?.data ?? data)["agent"] ?? "").toLowerCase() === "compaction",
    });
  }
  return messages;
}
