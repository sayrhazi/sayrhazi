// Magasin d'état du watcher : appels en cours publiés pour /activity,
// sessions réutilisées/rotations (watcher-state.yaml), seuils d'usage.
// Port TypeScript des sections correspondantes de .
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseWorkflow } from "../../../engine/workflow/workflow.js";
import { loadModelLimits } from "../../../engine/config/models.js";
import { stateDir } from "../../../engine/paths.js";
import { nowIso } from "../../../engine/state/state.js";
import {
  findSessions,
  lastAssistantMessage,
  messageContextTokens,
  messageModelKey,
  sessionTimeCompacting,
} from "../shared/opencode-db.js";

/* ------------------------------------------------------------------ */
/* Appels en cours (running-calls.json) */
/* ------------------------------------------------------------------ */

export interface RunningCall {
  id: string;
  run_id: string;
  task_id: string;
  agent: string;
  title: string;
  pid: number;
  started_at: number;
  heartbeat_at: number;
  session_id: string;
  stage: string;
  report: string;
  model: string;
}

export function runningCallsPath(projectRoot: string): string {
  return join(stateDir(projectRoot), "running-calls.json");
}

export function readRunningCalls(projectRoot: string): RunningCall[] {
  try {
    const parsed = JSON.parse(readFileSync(runningCallsPath(projectRoot), "utf-8"));
    const calls = parsed && typeof parsed === "object" ? parsed["calls"] : null;
    return Array.isArray(calls) ? calls : [];
  } catch {
    return [];
  }
}

export function writeRunningCalls(projectRoot: string, calls: RunningCall[]): void {
  const path = runningCallsPath(projectRoot);
  try {
    mkdirSync(join(projectRoot, ".opencode", "state"), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ calls }, null, 2) + "\n", "utf-8");
    renameSync(tmp, path);
  } catch {
 /* publication best-effort */
  }
}

export function publishRunningCall(
  projectRoot: string,
  entry: Omit<RunningCall, "id" | "pid" | "started_at" | "heartbeat_at"> & { run_id: string },
): string {
  const token = `${entry.run_id}:${process.pid}:1`;
  const now = Date.now();
  const full: RunningCall = {
    ...entry,
    id: token,
    pid: process.pid,
    started_at: now,
    heartbeat_at: now,
  };
  const calls = readRunningCalls(projectRoot).filter((c) => c.id !== token);
  calls.push(full);
  writeRunningCalls(projectRoot, calls);
  return token;
}

export function touchRunningCall(projectRoot: string, token: string): void {
  if (!token) return;
  const calls = readRunningCalls(projectRoot);
  let changed = false;
  for (const call of calls) {
    if (call.id === token) {
      call.heartbeat_at = Date.now();
      changed = true;
    }
  }
  if (changed) writeRunningCalls(projectRoot, calls);
}

export function clearRunningCall(projectRoot: string, token: string): void {
  if (!token) return;
  const calls = readRunningCalls(projectRoot).filter((c) => c.id !== token);
  writeRunningCalls(projectRoot, calls);
}

/* ------------------------------------------------------------------ */
/* État des sessions du watcher (watcher-state.yaml) */
/* ------------------------------------------------------------------ */

export interface WatcherSessionEntry {
  session_id?: string | null;
  created_at?: string | null;
  last_usage_pct?: string | null;
  last_checked?: string | null;
  rotation_pending?: boolean;
  last_time_compacting?: number | null;
  [key: string]: unknown;
}

export interface WatcherState {
  task_id: string;
  sessions: Record<string, WatcherSessionEntry>;
}

export function watcherStatePath(projectRoot: string): string {
  return join(stateDir(projectRoot), "watcher-state.yaml");
}

function newWatcherState(taskId: string): WatcherState {
  return { task_id: taskId, sessions: {} };
}

export function readWatcherState(projectRoot: string, taskId: string): WatcherState {
  let text: string;
  try {
    text = readFileSync(watcherStatePath(projectRoot), "utf-8");
  } catch {
    return newWatcherState(taskId);
  }
  const [data, err] = parseWorkflow(text);
  if (err || !data) return newWatcherState(taskId);
  const watcher = data["watcher"] as Record<string, unknown> | undefined;
  if (!watcher || typeof watcher !== "object" || String(watcher["task_id"]) !== taskId) {
    return newWatcherState(taskId);
  }
  const sessionsRaw = (watcher as Record<string, unknown>)["sessions"];
  const sessions: Record<string, WatcherSessionEntry> =
    sessionsRaw && typeof sessionsRaw === "object" && !Array.isArray(sessionsRaw)
      ? (sessionsRaw as Record<string, WatcherSessionEntry>)
      : {};
  return { task_id: taskId, sessions };
}

