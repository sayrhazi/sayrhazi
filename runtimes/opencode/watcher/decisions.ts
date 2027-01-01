// Décisions du watcher : compteurs de rework, état de reprise et
// consommation des déclenchements, éligibilité des transitions, rejeux.
// Port TypeScript des sections correspondantes de .
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseReport } from "../../../engine/reports/report.js";
import {
  checklistItems,
  configFromText,
  loadCatalog,
  planSkills,
  resolveSkills,
} from "../../../engine/skills/registry.js";
import { stateDir } from "../../../engine/paths.js";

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

export const ROLE_STATUS_OK: Record<string, readonly string[]> = {
  "build-back": ["TERMINÉ"],
  reviewer: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES"],
  security: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES"],
  qa: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES"],
  "build-front": ["TERMINÉ"],
  architect: ["VALIDÉ"],
  frontend: ["TERMINÉ"],
  backend: ["TERMINÉ"],
};

export const LEGACY_FRONTEND_STATUSES: Record<string, readonly string[]> = {
  TERMINÉ: ["VALIDÉ"],
  VALIDÉ: ["TERMINÉ"],
};

export const REWORK_STAGES = ["rework", "rework_qa", "rework_front"] as const;
export const CONTROL_SEQUENCE = ["review", "security", "visual_qa"] as const;
export const ACCEPTED_VERDICTS = ["VALIDÉ", "VALIDÉ AVEC RÉSERVES"] as const;
export const COUNTERS_FILE = "rework-counters.json";
export const MAX_REWORK = 3;

export const EXPECTED_DESTINATAIRE: Record<string, string> = {
  "review.txt:CORRECTIONS NÉCESSAIRES": "build-back",
  "qa.txt:À COMPLÉTER": "build-back",
  "qa.txt:CORRECTIONS NÉCESSAIRES": "build-front",
};

export const REPLAY_REPORTS: Record<string, string> = {
  review: "review.txt",
  security: "security.txt",
  visual_qa: "qa.txt",
  integrated: "qa.txt",
};
export const REPLAY_STAGES: Record<string, string> = { integrated: "visual_qa" };
export const CONTROL_AGENTS: Record<string, string> = {
  review: "reviewer",
  security: "security",
  visual_qa: "qa",
  integrated: "qa",
};
export const OUTCOME_VALUES = ["ok", "failed", "interrupted", "timeout", "quota"] as const;

const TASK_RE = /^\s*task_id\s*:\s*(\S+)\s*$/im;
const STATUS_RE = /^\s*status\s*:\s*(\S.*?)\s*$/im;
const CHECKLIST_RE = /^\s*checklist\s*:\s*\{(.*)\}\s*$/im;
const REPRISE_RE = /^\s*reprise\s*:\s*(\S+)\s*$/im;
const COMPLETED_RE = /^\s*completed_at\s*:\s*(\S.*?)\s*$/im;
const SECTION_HEADER_RE = /^## Étape (frontend|backend)(?:\s*-\s*.+)?$/;

/* ------------------------------------------------------------------ */
/* Helpers de rapports */
/* ------------------------------------------------------------------ */

