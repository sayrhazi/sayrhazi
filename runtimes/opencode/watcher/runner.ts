// Lancement des appels agents (`opencode run`) pour le watcher :
// commande, timeout avec destruction de l'arbre de processus, suivi
// des processus actifs (annulation immédiate depuis le dashboard),
// publication running-calls avec heartbeat.
// Port TypeScript des sections correspondantes de .
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  clearRunningCall,
  publishRunningCall,
  touchLock,
  touchRunningCall,
} from "./session-store.js";

export const CALL_TIMEOUT = 7200;
export const TICK_SECONDS = 30;

/* ------------------------------------------------------------------ */
/* Identifiants d'appel, titres, modèles */
/* ------------------------------------------------------------------ */

let runSeq = 0;
const RUN_SALT = randomInt(0, 256);

export function buildRunId(startMs: number = Date.now()): string {
  runSeq = (runSeq + 1) % 0x10000;
  const suffix =
    ((runSeq >> 8) & 0xff).toString(16).padStart(2, "0") +
    (((runSeq & 0xff) ^ RUN_SALT) & 0xff).toString(16).padStart(2, "0");
  const d = new Date(startMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${stamp}-${suffix}`;
}

export function sessionTitle(taskId: string, agentFile: string, runId: string): string {
  return `Sayrhazi ${taskId} ${agentFile} ${runId}`;
}

export function parseModelId(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" ? String(parsed["id"] ?? "") : "";
    } catch {
      return "";
    }
  }
  return text;
}

export function shortModel(modelId: string): string {
  const short = (modelId || "").split("/").pop() ?? "";
  return short.endsWith("-free") ? short.slice(0, -"-free".length) : short;
}

export function agentModel(
  projectRoot: string,
  agentFile: string,
): [string, string] {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, ".opencode", "agent", `${agentFile}.md`), "utf-8");
  } catch {
    return ["", ""];
  }
  const m = text.match(/^model\s*:\s*(\S+)/m);
  const full = m ? m[1].trim() : "";
  return [full, shortModel(full)];
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.trunc(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) return rest === 0 ? `${minutes}m` : `${minutes}m${String(rest).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, "0")}m${String(rest).padStart(2, "0")}s`;
}

/** Durée max d'un appel agent (s) : session.call_timeout, défaut 7200. */
export function callTimeout(projectRoot: string): number {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, ".opencode", "sayrhazi.yaml"), "utf-8");
  } catch {
    return CALL_TIMEOUT;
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
      const m = line.match(/^\s*call_timeout\s*:\s*(\d+)\s*$/);
      if (m) return Math.max(60, Number.parseInt(m[1], 10));
    }
  }
  return CALL_TIMEOUT;
}

export function buildCommand(
  agentFile: string,
  prompt: string,
  title: string,
  model: string,
  sessionId?: string | null,
): string[] {
  const cmd = ["opencode", "run", "--agent", agentFile];
  if (sessionId) cmd.push("--session", sessionId);
  else cmd.push("--title", title);
  if (model) cmd.push("--model", model);
  return [...cmd, prompt];
}

/* ------------------------------------------------------------------ */
/* Destruction d'arbre, suivi, exécution */
/* ------------------------------------------------------------------ */

export function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
        stdio: "ignore",
      });
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
 /* déjà arrêté */
    }
  }
}

const activeProcs = new Set<ChildProcess>();

export function trackAgentProc(proc: ChildProcess): void {
  activeProcs.add(proc);
}

export function untrackAgentProc(proc: ChildProcess): void {
  activeProcs.delete(proc);
}

export function cancelActiveAgentCalls(): number {
  let killed = 0;
  for (const proc of [...activeProcs]) {
    if (proc.exitCode === null && !proc.killed) {
      killTree(proc);
      killed++;
    }
  }
  return killed;
}

export interface RunCommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function quoteWinArg(arg: string): string {
  if (!arg.includes(" ") && !arg.includes('"')) return arg;
  return '"' + arg.replace(/"/g, '\\"') + '"';
}

/**
 * Exécute une commande en tuant tout l'arbre en cas de timeout
 * (sur Windows, `shell: true` est nécessaire pour les shims .cmd ;
 * la destruction passe par taskkill /T).
 */
export function runCommand(
  parts: string[],
  cwd: string,
  opts: { timeoutSec?: number } = {},
): Promise<RunCommandResult> {
  const timeoutSec = opts.timeoutSec ?? CALL_TIMEOUT;
  return new Promise((resolvePromise, rejectPromise) => {
    let child: ChildProcess;
    if (process.platform === "win32") {
      const commandStr = parts.map(quoteWinArg).join(" ");
      child = spawn(commandStr, {
        cwd,
        shell: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } else {
      child = spawn(parts[0], parts.slice(1), {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
    }

    trackAgentProc(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const MAX_CAPTURE = 16 * 1024 * 1024;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += chunk.toString("utf-8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += chunk.toString("utf-8");
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, Math.max(1, timeoutSec) * 1000);
    timer.unref?.();

    child.on("error", (err) => {
      clearTimeout(timer);
      untrackAgentProc(child);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      untrackAgentProc(child);
      resolvePromise({ code, stdout, stderr, timedOut });
    });
  });
}

/* ------------------------------------------------------------------ */
/* Appel agent complet (publication + heartbeat + nettoyage) */
/* ------------------------------------------------------------------ */

export interface RunAgentCallInput {
  root: string;
  taskId: string;
  agentFile: string;
  prompt: string;
  stage?: string;
  report?: string;
  sessionIdToUse?: string | null;
  model?: string;
  title?: string;
  timeoutSec?: number;
  onTick?: (elapsedSec: number) => void;
}

export interface RunAgentCallResult extends RunCommandResult {
  runId: string;
  title: string;
  fullModel: string;
  missing: boolean;
}

export async function runAgentCall(input: RunAgentCallInput): Promise<RunAgentCallResult> {
  const [fullModel] = agentModel(input.root, input.agentFile);
  const model = input.model ?? fullModel;
  const start = Date.now();
  const runId = buildRunId(start);
  const title = input.title ?? sessionTitle(input.taskId, input.agentFile, runId);
  const token = publishRunningCall(input.root, {
    run_id: runId,
    task_id: input.taskId,
    agent: input.agentFile,
    title,
    session_id: input.sessionIdToUse ?? "",
    stage: input.stage ?? "",
    report: input.report ?? "",
    model,
  });

  const ticker = setInterval(() => {
    touchLock(input.root);
    touchRunningCall(input.root, token);
    input.onTick?.((Date.now() - start) / 1000);
  }, TICK_SECONDS * 1000);
  ticker.unref?.();

  try {
    const parts = buildCommand(
      input.agentFile,
      input.prompt,
      title,
      model,
      input.sessionIdToUse,
    );
    const result = await runCommand(parts, input.root, {
      timeoutSec: input.timeoutSec ?? callTimeout(input.root),
    });
    return { ...result, runId, title, fullModel: model, missing: false };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        code: null,
        stdout: "",
        stderr: String(err),
        timedOut: false,
        runId,
        title,
        fullModel: model,
        missing: true,
      };
    }
    throw err;
  } finally {
    clearInterval(ticker);
    clearRunningCall(input.root, token);
  }
}