function qscalar(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  if (text === "" || /[:#{}[\],&*?|<>=!@`"',-]/.test(text)) {
    return '"' + text.replace(/"/g, '\\"') + '"';
  }
  return text;
}

export function writeWatcherState(projectRoot: string, state: WatcherState): boolean {
  const path = watcherStatePath(projectRoot);
  try {
    mkdirSync(join(projectRoot, ".opencode", "state"), { recursive: true });
  } catch {
    return false;
  }
  const sessions = state.sessions ?? {};
  const lines: string[] = ["watcher:"];
  lines.push("  task_id: " + qscalar(state.task_id));
  lines.push("  sessions:");
  for (const agent of Object.keys(sessions).sort()) {
    const entry = sessions[agent] ?? {};
    lines.push("    " + qscalar(agent) + ":");
    lines.push("      session_id: " + qscalar(entry.session_id ?? null));
    lines.push("      created_at: " + qscalar(entry.created_at ?? null));
    lines.push("      last_usage_pct: " + qscalar(entry.last_usage_pct ?? null));
    lines.push("      last_checked: " + qscalar(entry.last_checked ?? null));
    lines.push(
      "      rotation_pending: " + (entry.rotation_pending === true ? "true" : "false"),
    );
    lines.push(
      "      last_time_compacting: " + qscalar(entry.last_time_compacting ?? null),
    );
  }
  try {
    writeFileSync(path, lines.join("\n") + "\n", "utf-8");
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Seuils et décision de session */
/* ------------------------------------------------------------------ */

export function sessionMaxUsage(projectRoot: string): number {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, ".opencode", "sayrhazi.yaml"), "utf-8");
  } catch {
    return 85;
  }
  let inSession = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0 && stripped === "session:") {
      inSession = true;
      continue;
    }
    if (inSession) {
      if (indent === 0) break;
      const m = line.match(/^\s*max_usage\s*:\s*(\d+)\s*$/);
      if (m) {
        const value = Number.parseInt(m[1], 10);
        if (Number.isFinite(value)) return Math.max(1, Math.min(100, value));
      }
    }
  }
  return 85;
}

export type UsageRatio = [number | null, number | null, number | null, string];

export function sessionUsageRatio(
  projectRoot: string,
  dbPath: string | null,
  sessionID: string,
  kernelRootDir: string,
): UsageRatio {
  if (!dbPath || !sessionID) return [null, null, null, ""];
  const payload = lastAssistantMessage(dbPath, sessionID);
  if (!payload) return [null, null, null, ""];
  const tokens = messageContextTokens(payload);
  const modelKey = messageModelKey(payload) || "";
  const limits = loadModelLimits(projectRoot, kernelRootDir);
  const limit = limits[modelKey];
  const pct =
    typeof limit === "number" && limit > 0 ? tokens / limit : null;
  return [pct, tokens, typeof limit === "number" ? limit : null, modelKey];
}

export interface DecideSessionResult {
  sessionIdToUse: string | null;
  rotation: boolean;
  storedCompacting: number | null;
}

export function decideSession(
  projectRoot: string,
  taskId: string,
  agentFile: string,
  dbPath: string | null,
  kernelRootDir: string,
): DecideSessionResult {
  const watcher = readWatcherState(projectRoot, taskId);
  const stored = watcher.sessions[agentFile] ?? {};
  const storedSid = String(stored.session_id ?? "");
  const storedCompacting = (stored.last_time_compacting as number | null) || null;
  let rotate = false;

  if (!dbPath) {
    rotate = true;
  } else if (stored.rotation_pending === true) {
    rotate = true;
  } else if (storedSid) {
    const [pct] = sessionUsageRatio(projectRoot, dbPath, storedSid, kernelRootDir);
    const maxUsage = sessionMaxUsage(projectRoot);
    if (pct === null) {
      rotate = true;
    } else if (pct >= maxUsage / 100) {
      rotate = true;
    } else {
      const currentCompacting = sessionTimeCompacting(dbPath, storedSid);
      if (
        storedCompacting !== null &&
        currentCompacting !== null &&
        currentCompacting !== storedCompacting
      ) {
        rotate = true;
      }
    }
  }
  return {
    sessionIdToUse: rotate ? null : storedSid || null,
    rotation: rotate,
    storedCompacting,
  };
}