export function reportFlowList(text: string, key: string): string[] {
  const values: string[] = [];
  let collecting = false;
  const pattern = new RegExp(`^${key.replace(/[.*+?^${"{}"}()|[\]\\]/g, "\\$&")}\\s*:`, "i");
  for (const raw of text.split(/\r?\n/)) {
    const stripped = raw.trim();
    if (pattern.test(stripped)) {
      collecting = true;
      const rest = stripped.split(":", 2)[1].trim().replace(/^\[/, "").replace(/\]$/, "");
      for (const v of rest.split(",")) {
        const cleaned = v.trim().replace(/^["']|["']$/g, "");
        if (cleaned) values.push(cleaned);
      }
      continue;
    }
    if (collecting) {
      const item = stripped.match(/^-\s+(\S+)\s*$/);
      if (item) {
        values.push(item[1].trim().replace(/^["']|["']$/g, ""));
      } else if (stripped) {
        collecting = false;
      }
    }
  }
  return values.map((v) => v.toLowerCase());
}

export function reportNextAgents(text: string): string[] {
  return reportFlowList(text, "next_agents");
}

export function reportMap(text: string, key: string): Record<string, string> {
  const pattern = new RegExp(
    `^\\s*${key.replace(/[.*+?^${"{}"}()|[\]\\]/g, "\\$&")}\\s*:\\s*\\{(.*)\\}\\s*$`,
    "im",
  );
  const match = text.match(pattern);
  const states: Record<string, string> = {};
  if (!match) return states;
  for (const part of match[1].split(",")) {
    const idx = part.indexOf(":");
    if (idx >= 0) states[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return states;
}

export function reportChecklist(text: string): Record<string, string> {
  const raw = reportMap(text, "checklist");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) out[k] = v.toUpperCase();
  return out;
}

export interface ParsedReportFull {
  task_id: string | null;
  status: string | null;
  mtime: number | null;
  next: string;
  nexts: string[];
  replay: string[];
  reprise: string;
  controls: Record<string, string>;
  completed_at: string;
  completed: boolean;
  checklist: Record<string, string>;
}

export function parseReportFull(path: string): ParsedReportFull {
  const empty: ParsedReportFull = {
    task_id: null,
    status: null,
    mtime: null,
    next: "",
    nexts: [],
    replay: [],
    reprise: "",
    controls: {},
    completed_at: "",
    completed: false,
    checklist: {},
  };
  let text: string;
  let mtime: number;
  try {
    text = readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
    mtime = statSync(path).mtimeMs / 1000;
  } catch {
    return empty;
  }
  const task = text.match(TASK_RE);
  if (!task) return empty;
  const statusMatch = text.match(STATUS_RE);
  const status = statusMatch ? statusMatch[1].trim().toUpperCase() : null;
  const candidates = [...new Set(reportNextAgents(text))];
  const expected =
    EXPECTED_DESTINATAIRE[`${basename(path)}:${status ?? ""}`] ?? "";
  const declared = candidates[0] ?? "";
  const completedMatch = text.match(COMPLETED_RE);
  return {
    task_id: task[1].trim(),
    status,
    mtime,
    next: declared || expected,
    nexts: candidates,
    replay: reportFlowList(text, "controls_to_replay"),
    reprise: text.match(REPRISE_RE)?.[1]?.trim() ?? "",
    controls: reportMap(text, "controls"),
    completed_at: completedMatch
      ? completedMatch[1].trim().replace(/^["']|["']$/g, "")
      : "",
    completed: completedMatch !== null,
    checklist: reportChecklist(text),
  };
}

function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] ?? p;
}

export function parseReportFile(
  path: string,
): [string | null, string | null, number | null] {
  const d = parseReportFull(path);
  return [d.task_id, d.status, d.mtime];
}

/* ------------------------------------------------------------------ */
/* Hashes, compteurs de rework */
/* ------------------------------------------------------------------ */

export function fileHash(path: string): string | null {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
}

export function contentHashes(root: string): Record<string, string> {
  const hashes: Record<string, string> = {};
  const skip = new Set(["node_modules", "dist", ".git", ".venv", ".opencode"]);
  for (const part of ["frontend", "backend"]) {
    const base = join(root, part);
    if (!existsSync(base)) continue;
    const walk = (dir: string) => {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of entries) {
        const full = join(dir, name);
        const rel = full.slice(root.length).replace(/^[/\\]/, "");
        if (rel.split(/[/\\]/).some((p) => skip.has(p))) continue;
        let isDir = false;
        try {
          isDir = statSync(full).isDirectory();
        } catch {
          continue;
        }
        if (isDir) {
          walk(full);
          continue;
        }
        try {
          hashes[rel.split("\\").join("/")] = createHash("sha256")
            .update(readFileSync(full))
            .digest("hex");
        } catch {
          continue;
        }
      }
    };
    walk(base);
  }
  return hashes;
}

export function countersPath(root: string): string {
  return join(stateDir(root), COUNTERS_FILE);
}

export interface ReworkCounter {
  count: number;
  sources: Record<string, string>;
}

export function loadCounters(root: string): Record<string, ReworkCounter> {
  const path = countersPath(root);
  if (!existsSync(path)) return {};
  let data: any;
  try {
    data = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return {};
  }
  if (!data || typeof data !== "object") return {};
  const counters: Record<string, ReworkCounter> = {};
  for (const [key, item] of Object.entries((data["counters"] ?? {}) as Record<string, unknown>)) {
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      counters[String(key)] = {
        count: Number.parseInt(String(rec["count"] ?? 0), 10) || 0,
        sources:
          rec["sources"] && typeof rec["sources"] === "object"
            ? (rec["sources"] as Record<string, string>)
            : {},
      };
    }
  }
  return counters;
}

export function saveCounters(root: string, counters: Record<string, ReworkCounter>): string {
  const path = countersPath(root);
  mkdirSync(join(root, ".opencode", "state"), { recursive: true });
  const tmp = path + ".tmp";
  const sorted: Record<string, ReworkCounter> = {};
  for (const key of Object.keys(counters).sort()) sorted[key] = counters[key];
  writeFileSync(tmp, JSON.stringify({ counters: sorted }, null, 2) + "\n", "utf-8");
  renameSync(tmp, path);
  return path;
}

/* ------------------------------------------------------------------ */
/* Reprise : état persistant et consommation */
/* ------------------------------------------------------------------ */

export const REPRISE_FILE = "reprise-state.json";
export const STATE_SCHEMA = 2;
export const MAX_CONSUMPTION_ATTEMPTS = 3;

export function repriseStatePath(root: string): string {
  return join(stateDir(root), REPRISE_FILE);
}

export type RepriseStateData = {
  schema: number;
  reprises: Record<string, any>;
  consumed: Record<string, any>;
};

export function stateDefault(): RepriseStateData {
  return { schema: STATE_SCHEMA, reprises: {}, consumed: {} };
}

export function migrateState(data: unknown): RepriseStateData {
  if (!data || typeof data !== "object" || Array.isArray(data)) return stateDefault();
  const rec = data as Record<string, any>;
  if ("reprises" in rec || "consumed" in rec) {
    rec["reprises"] ??= {};
    rec["consumed"] ??= {};
    rec["schema"] = STATE_SCHEMA;
    return rec as RepriseStateData;
  }
  return { schema: STATE_SCHEMA, reprises: rec as Record<string, any>, consumed: {} };
}

export function loadStateData(root: string): RepriseStateData {
  try {
    return migrateState(JSON.parse(readFileSync(repriseStatePath(root), "utf-8")));
  } catch {
    return stateDefault();
  }
}

export function saveStateData(root: string, data: RepriseStateData): string {
  const path = repriseStatePath(root);
  mkdirSync(join(root, ".opencode", "state"), { recursive: true });
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf-8");
  renameSync(tmp, path);
  return path;
}

export function loadRepriseState(root: string): Record<string, any> {
  return { ...(loadStateData(root).reprises ?? {}) };
}

export function saveRepriseState(root: string, state: Record<string, any>): string {
  const data = loadStateData(root);
  data.reprises = state;
  return saveStateData(root, data);
}

export function meaningfulHash(path: string): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return null;
  }
  const lines = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*(completed_at|date)\s*:/i.test(line));
  return createHash("sha256").update(lines.join("\n"), "utf-8").digest("hex");
}

export function consumptionKey(
  taskId: string,
  stageId: string,
  triggerReport: string,
  contentHash: string | null,
  decision = "",
): string {
  const payload = `${taskId}|${stageId}|${triggerReport}|${contentHash ?? ""}|${decision}`;
  return createHash("sha256").update(payload, "utf-8").digest("hex").slice(0, 16);
}

export function tsToIso(tsSec: number): string {
  try {
    const d = new Date(tsSec * 1000);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    const offsetMin = -d.getTimezoneOffset();
    const sign = offsetMin >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMin);
    return (
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
      `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
      `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
    );
  } catch {
    return "";
  }
}

