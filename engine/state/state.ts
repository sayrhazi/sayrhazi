// État Sayrhazi — lecture/écriture de .opencode/state/workflow-state.yaml
// et réconciliation état + config + rapports.
// Port TypeScript fidèle de .
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../paths.js";
import {
  normalizeStatus,
  parseReport,
  validateReport,
  type ReportData,
} from "../reports/report.js";
import { parseWorkflow } from "../workflow/workflow.js";

export const STATUSES = [
  "PENDING",
  "READY",
  "RUNNING",
  "IN_PROGRESS",
  "TERMINÉ",
  "VALIDÉ",
  "VALIDÉ_AVEC_RÉSERVES",
  "CORRECTIONS_NÉCESSAIRES",
  "BLOCKED",
  "FAILED",
  "CANCELLED",
] as const;

export const STAGE_REPORTS: Record<string, string> = {
  planning: "plan.txt",
  design: "frontend.txt",
  implementation: "backend.txt",
  review: "review.txt",
  security: "security.txt",
  visual_qa: "qa.txt",
};

export const DEFAULT_TRIGGERS: Record<string, string | null> = {
  planning: null,
  design: "plan.txt",
  implementation: "plan.txt",
  review: "backend.txt",
  security: "backend.txt",
  visual_qa: "backend.txt",
};

export const FINAL_STATUSES: Record<string, readonly string[]> = {
  architect: ["VALIDÉ"],
  "build-front": ["TERMINÉ", "VALIDÉ"],
  "build-back": ["TERMINÉ"],
  reviewer: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES"],
  security: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES"],
  qa: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES"],
};

export const REPORT_ROLES: Record<string, string> = {
  "plan.txt": "architect",
  "frontend.txt": "build-front",
  "backend.txt": "build-back",
  "review.txt": "reviewer",
  "security.txt": "security",
  "qa.txt": "qa",
};

export type WorkflowStateData = Record<string, any>;

export function defaultState(taskId: string): WorkflowStateData {
  return {
    workflow: {
      task_id: taskId,
      status: "PENDING",
      started_at: null,
      current_stages: [],
      completed_stages: [],
      pending_stages: [],
      blocked_stages: [],
      running_agents: [],
    },
  };
}

function scalar(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  const s = String(value);
  if (s === "" || /[:#{}[\],&*?|<>!=@`"',-]/.test(s)) {
    return '"' + s.replace(/"/g, '\\"') + '"';
  }
  return s;
}

function emitValue(value: unknown, indent: number): string[] {
  const pad = "  ".repeat(indent);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const lines: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        lines.push(pad + String(k) + ":");
        lines.push(...emitValue(v, indent + 1));
      } else if (Array.isArray(v)) {
        lines.push(pad + String(k) + ": [" + v.map((x) => scalar(x)).join(", ") + "]");
      } else {
        lines.push(pad + String(k) + ": " + scalar(v));
      }
    }
    return lines;
  }
  if (Array.isArray(value)) {
    return [pad + "[" + value.map((v) => scalar(v)).join(", ") + "]"];
  }
  return [pad + scalar(value)];
}

export function statePath(projectRoot: string): string {
  return join(stateDir(projectRoot), "workflow-state.yaml");
}

export function saveState(projectRoot: string, state: WorkflowStateData): string {
  const path = statePath(projectRoot);
  mkdirSync(join(projectRoot, ".opencode", "state"), { recursive: true });
  writeFileSync(path, emitValue(state, 0).join("\n") + "\n", "utf-8");
  return path;
}

export function loadState(projectRoot: string): WorkflowStateData | null {
  const path = statePath(projectRoot);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf-8");
  const [data, err] = parseWorkflow(text);
  if (err) throw new Error("etat illisible : " + err);
  return (data ?? {}) as WorkflowStateData;
}

function pyList(values: string[]): string {
  return `[${values.map((v) => `'${v}'`).join(", ")}]`;
}