export function resolveFinalSessionId(opts: {
  dbPath: string | null;
  directory: string;
  agentFile: string;
  sessionIdToUse: string | null;
  title: string;
  prefix: string;
}): string | null {
  if (opts.sessionIdToUse) return opts.sessionIdToUse;
  if (!opts.dbPath) return null;
  const found = findSessions(opts.dbPath, opts.directory, opts.agentFile, opts.prefix);
  const byTitle = found.filter((s) => String(s.title ?? "") === opts.title);
  if (byTitle.length > 0) return byTitle[0].id;
  const autos = found.filter((s) => s.auto);
  return autos.length > 0 ? autos[autos.length - 1].id : null;
}

export function recordSessionAfterRun(opts: {
  projectRoot: string;
  taskId: string;
  agentFile: string;
  dbPath: string | null;
  sessionIdToUse: string | null;
  title: string;
  storedCompacting: number | null;
  kernelRootDir: string;
}): void {
  try {
    const prefix = `Sayrhazi ${opts.taskId} ${opts.agentFile} `;
    const finalSid = resolveFinalSessionId({
      dbPath: opts.dbPath,
      directory: opts.projectRoot,
      agentFile: opts.agentFile,
      sessionIdToUse: opts.sessionIdToUse,
      title: opts.title,
      prefix,
    });
    const watcher = readWatcherState(opts.projectRoot, opts.taskId);
    const existing = watcher.sessions[opts.agentFile] ?? {};
    const reuse = Boolean(finalSid) && existing.session_id === finalSid;

    let pct: number | null = null;
    if (opts.dbPath && finalSid) {
      [pct] = sessionUsageRatio(opts.projectRoot, opts.dbPath, finalSid, opts.kernelRootDir);
    }
    const compactingNow =
      opts.dbPath && finalSid ? sessionTimeCompacting(opts.dbPath, finalSid) : null;
    const maxUsage = sessionMaxUsage(opts.projectRoot);
    let rotationPending = false;
    if (pct === null) {
      rotationPending = true;
    } else if (pct >= maxUsage / 100) {
      rotationPending = true;
    }
    if (
      compactingNow !== null &&
      opts.storedCompacting !== null &&
      compactingNow !== opts.storedCompacting
    ) {
      rotationPending = true;
    }

    watcher.sessions[opts.agentFile] = {
      session_id: finalSid,
      created_at: reuse ? (existing.created_at ?? null) : nowIso(),
      last_usage_pct: pct !== null ? `${Math.round(pct * 100)} %` : "-",
      last_checked: nowIso(),
      rotation_pending: rotationPending,
      last_time_compacting: compactingNow,
    };
    writeWatcherState(opts.projectRoot, watcher);
  } catch {
 /* garde-fou : l'état de session ne bloque jamais l'appel */
  }
}

/** Verrou du watcher (PID + heartbeat par mtime). */
export function lockPath(projectRoot: string): string {
  return join(stateDir(projectRoot), "watcher.lock");
}

export function lockHolderPid(projectRoot: string): number | null {
  try {
    const text = readFileSync(lockPath(projectRoot), "utf-8").trim();
    const pid = Number.parseInt(text.split(/\s+/)[0], 10);
    return Number.isFinite(pid) ? pid : null;
  } catch {
    return null;
  }
}

export function touchLock(projectRoot: string): void {
  try {
    if (lockHolderPid(projectRoot) === process.pid) {
      const now = new Date();
      utimesSync(lockPath(projectRoot), now, now);
    }
  } catch {
 /* best-effort */
  }
}

export function acquireLock(projectRoot: string): boolean {
  const path = lockPath(projectRoot);
  try {
    mkdirSync(join(projectRoot, ".opencode", "state"), { recursive: true });
  } catch {
    return true;
  }
  const holder = lockHolderPid(projectRoot);
  if (holder !== null && holder !== process.pid) {
    let alive = false;
    try {
      process.kill(holder, 0);
      alive = true;
    } catch (err) {
      alive = (err as NodeJS.ErrnoException).code === "EPERM";
    }
    if (alive) return false;
  }
  try {
    writeFileSync(path, `${process.pid} ${nowIso()}\n`, "utf-8");
    return true;
  } catch {
    return false;
  }
}

export function releaseLock(projectRoot: string): void {
  try {
    if (lockHolderPid(projectRoot) === process.pid) {
      rmSync(lockPath(projectRoot), { force: true });
    }
  } catch {
 /* best-effort */
  }
}