import { nowIso } from "../../../engine/state/state.js";

export function isoToTs(value: unknown): number {
  const ms = Date.parse(String(value ?? "").replace("Z", "+00:00"));
  return Number.isNaN(ms) ? 0 : ms / 1000;
}

export function decisionFingerprint(plan: {
  task_id?: unknown;
  nexts?: unknown;
  replay?: unknown;
}): string {
 // Sérialisation stable (clés triées, séparateurs par défaut
 // ", " / ": "), pour que les empreintes déjà persistées restent
 // reconnues.
  const jsonStr = (v: unknown): string =>
    JSON.stringify(v).replace(/[\u0080-\uFFFF]/g, (c) =>
      "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  const jsonList = (v: unknown): string =>
    `[${(Array.isArray(v) ? v : []).map((x) => jsonStr(String(x))).join(", ")}]`;
  const taskPart =
    plan.task_id === null || plan.task_id === undefined
      ? "null"
      : jsonStr(String(plan.task_id));
  const payload =
    `{"agents": ${jsonList(plan.nexts ?? [])}, ` +
    `"controls": ${jsonList(plan.replay ?? [])}, "task_id": ${taskPart}}`;
  return createHash("sha256").update(payload, "utf-8").digest("hex").slice(0, 16);
}

export interface TriggerInfo {
  task_id?: string | null;
  status?: string | null;
  mtime?: number;
  next?: string;
  nexts?: string[];
  replay?: string[];
  reprise?: string;
  controls?: Record<string, string>;
  completed_at?: string;
  hash?: string | null;
  [key: string]: unknown;
}

export type Triggers = Record<string, TriggerInfo>;
export type Outputs = Record<string, { task_id: string; mtime: number }>;

export function refreshConsumption(data: RepriseStateData, resume: string): string[] {
  const notes: string[] = [];
  const consumed = data.consumed ?? {};
  for (const key of Object.keys(consumed).sort()) {
    const entry = consumed[key];
    if (!entry || typeof entry !== "object" || entry["status"] !== "attempted") continue;
    const report = entry["report"] as string | undefined;
    if (!report) continue;
    let mtime: number;
    try {
      mtime = statSync(join(resume, report)).mtimeMs / 1000;
    } catch {
      continue;
    }
    if (mtime > Number(entry["trigger_mtime"] ?? 0)) {
      entry["status"] = "consumed";
      entry["delivered_at"] = tsToIso(mtime);
      notes.push(
        `${String(entry["stage"])} (${String(entry["task_id"])}) livraison retrouvee - consommee`,
      );
    }
  }
  return notes;
}

export type FoundItem = [Record<string, any>, string, string];

export function consumptionCycle(
  root: string,
  triggers: Triggers,
  found: FoundItem[],
  escalated: Set<string>,
  log: (message: string) => void = () => undefined,
): [FoundItem[], Record<string, string>] {
  const data = loadStateData(root);
  const consumed: Record<string, any> = data.consumed ?? {};
  data.consumed = consumed;
  const resume = join(root, ".opencode", "resume");
  const notes = refreshConsumption(data, resume);
  for (const note of notes) log(`État : ${note}`);
  if (notes.length > 0) saveStateData(root, data);

  const kept: FoundItem[] = [];
  const keys: Record<string, string> = {};
  for (const item of found) {
    const [stage, taskId] = item;
    const sid = String(stage["id"] ?? "");
    const triggerReport = String((stage["trigger"] ?? {})["report"] ?? "");
    let decision = "";
    if ((REWORK_STAGES as readonly string[]).includes(sid)) {
      const plan = triggers["plan.txt"] ?? {};
      decision = decisionFingerprint({
        task_id: plan["task_id"],
        nexts: plan["nexts"] ?? [],
        replay: plan["replay"] ?? [],
      });
    }
    const content = triggerReport
      ? meaningfulHash(join(resume, triggerReport))
      : null;
    const ckey = consumptionKey(taskId, sid, triggerReport, content, decision);
    const entry = consumed[ckey];
    if (entry && typeof entry === "object") {
      if (entry["status"] === "consumed") continue;
      if (Number(entry["attempts"] ?? 0) >= MAX_CONSUMPTION_ATTEMPTS) {
        if (!escalated.has(ckey)) {
          escalated.add(ckey);
          log(
            `État : ${sid} (${taskId}) ${MAX_CONSUMPTION_ATTEMPTS} tentatives sans livraison - escalade humaine`,
          );
        }
        continue;
      }
    }
    kept.push(item);
    keys[`${sid}:${taskId}`] = ckey;
  }
  return [kept, keys];
}

export function recordConsumption(
  root: string,
  keys: Record<string, string>,
  todo: Array<[string, Record<string, any>, string, string]>,
  doneKeys: Set<string>,
  triggers: Triggers,
): void {
  if (Object.keys(keys).length === 0) return;
  const data = loadStateData(root);
  const consumed: Record<string, any> = (data.consumed ??= {});
  for (const [key, stage, taskId] of todo) {
    const ckey = keys[`${String(stage["id"])}:${taskId}`];
    if (!ckey) continue;
    const trigger = String((stage["trigger"] ?? {})["report"] ?? "");
    const entry = (consumed[ckey] ??= {
      stage: stage["id"],
      task_id: taskId,
      trigger,
      trigger_mtime: Number((triggers[trigger] ?? {})["mtime"] ?? 0),
      report: ROLE_REPORT[String(stage["agent"] ?? "")] ?? "",
      attempts: 0,
    });
    entry["attempts"] = Number(entry["attempts"] ?? 0) + 1;
    entry["at"] = nowIso();
    if (doneKeys.has(key)) {
      entry["status"] = "consumed";
      entry["delivered_at"] = nowIso();
    } else {
      entry["status"] = "attempted";
    }
  }
  saveStateData(root, data);
}

export function reportDelivered(path: string, taskId: string, sinceSec: number): boolean {
  const data = parseReportFull(path);
  if (data.task_id !== taskId || !data.status || !data.completed_at) return false;
  return (data.mtime ?? 0) > sinceSec;
}

export function archivedTaskIds(projectRoot: string): Set<string> {
  const ids = new Set<string>();
  const features = join(projectRoot, ".opencode", "features");
  if (!existsSync(features)) return ids;
  for (const name of readdirSync(features).filter((f) => f.endsWith(".md"))) {
    let text: string;
    try {
      text = readFileSync(join(features, name), "utf-8");
    } catch {
      continue;
    }
    const m =
      text.match(/^task_id\s*:\s*(\S+)/m) ?? text.match(/^#\s+(\S+)/m);
    if (m) ids.add(m[1]);
  }
  return ids;
}

export function trackReprise(
  root: string,
  triggers: Triggers,
): Record<string, any> {
  const plan = triggers["plan.txt"] ?? {};
  const repriseId = String(plan["reprise"] ?? "").trim();
  if (!repriseId) return {};
  const fingerprint = decisionFingerprint({
    task_id: plan["task_id"],
    nexts: plan["nexts"] ?? [],
    replay: plan["replay"] ?? [],
  });
  const state = loadRepriseState(root);
  const archived = archivedTaskIds(root);
  for (const item of Object.values(state)) {
    if (
      item &&
      typeof item === "object" &&
      archived.has(String((item as any)["task_id"])) &&
      (item as any)["status"] !== "done"
    ) {
      (item as any)["status"] = "done";
      (item as any)["archived"] = true;
    }
  }
  let entry = state[repriseId];
  if (!entry || typeof entry !== "object" || entry["fingerprint"] !== fingerprint) {
    entry = {
      id: repriseId,
      fingerprint,
      task_id: plan["task_id"] ?? null,
      status: "pending",
      decision_at: tsToIso(Number(plan["mtime"] ?? 0)),
      observed_at: nowIso(),
      agents: [...((plan["nexts"] as string[] | undefined) ?? [])],
      controls: [...((plan["replay"] as string[] | undefined) ?? [])],
      attempts: [],
      delivered: {},
    };
    state[repriseId] = entry;
  }
  entry["id"] = repriseId;
  entry["plan_completed_at"] =
    (plan["completed_at"] as string | undefined) || entry["plan_completed_at"] || "";
  const taskId = entry["task_id"] as string;
  const decisionTs = isoToTs(entry["decision_at"]);
  const resume = join(root, ".opencode", "resume");

  const expected: Array<[string, string, string]> = [
    ...(((entry["agents"] as string[] | undefined) ?? []) as string[]).map(
      (name) => [name, ROLE_REPORT[name] ?? "", name] as [string, string, string],
    ),
    ...(((entry["controls"] as string[] | undefined) ?? []) as string[]).map(
      (name) =>
        [name, REPLAY_REPORTS[name] ?? "", CONTROL_AGENTS[name] ?? ""] as [string, string, string],
    ),
  ];
  const delivered: Record<string, unknown> = {};
  for (const [name, report, agent] of expected) {
    if (!report) continue;
    const path = join(resume, report);
    const data = parseReportFull(path);
    if (reportDelivered(path, taskId, decisionTs)) {
      delivered[name] = {
        report,
        agent: agent || name,
        completed_at: data.completed_at || "",
        status: data.status || "",
      };
    }
  }
  if (Object.keys(delivered).length > 0) {
    entry["delivered"] = { ...((entry["delivered"] as object) ?? {}), ...delivered };
  }

  const verdictMtime = Math.max(
    0,
    ...[...new Set(Object.values(REPLAY_REPORTS))]
      .filter((rep) => String(triggers[rep]?.["task_id"] ?? "") === String(taskId))
      .map((rep) => Number(triggers[rep]?.["mtime"] ?? 0)),
  );
  if (verdictMtime > decisionTs) {
    entry["status"] = "done";
    entry["superseded"] = true;
  }
  const controlsState = (plan["controls"] ?? {}) as Record<string, string>;
  const entryControls = (entry["controls"] as string[] | undefined) ?? [];
  if (
    entryControls.length > 0 &&
    entryControls.every((name) => String(controlsState[name] ?? "").toUpperCase() === "OK")
  ) {
    entry["status"] = "done";
    entry["accepted"] = true;
  }
  if (
    entry["status"] === "pending" &&
    expected.length > 0 &&
    Object.keys(delivered).length === expected.length
  ) {
    entry["status"] = "done";
  }
  entry["phase"] =
    entry["status"] === "done"
      ? "clos"
      : ((entry["agents"] as unknown[] | undefined)?.length ? "correction" : "rejeu");
  state[repriseId] = entry;
  saveRepriseState(root, state);
  return entry;
}

export function recordRepriseAttempt(
  root: string,
  repriseId: string,
  agent: string,
  outcome: string,
): void {
  if (!repriseId) return;
  const state = loadRepriseState(root);
  const entry = state[repriseId];
  if (!entry || typeof entry !== "object") return;
  let attempts = Array.isArray(entry["attempts"]) ? entry["attempts"] : [];
  attempts.push({ agent, launched_at: nowIso(), outcome });
  entry["attempts"] = attempts.slice(-20);
  saveRepriseState(root, state);
}

export function validateRepriseState(root: string): string[] {
  const notes: string[] = [];
  const state = loadRepriseState(root);
  for (const repriseId of Object.keys(state).sort()) {
    const entry = state[repriseId];
    if (!entry || typeof entry !== "object") {
      notes.push(`reprise ${repriseId} : entree invalide`);
      continue;
    }
    const decision = isoToTs(entry["decision_at"]);
    if (!decision) notes.push(`reprise ${repriseId} : decision_at absent ou non ISO`);
    const observed = isoToTs(entry["observed_at"]);
    if (!observed) notes.push(`reprise ${repriseId} : observed_at absent ou non ISO`);
    const planDone = isoToTs(entry["plan_completed_at"]);
    if (planDone && observed && observed + 1 < planDone) {
      notes.push(`reprise ${repriseId} : observed_at anterieur a plan_completed_at`);
    }
    const delivered = (entry["delivered"] ?? {}) as Record<string, unknown>;
    for (const [name, info] of Object.entries(delivered)) {
      if (!info || typeof info !== "object") {
        notes.push(`reprise ${repriseId} : delivered[${name}] invalide`);
        continue;
      }
      const rec = info as Record<string, unknown>;
      const done = isoToTs(rec["completed_at"]);
      if (!done) {
        notes.push(`reprise ${repriseId} : delivered[${name}] sans completed_at ISO`);
      } else if (decision && done <= decision) {
        notes.push(
          `reprise ${repriseId} : delivered[${name}] non posterieur a decision_at`,
        );
      }
      const launched = ((entry["attempts"] as any[] | undefined) ?? [])
        .filter((a) => a && typeof a === "object" && a["agent"] === rec["agent"])
        .map((a) => isoToTs(a["launched_at"]))
        .filter((ts) => ts > 0);
      if (done && launched.length > 0 && Math.max(...launched) > done) {
        notes.push(
          `reprise ${repriseId} : lancement posterieur a delivered[${name}]`,
        );
      }
    }
    const attempts = (entry["attempts"] as unknown[] | undefined) ?? [];
    for (const attempt of attempts) {
      if (!attempt || typeof attempt !== "object") {
        notes.push(`reprise ${repriseId} : tentative invalide`);
        continue;
      }
      const rec = attempt as Record<string, unknown>;
      if (!(OUTCOME_VALUES as readonly string[]).includes(String(rec["outcome"]))) {
        notes.push(
          `reprise ${repriseId} : outcome \`${String(rec["outcome"])}\` inconnu`,
        );
      }
      if (!isoToTs(rec["launched_at"])) {
        notes.push(`reprise ${repriseId} : launched_at absent ou non ISO`);
      }
    }
  }
  return notes;
}

/* ------------------------------------------------------------------ */
/* Conditions, déclencheurs, éligibilité, rejeu */
/* ------------------------------------------------------------------ */

export const CONDITION_KEYS: Record<string, string> = {
  security_required: "security_audit_required_by_default",
  visual_qa_required: "visual_qa_required",
};

export function readConditions(projectRoot: string): Record<string, boolean> {
  const conditions: Record<string, boolean> = {
    security_required: false,
    visual_qa_required: false,
    design_required: false,
    frontend_qa_required: false,
    frontend_qa_avant_backend: false,
  };
  let text = "";
  try {
    text = readFileSync(join(projectRoot, ".opencode", "sayrhazi.yaml"), "utf-8");
  } catch {
    text = "";
  }
  if (text) {
    for (const [condition, key] of Object.entries(CONDITION_KEYS)) {
      const m = text.match(new RegExp(`^\\s*${key}\\s*:\\s*(\\S+)`, "im"));
      if (m && m[1].trim().toLowerCase() === "true") conditions[condition] = true;
    }
  }
  let planText: string;
  try {
    planText = readFileSync(join(projectRoot, ".opencode", "resume", "plan.txt"), "utf-8");
  } catch {
    return conditions;
  }
  const modeMatch = planText.match(/^\s*frontend_qa\s*:\s*(\S+)/im);
  const mode = modeMatch ? modeMatch[1].trim().replace(/^["']|["']$/g, "").toLowerCase() : "";
  if (mode === "avant_backend" || mode === "apres_integration") {
    conditions["frontend_qa_required"] = true;
  }
  if (mode === "avant_backend") conditions["frontend_qa_avant_backend"] = true;

  const required = reportFlowList(planText, "controls_required");
  const declared = reportMap(planText, "controls");
  if (required.length > 0) {
    conditions["security_required"] = required.includes("security");
    conditions["visual_qa_required"] = required.includes("visual_qa");
  } else if (Object.keys(declared).length > 0) {
    for (const [condition, name] of [
      ["security_required", "security"],
      ["visual_qa_required", "visual_qa"],
    ] as const) {
      if (name in declared) {
        conditions[condition] = declared[name].trim().toUpperCase() !== "NON REQUIS";
      }
    }
  }
  return conditions;
}

export function pruneStaleTriggers(triggers: Triggers, projectRoot: string): string[] {
  const notes: string[] = [];
  const active = triggers["plan.txt"]?.["task_id"];
  const archived = archivedTaskIds(projectRoot);
  for (const name of Object.keys(triggers).sort()) {
    if (name === "plan.txt") continue;
    const taskId = triggers[name]?.["task_id"];
    if (taskId && archived.size > 0 && archived.has(String(taskId))) {
      notes.push(`${name} ignore (tache archivee ${String(taskId)})`);
      delete triggers[name];
    } else if (active && taskId && String(taskId) !== String(active)) {
      notes.push(`${name} ignore (tache perimee ${String(taskId)} != ${String(active)})`);
      delete triggers[name];
    }
  }
  return notes;
}

export function outputCovers(
  outputFile: string,
  taskId: string,
  triggerMtimeSec: number,
): boolean {
  if (!existsSync(outputFile)) return false;
  try {
    const text = readFileSync(outputFile, "utf-8");
    const mtime = statSync(outputFile).mtimeMs / 1000;
    return text.includes(taskId) && mtime >= triggerMtimeSec;
  } catch {
    return false;
  }
}

export function fullstackSectionStatus(path: string, section: string): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
  let current: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.trim().match(SECTION_HEADER_RE);
    if (m) {
      current = m[1];
      continue;
    }
    if (current === section) {
      const mm = raw.match(/^\s*stage_status\s*:\s*(\S.*)$/i);
      if (mm) return mm[1].trim().replace(/^["']|["']$/g, "");
    }
  }
  return null;
}

export interface EligibleOptions {
  fullstackSections?: Record<string, string | null> | null;
  invalidate?: ReadonlySet<string> | null;
  reprise?: Record<string, any> | null;
}

export function eligibleTransitions(
  config: { stages?: unknown } | null | undefined,
  triggers: Triggers,
  conditions: Record<string, boolean>,
  outputs: Outputs,
  opts: EligibleOptions = {},
): FoundItem[] {
  const eligible: FoundItem[] = [];
  const invalidate = new Set<string>(opts.invalidate ?? []);
  const stages = config && typeof config === "object" ? config["stages"] : null;
  if (!Array.isArray(stages)) return eligible;
  const fullstackSections = opts.fullstackSections ?? null;
  const reprise = opts.reprise ?? null;

  for (const stageRaw of stages) {
    if (!stageRaw || typeof stageRaw !== "object" || Array.isArray(stageRaw)) continue;
    const stage = stageRaw as Record<string, any>;
    if (!stage["auto"]) continue;
    const sid = String(stage["id"] ?? "?");
    const trigger = (stage["trigger"] ?? {}) as Record<string, unknown>;
    const report = trigger["report"] as string | undefined;
    const status = trigger["status"] as string | undefined;
    const current = report ? triggers[report] : undefined;
    if (!current) continue;
    const taskId = current["task_id"];
    if (!taskId) continue;
    const declared = String(status ?? "").trim().toUpperCase();
    const actual = current["status"] ?? null;
    const legacyOk =
      report === "frontend.txt" &&
      (LEGACY_FRONTEND_STATUSES[declared] ?? []).includes(String(actual ?? ""));
    if (actual !== declared && !legacyOk) continue;

    const condition = stage["condition"] as string | undefined;
    if (condition && !conditions[condition]) continue;

    if (report === "backend.txt" && (CONTROL_SEQUENCE as readonly string[]).includes(sid)) {
      let ready = true;
      const idx = (CONTROL_SEQUENCE as readonly string[]).indexOf(sid);
      for (const previous of CONTROL_SEQUENCE.slice(0, idx)) {
        if (previous === "security" && !conditions["security_required"]) continue;
        const prev = triggers[`${previous}.txt`] ?? {};
        if (
          !(
            prev["task_id"] === taskId &&
            (ACCEPTED_VERDICTS as readonly string[]).includes(String(prev["status"] ?? ""))
          )
        ) {
          ready = false;
          break;
        }
      }
      if (!ready) continue;
    }

    if ((REWORK_STAGES as readonly string[]).includes(sid)) {
      const plan = triggers["plan.txt"] ?? {};
      let targets: string[];
      if (reprise) {
        if (reprise["status"] === "pending") {
          targets = [...(((reprise["agents"] as string[] | undefined) ?? []) as string[])];
          if (targets.length === 0) continue;
        } else if (reprise["superseded"]) {
          targets = ["architect"];
        } else {
          continue;
        }
      } else {
        const fresh = Number(plan["mtime"] ?? 0) > Number(current["mtime"] ?? 0);
        targets = fresh ? [...(((plan["nexts"] as string[] | undefined) ?? []) as string[])] : [];
        if (fresh && targets.length === 0) continue;
        if (targets.length === 0) targets = ["architect"];
      }
      for (const target of targets) {
        const routed = { ...stage, agent: target };
        if (target === "architect" && sid === "rework_qa") {
          const triage = triggers["rework-qa.txt"];
          if (
            triage &&
            triage["task_id"] === taskId &&
            Number(triage["mtime"] ?? 0) >= Number(current["mtime"] ?? 0)
          ) {
            continue;
          }
        }
        if (target !== "architect") {
          const output = ROLE_REPORT[target] ?? "";
          if (!output) continue;
          const out = outputs[output];
          const decidedAt =
            isoToTs(reprise?.["decision_at"]) || Number(plan["mtime"] ?? 0);
          if (out && out["task_id"] === taskId && (out["mtime"] ?? 0) >= decidedAt) {
            continue;
          }
        }
        eligible.push([routed, taskId, `${sid} prêt (${taskId}) -> ${target}`]);
      }
      continue;
    }

    const agent = stage["agent"] as string | undefined;
    const outputReport = ROLE_REPORT[agent ?? ""] ?? "";
    if (!outputReport) continue;

    if (
      outputReport === "fullstack.txt" &&
      (agent === "backend" || agent === "build-back")
    ) {
      if (!fullstackSections || fullstackSections["frontend"] !== "TERMINÉ") continue;
    }

    if (
      (agent === "backend" || agent === "build-back") &&
      conditions["frontend_qa_avant_backend"]
    ) {
      const qa = triggers["qa.txt"] ?? {};
      const qaOk =
        qa["task_id"] === taskId &&
        (qa["status"] === "VALIDÉ" || qa["status"] === "VALIDÉ AVEC RÉSERVES");
      if (!qaOk) continue;
    }

    if (!invalidate.has(sid)) {
      const out = outputs[outputReport];
      if (
        out &&
        out["task_id"] === taskId &&
        (out["mtime"] ?? 0) >= Number(current["mtime"] ?? 0)
      ) {
        continue;
      }
    }
    eligible.push([stage, taskId, `${sid} prêt (${taskId})`]);
  }
  return eligible;
}

export function replayInvalidation(
  triggers: Triggers,
  outputs: Outputs,
  reprise?: Record<string, any> | null,
): Set<string> {
  const plan = triggers["plan.txt"] ?? {};
  if (reprise) {
    if (reprise["status"] !== "pending") return new Set();
    const taskId = reprise["task_id"] as string;
    const decidedAt = isoToTs(reprise["decision_at"]);
    for (const agent of (reprise["agents"] as string[] | undefined) ?? []) {
      const out = outputs[ROLE_REPORT[String(agent)] ?? ""] ?? {};
      if (out["task_id"] !== taskId || Number(out["mtime"] ?? 0) <= decidedAt) {
        return new Set();
      }
    }
    const invalid = new Set<string>();
    for (const control of (reprise["controls"] as string[] | undefined) ?? []) {
      const report = REPLAY_REPORTS[String(control)] ?? "";
      if (!report) continue;
      const out = outputs[report] ?? {};
      if (out["task_id"] !== taskId || Number(out["mtime"] ?? 0) <= decidedAt) {
        invalid.add(REPLAY_STAGES[String(control)] ?? String(control));
      }
    }
    return invalid;
  }

  const replay = new Set<string>(((plan["replay"] as string[] | undefined) ?? []).map(String));
  const planMtime = Number(plan["mtime"] ?? 0);
  if (replay.size === 0 || !planMtime) return new Set();
  const taskId = plan["task_id"] as string;
  const verdictMtime = Math.max(
    0,
    ...[...new Set(Object.values(REPLAY_REPORTS))]
      .filter((rep) => String(triggers[rep]?.["task_id"] ?? "") === String(taskId))
      .map((rep) => Number(triggers[rep]?.["mtime"] ?? 0)),
  );
  if (planMtime <= verdictMtime) return new Set();
  for (const name of (plan["nexts"] as string[] | undefined) ?? []) {
    const report = ROLE_REPORT[String(name)] ?? "";
    if (Number((outputs[report] ?? {})["mtime"] ?? 0) < planMtime) return new Set();
  }
  const invalid = new Set<string>();
  for (const control of replay) {
    const report = REPLAY_REPORTS[control] ?? "";
    if (!report) continue;
    if (Number((outputs[report] ?? {})["mtime"] ?? 0) < planMtime) {
      invalid.add(REPLAY_STAGES[control] ?? control);
    }
  }
  return invalid;
}

export function watchedReports(usable: Array<Record<string, any>>): string[] {
  const names: string[] = [];
  for (const stage of usable) {
    const report = (stage["trigger"] ?? {})["report"] as string | undefined;
    if (report && !names.includes(report)) names.push(report);
  }
  if (names.includes("backend.txt") && !names.includes("fullstack.txt")) {
    names.push("fullstack.txt");
  }
  if (names.includes("frontend.txt") && !names.includes("qa.txt")) {
    names.push("qa.txt");
  }
  // La décision de triage rework_qa vit dans rework-qa.txt : la surveiller
  // permet de ne pas relancer l'architecte quand elle est déjà produite
  // pour le verdict QA courant (run interrompu avant consommation).
  if (usable.some((s) => s["id"] === "rework_qa") && !names.includes("rework-qa.txt")) {
    names.push("rework-qa.txt");
  }
  if (!names.includes("plan.txt")) names.push("plan.txt");
  return names.sort();
}

export function fullstackComplete(path: string): { task_id: string; status: string; mtime: number } | null {
  let text: string;
  let mtime: number;
  try {
    text = readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
    mtime = statSync(path).mtimeMs / 1000;
  } catch {
    return null;
  }
  const task = text.match(TASK_RE);
  if (!task) return null;
  const statuses: Record<string, string> = {};
  let current: string | null = null;
  let headAgent = "";
  let headStage = "";
  for (const raw of text.split(/\r?\n/)) {
    const header = raw.trim().match(SECTION_HEADER_RE);
    if (header) {
      current = header[1];
      continue;
    }
    if (current === null) {
      if (!headAgent) {
        const ma = raw.match(/^\s*agent\s*:\s*(\S+)\s*$/i);
        if (ma) headAgent = ma[1].trim().replace(/^["']|["']$/g, "").toLowerCase();
      }
      if (!headStage) {
        const ms = raw.match(/^\s*(?:stage_status|status)\s*:\s*(\S.*)$/i);
        if (ms) headStage = ms[1].trim().replace(/^["']|["']$/g, "").toUpperCase();
      }
      continue;
    }
    if (!(current in statuses)) {
      const mm = raw.match(/^\s*stage_status\s*:\s*(\S.*)$/i);
      if (mm) statuses[current] = mm[1].trim().replace(/^["']|["']$/g, "").toUpperCase();
    }
  }
  if (
    !("frontend" in statuses) &&
    headStage === "TERMINÉ" &&
    ["build-front", "frontend", "designer"].includes(headAgent)
  ) {
    statuses["frontend"] = "TERMINÉ";
  }
  if (statuses["frontend"] === "TERMINÉ" && statuses["backend"] === "TERMINÉ") {
    return { task_id: task[1].trim(), status: "TERMINÉ", mtime };
  }
  return null;
}

export function fullstackFrontendDone(
  path: string,
): { task_id: string; status: string; mtime: number; checklist: Record<string, string> } | null {
  let text: string;
  let mtime: number;
  try {
    text = readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
    mtime = statSync(path).mtimeMs / 1000;
  } catch {
    return null;
  }
  const task = text.match(TASK_RE);
  if (!task) return null;
  let current: string | null = null;
  let done = false;
  const sectionLines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const header = raw.trim().match(SECTION_HEADER_RE);
    if (header) {
      current = header[1];
      continue;
    }
    if (current === "frontend") {
      sectionLines.push(raw);
      const mm = raw.match(/^\s*stage_status\s*:\s*(\S.*)$/i);
      if (mm && mm[1].trim().replace(/^["']|["']$/g, "").toUpperCase() === "TERMINÉ") {
        done = true;
      }
    }
  }
  if (!done) return null;
  return {
    task_id: task[1].trim(),
    status: "TERMINÉ",
    mtime,
    checklist: reportChecklist(sectionLines.join("\n")),
  };
}

export function checklistBlocks(
  projectRoot: string,
  declared: Record<string, string>,
  stageStatus: string,
): string[] {
  if (!declared || Object.keys(declared).length === 0) return [];
  if (String(stageStatus ?? "").trim().toUpperCase() !== "TERMINÉ") return [];
  const opencode = join(projectRoot, ".opencode");
  const [catalog] = loadCatalog(join(opencode, "skills"));
  if (Object.keys(catalog).length === 0) return [];
  const cfgPath = join(opencode, "sayrhazi.yaml");
  const cfgText = existsSync(cfgPath) ? readFileSync(cfgPath, "utf-8") : "";
  const planFile = join(opencode, "resume", "plan.txt");
  const planIds = existsSync(planFile)
    ? planSkills(readFileSync(planFile, "utf-8"))
    : [];
  const [active] = resolveSkills(catalog, configFromText(cfgText), planIds, "build-front");
  return checklistItems(active)
    .filter((item) => item.required && declared[item.id] === "KO")
    .map((item) => item.id);
}

export function buildSnapshot(
  resumeDirPath: string,
  watched: string[],
  root?: string | null,
): [Triggers, Outputs] {
  const triggers: Triggers = {};
  const outputs: Outputs = {};
  for (const name of watched) {
    const path = join(resumeDirPath, name);
    const parsed = parseReportFull(path);
    if (parsed.task_id === null) continue;
    let status = parsed.status;
    if (root && name === "frontend.txt" && checklistBlocks(root, parsed.checklist, status ?? "")) {
      status = "BLOQUÉ";
    }
    triggers[name] = {
      task_id: parsed.task_id,
      status,
      mtime: parsed.mtime ?? 0,
      next: parsed.next,
      nexts: parsed.nexts,
      replay: parsed.replay,
      reprise: parsed.reprise,
      controls: parsed.controls,
      completed_at: parsed.completed_at,
      hash: fileHash(path),
    };
  }
  const complete = fullstackComplete(join(resumeDirPath, "fullstack.txt"));
  if (complete !== null) {
    const current = triggers["backend.txt"];
    if (!current || Number(current["mtime"] ?? 0) <= complete.mtime) {
      triggers["backend.txt"] = {
        task_id: complete.task_id,
        status: complete.status,
        mtime: complete.mtime,
        next: "",
        nexts: [],
        replay: [],
        hash: fileHash(join(resumeDirPath, "fullstack.txt")),
      };
    }
  }
  const frontDone = fullstackFrontendDone(join(resumeDirPath, "fullstack.txt"));
  if (frontDone !== null) {
    let status: string | null = frontDone.status;
    if (root && checklistBlocks(root, frontDone.checklist, status)) {
      status = "BLOQUÉ";
    }
    const current = triggers["frontend.txt"];
    if (!current || Number(current["mtime"] ?? 0) <= frontDone.mtime) {
      triggers["frontend.txt"] = {
        task_id: frontDone.task_id,
        status,
        mtime: frontDone.mtime,
        next: "",
        nexts: [],
        replay: [],
        hash: fileHash(join(resumeDirPath, "fullstack.txt")),
      };
    }
  }
  for (const name of Object.values(ROLE_REPORT)) {
    const path = join(resumeDirPath, name);
    if (!existsSync(path)) continue;
    const [taskId, , mtime] = parseReportFile(path);
    if (taskId !== null) {
      outputs[name] = { task_id: taskId, mtime: mtime ?? 0 };
    }
  }
  return [triggers, outputs];
}

export function selectAutoStages(
  config: Record<string, any> | null | undefined,
): [Array<Record<string, any>>, string[]] {
  const notes: string[] = [];
  const usable: Array<Record<string, any>> = [];
  const stages = config && typeof config === "object" ? config["stages"] : null;
  if (!Array.isArray(stages) || stages.length === 0) {
    return [usable, ["stages: liste non vide requise"]];
  }
  const knownReports = new Set(Object.values(ROLE_REPORT));
  stages.forEach((stageRaw, i) => {
    const where = `stages[${i}]`;
    if (!stageRaw || typeof stageRaw !== "object" || Array.isArray(stageRaw)) {
      notes.push(`${where} ignorée (id absent)`);
      return;
    }
    const stage = stageRaw as Record<string, any>;
    if (!stage["id"]) {
      notes.push(`${where} ignorée (id absent)`);
      return;
    }
    if (!(String(stage["agent"]) in ROLE_AGENT_FILE)) {
      notes.push(`${where} ignorée (agent \`${String(stage["agent"])}\` inconnu)`);
      return;
    }
    if (!stage["auto"]) return;
    const trigger = (stage["trigger"] ?? {}) as Record<string, unknown>;
    if (!knownReports.has(String(trigger["report"] ?? ""))) {
      notes.push(
        `${where} ignorée (trigger.report \`${String(trigger["report"])}\` inconnu)`,
      );
      return;
    }
    if (!trigger["status"]) {
      notes.push(`${where} ignorée (trigger.status absent)`);
      return;
    }
    usable.push(structuredClone(stage) as Record<string, any>);
  });
  rerouteWithoutBackend(usable);
  return [usable, notes];
}

function rerouteWithoutBackend(usable: Array<Record<string, any>>): void {
  const frontReport = ROLE_REPORT["build-front"] ?? "frontend.txt";
  const frontStatus = ROLE_STATUS_OK["build-front"]?.[0] ?? "TERMINÉ";
  const hasFrontDesign = usable.some(
    (s) =>
      s["agent"] === "build-front" &&
      s["auto"] &&
      ((s["trigger"] ?? {})["report"] === "plan.txt"),
  );
  if (!hasFrontDesign) return;
  for (const stage of usable) {
    const trig = stage["trigger"] as Record<string, unknown> | undefined;
    if (trig && typeof trig === "object" && trig["report"] === "backend.txt") {
      trig["report"] = frontReport;
      trig["status"] = frontStatus;
    }
  }
}

/** Classe une réponse d'erreur d'opencode : quota | network | other. */
export function classifyFailure(result: { stdout: string; stderr: string }): string {
  const text = `${result.stdout ?? ""} ${result.stderr ?? ""}`.toLowerCase();
  if (
    ["rate limit", "quota", "429", "resource_exhausted", "insufficient_quota"].some((m) =>
      text.includes(m),
    )
  ) {
    return "quota";
  }
  if (
    ["timed out", "timeout", "econn", "enotfound", "unreachable", "network"].some((m) =>
      text.includes(m),
    )
  ) {
    return "network";
  }
  return "other";
}

export function maxParallelAgents(config: Record<string, any> | null | undefined): number {
  try {
    const value = (config ?? {})["workflow"]?.["max_parallel_agents"] ?? 3;
    if (typeof value === "boolean" || typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      return 3;
    }
    return value;
  } catch {
    return 3;
  }
}