export function validateState(state: unknown): string[] {
  const errors: string[] = [];
  const wf =
    state && typeof state === "object" && !Array.isArray(state)
      ? (state as Record<string, unknown>)["workflow"]
      : null;
  if (!wf || typeof wf !== "object" || Array.isArray(wf)) {
    return ["workflow: mapping requis"];
  }
  const wfRec = wf as Record<string, unknown>;
  if (!wfRec["task_id"]) errors.push("workflow.task_id absent");
  if (!(STATUSES as readonly string[]).includes(String(wfRec["status"]))) {
    errors.push(
      `workflow.status \`${String(wfRec["status"])}\` inconnu (attendu : ${pyList([...STATUSES])})`,
    );
  }
  for (const key of [
    "current_stages",
    "completed_stages",
    "pending_stages",
    "blocked_stages",
    "running_agents",
  ]) {
    if (!Array.isArray(wfRec[key])) {
      errors.push(`workflow.${key} doit être une liste`);
    }
  }
  return errors;
}

export function nowIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/**
 * Réconcilie état + config + rapports (reprise au redémarrage).
 * Ne sauvegarde pas. Retourne [etat, notes].
 */
export function reconcile(
  projectRoot: string,
  taskIdArg?: string | null,
): [WorkflowStateData | null, string[]] {
  const notes: string[] = [];
  let state: WorkflowStateData | null = null;
  try {
    state = loadState(projectRoot);
  } catch (exc) {
    notes.push(
      `état illisible, reconstruit : ${exc instanceof Error ? exc.message : String(exc)}`,
    );
    state = null;
  }
  let active: string | null =
    (state?.["workflow"]?.["task_id"] as string | undefined) ??
    (taskIdArg ? String(taskIdArg) : null) ??
    null;
  if (active !== null) active = String(active);
  if (!active) active = null;

  const reports: Record<string, ReportData> = {};
  const resume = join(projectRoot, ".opencode", "resume");
  if (existsSync(resume)) {
    for (const name of Object.values(STAGE_REPORTS)) {
      const path = join(resume, name);
      if (!existsSync(path)) continue;
      let data: ReportData;
      try {
        data = parseReport(readFileSync(path, "utf-8"));
      } catch {
        continue;
      }
      if (!("task_id" in data)) {
        notes.push(`rapport ${name} sans task_id ignoré`);
        continue;
      }
      reports[name] = data;
    }
  }

  if (active === null) {
    const tids = [...new Set(Object.values(reports).map((d) => String(d["task_id"])))].sort();
    if (tids.length === 1) {
      active = tids[0];
      notes.push(`tâche active déduite des rapports : ${active}`);
    } else {
      if (tids.length > 0) {
        notes.push(
          `tâches multiples ${pyList(tids)} : préciser task_id, rien à réconcilier`,
        );
      } else {
        notes.push("aucun état ni rapport : rien à réconcilier");
      }
      return [null, notes];
    }
  }

  const mine: Record<string, ReportData> = {};
  for (const [name, data] of Object.entries(reports)) {
    if (String(data["task_id"]) === active) mine[name] = data;
  }
  const ignored = Object.keys(reports)
    .filter((n) => !(n in mine))
    .sort();
  if (ignored.length > 0) {
    notes.push(`rapports d'une autre tâche ignorés : ${pyList(ignored)}`);
  }
  if (state === null) {
    state = defaultState(active);
  } else {
    (state["workflow"] as Record<string, unknown>)["task_id"] = active;
  }
  const wf = state["workflow"] as Record<string, unknown>;

  const valid: Record<string, ReportData> = {};
  for (const [name, data] of Object.entries(mine)) {
    const problems = validateReport(data);
    if (problems.length > 0) {
      notes.push(`rapport ${name} ignoré (${problems[0]})`);
    } else {
      valid[name] = data;
    }
  }

  let stages: string[] = Object.keys(STAGE_REPORTS);
  const triggers: Record<string, string | null> = { ...DEFAULT_TRIGGERS };
  const workflowPath = join(projectRoot, ".opencode", "workflow.yaml");
  if (existsSync(workflowPath)) {
    let wdata: Record<string, unknown> | null = null;
    let werr: string | null = null;
    try {
      const [parsed, err] = parseWorkflow(readFileSync(workflowPath, "utf-8"));
      wdata = parsed as Record<string, unknown> | null;
      werr = err;
    } catch (exc) {
      werr = exc instanceof Error ? exc.message : String(exc);
    }
    if (werr) {
      notes.push(`workflow.yaml illisible : ${werr}`);
    } else if (wdata && Array.isArray(wdata["stages"])) {
      stages = (wdata["stages"] as any[])
        .filter((s) => s && typeof s === "object" && s["id"])
        .map((s) => String(s["id"]));
      for (const s of wdata["stages"] as any[]) {
        if (s && typeof s === "object" && s["id"]) {
          const trig = (s["trigger"] ?? {})["report"];
          if (trig) triggers[String(s["id"])] = String(trig);
        }
      }
    }
  } else {
    notes.push("workflow.yaml absent : étapes par défaut");
  }

  const completed: string[] = [];
  const pending: string[] = [];
  const blocked: string[] = [];
  const backendOk = "backend.txt" in valid;

  for (const sid of stages) {
    const rep = STAGE_REPORTS[sid];
    const data = rep ? valid[rep] : undefined;
    if (!data) {
      pending.push(sid);
      continue;
    }
    const status = normalizeStatus(data["status"] ?? "");
    const role = rep ? REPORT_ROLES[rep] : undefined;
    if (["review", "security", "visual_qa"].includes(sid) && !backendOk) {
      blocked.push(sid);
      notes.push(`${sid} bloquée : ${rep} sans backend.txt valide`);
      continue;
    }
    if (status === "BLOQUÉ") {
      blocked.push(sid);
      notes.push(`${sid} bloquée par le rapport ${rep}`);
    } else if ((FINAL_STATUSES[role ?? ""] ?? []).includes(status)) {
      completed.push(sid);
    } else if (
      status === "CORRECTIONS NÉCESSAIRES" &&
      ["review", "security", "visual_qa"].includes(sid)
    ) {
      completed.push(sid);
    } else {
      pending.push(sid);
    }
  }

  const reopenImplementation = (note: string) => {
    const idx = completed.indexOf("implementation");
    if (idx >= 0) completed.splice(idx, 1);
    if (!pending.includes("implementation")) pending.push("implementation");
    notes.push(note);
  };
  for (const sid of ["review", "security", "visual_qa"]) {
    const rep = STAGE_REPORTS[sid];
    const data = rep ? valid[rep] : undefined;
    if (data && normalizeStatus(data["status"] ?? "") === "CORRECTIONS NÉCESSAIRES") {
      reopenImplementation(`${rep} demande des corrections : implementation à reprendre`);
    }
  }
  const qaData = valid["qa.txt"];
  if (qaData && normalizeStatus(qaData["status"] ?? "") === "À COMPLÉTER") {
    reopenImplementation("qa.txt à compléter : implementation à reprendre");
  }
  if (qaData && normalizeStatus(qaData["status"] ?? "") === "CORRECTIONS NÉCESSAIRES") {
    const idx = completed.indexOf("design");
    if (idx >= 0) completed.splice(idx, 1);
    if (!pending.includes("design")) pending.push("design");
    notes.push("qa.txt demande des corrections d'interface : design à reprendre");
  }

  const current = pending.filter((s) => {
    const trig = triggers[s];
    return trig === null || trig === undefined || trig in valid;
  });
  const waiting = pending.filter((s) => !current.includes(s));

  wf["completed_stages"] = completed;
  wf["pending_stages"] = waiting;
  wf["current_stages"] = current;
  wf["blocked_stages"] = blocked;
  wf["running_agents"] = [];
  if (!wf["started_at"]) wf["started_at"] = nowIso();
  wf["status"] =
    pending.length === 0 && blocked.length === 0 && completed.length > 0
      ? "TERMINÉ"
      : "IN_PROGRESS";
  return [state, notes];
}
