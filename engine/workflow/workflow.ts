// Workflow Sayrhazi — parsing tolérant et validation de workflow.yaml.
// Port TypeScript fidèle de (mêmes messages).
// Référence normative : core/workflow/workflow.yaml.
import {
  ROLES,
  ROLE_STATUSES,
  normalizeStatus,
  type ReportData,
} from "../reports/report.js";

export const REPORT_PRODUCERS: Record<string, string> = {
  "plan.txt": "architect",
  "frontend.txt": "build-front",
  "backend.txt": "build-back",
  "review.txt": "reviewer",
  "security.txt": "security",
  "qa.txt": "qa",
};

export const KNOWN_CONDITIONS = [
  "security_required",
  "visual_qa_required",
  "design_required",
  "frontend_qa_required",
  "frontend_qa_avant_backend",
] as const;

export class WorkflowError extends Error {}

interface Item {
  lineno: number;
  indent: number;
  content: string;
}

interface Cursor {
  pos: number;
}

function stripComment(line: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === "#" && out.length > 0 && (out[out.length - 1] === " " || out[out.length - 1] === "\t")) {
      break;
    } else {
      out += ch;
    }
  }
  return out.trimEnd();
}

function coerce(value: string): unknown {
  const text = value.trim();
  if (
    text.length >= 2 &&
    text[0] === text[text.length - 1] &&
    (text[0] === "'" || text[0] === '"')
  ) {
    return text.slice(1, -1);
  }
  const low = text.toLowerCase();
  if (low === "true") return true;
  if (low === "false") return false;
  if (low === "null" || low === "~") return null;
  if (text.startsWith("[") && text.endsWith("]")) {
    const inner = text.slice(1, -1).trim();
    return inner ? inner.split(",").map((p) => coerce(p)) : [];
  }
  if (/^[+-]?\d+$/.test(text)) {
    const n = Number.parseInt(text, 10);
    if (Number.isFinite(n)) return n;
  }
  if (/^[+-]?(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?$/.test(text)) {
    const f = Number(text);
    if (Number.isFinite(f)) return f;
  }
  return text;
}

function parseBlock(items: Item[], cursor: Cursor, indent: number): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  while (cursor.pos < items.length) {
    const { lineno, indent: ind, content } = items[cursor.pos];
    if (ind < indent) break;
    if (ind > indent) {
      throw new WorkflowError(`ligne ${lineno} : indentation inattendue \`${content}\``);
    }
    if (content.startsWith("- ")) {
      throw new WorkflowError(`ligne ${lineno} : liste \`- \` inattendue (clef attendue)`);
    }
    const colon = content.indexOf(":");
    if (colon < 0) {
      throw new WorkflowError(`ligne ${lineno} : attendu \`cle: valeur\``);
    }
    const key = content.slice(0, colon).trim();
    const value = content.slice(colon + 1).trim();
    if (!key || key.includes(" ")) {
      throw new WorkflowError(`ligne ${lineno} : cle invalide \`${key}\``);
    }
    if (key in data) {
      throw new WorkflowError(`ligne ${lineno} : cle dupliquee \`${key}\``);
    }
    if (value === "") {
      const next = items[cursor.pos + 1];
      if (next && next.indent > indent) {
        cursor.pos += 1;
        data[key] = next.content.startsWith("- ")
          ? parseList(items, cursor, next.indent)
          : parseBlock(items, cursor, next.indent);
      } else {
        data[key] = null;
        cursor.pos += 1;
      }
    } else {
      data[key] = coerce(value);
      cursor.pos += 1;
    }
  }
  return data;
}

function parseList(items: Item[], cursor: Cursor, indent: number): unknown[] {
  const out: unknown[] = [];
  while (cursor.pos < items.length) {
    const { lineno, indent: ind, content } = items[cursor.pos];
    if (ind < indent || !content.startsWith("- ")) break;
    if (ind > indent) {
      throw new WorkflowError(`ligne ${lineno} : indentation inattendue \`${content}\``);
    }
    const rest = content.slice(2).trim();
    if (rest === "") {
      const next = items[cursor.pos + 1];
      if (next && next.indent > indent) {
        cursor.pos += 1;
        out.push(parseBlock(items, cursor, next.indent));
      } else {
        out.push(null);
        cursor.pos += 1;
      }
      continue;
    }
    const looksMapping =
      rest.includes(":") &&
      !rest.startsWith("[") &&
      !rest.startsWith("'") &&
      !rest.startsWith('"');
    if (looksMapping) {
      const colon = rest.indexOf(":");
      const key = rest.slice(0, colon).trim();
      const value = rest.slice(colon + 1).trim();
      if (!key || key.includes(" ")) {
        out.push(coerce(rest));
        cursor.pos += 1;
        continue;
      }
      const item: Record<string, unknown> = {};
      if (value === "") {
        const next = items[cursor.pos + 1];
        if (next && next.indent > indent) {
          cursor.pos += 1;
          item[key] = next.content.startsWith("- ")
            ? parseList(items, cursor, next.indent)
            : parseBlock(items, cursor, next.indent);
        } else {
          item[key] = null;
          cursor.pos += 1;
        }
      } else {
        item[key] = coerce(value);
        cursor.pos += 1;
      }
      if (
        cursor.pos < items.length &&
        items[cursor.pos].indent > indent &&
        !items[cursor.pos].content.startsWith("- ")
      ) {
        const subIndent = items[cursor.pos].indent;
        const sub = parseBlock(items, cursor, subIndent);
        for (const [k, v] of Object.entries(sub)) {
          if (k in item) {
            const prevLine = items[Math.max(0, cursor.pos - 1)]?.lineno ?? lineno;
            throw new WorkflowError(`ligne ${prevLine} : cle dupliquee \`${k}\``);
          }
          item[k] = v;
        }
      }
      out.push(item);
    } else {
      out.push(coerce(rest));
      cursor.pos += 1;
    }
  }
  return out;
}

export function parseWorkflow(text: string): [ReportData | null, string | null] {
  const items: Item[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const lineno = n + 1;
    const raw = lines[n];
    const head = raw.slice(0, raw.length - raw.trimStart().length);
    if (head.includes("\t")) {
      return [null, `ligne ${lineno} : tabulations interdites (espaces uniquement)`];
    }
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const stripped = stripComment(raw);
    if (!stripped.trim()) continue;
    const indent = stripped.length - stripped.trimStart().length;
    if (indent % 2) {
      return [null, `ligne ${lineno} : indentation impaire (${indent} espaces)`];
    }
    items.push({ lineno, indent, content: stripped.trim() });
  }
  if (items.length === 0) return [{}, null];
  try {
    const cursor: Cursor = { pos: 0 };
    const data = parseBlock(items, cursor, 0);
    if (cursor.pos !== items.length) {
      const bad = items[cursor.pos];
      return [null, `ligne ${bad.lineno} : contenu inattendu \`${bad.content}\``];
    }
    return [data as ReportData, null];
  } catch (err) {
    if (err instanceof WorkflowError) return [null, err.message];
    throw err;
  }
}

function pyList(values: readonly string[]): string {
  return `[${values.map((v) => `'${v}'`).join(", ")}]`;
}

function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "string") return `'${value}'`;
  return String(value);
}

export function validateWorkflow(data: unknown): string[] {
  const errors: string[] = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return ["racine : mapping attendu"];
  }
  const rootData = data as Record<string, unknown>;
  for (const key of Object.keys(rootData)) {
    if (key !== "workflow" && key !== "stages") {
      errors.push(`cle inattendue \`${key}\` (attendu : workflow, stages)`);
    }
  }
  const head = rootData["workflow"];
  if (!head || typeof head !== "object" || Array.isArray(head)) {
    errors.push("workflow: mapping requis (mode, auto_start, max_parallel_agents)");
  } else {
    const headRec = head as Record<string, unknown>;
    for (const key of Object.keys(headRec)) {
      if (!["mode", "auto_start", "max_parallel_agents"].includes(key)) {
        errors.push(`workflow : cle inattendue \`${key}\``);
      }
    }
    if (headRec["mode"] !== "supervised") {
      errors.push(
        `workflow.mode doit valoir \`supervised\` (reçu : ${pyRepr(headRec["mode"])})`,
      );
    }
    if (headRec["auto_start"] !== false) {
      errors.push("workflow.auto_start doit être false (mode supervisé initial)");
    }
    const mpa = headRec["max_parallel_agents"];
    if (typeof mpa !== "number" || !Number.isInteger(mpa) || mpa < 1) {
      errors.push(
        `workflow.max_parallel_agents doit être un entier >= 1 (reçu : ${pyRepr(mpa)})`,
      );
    }
  }
  const stages = rootData["stages"];
  if (!Array.isArray(stages) || stages.length === 0) {
    errors.push("stages: liste non vide requise");
    return errors;
  }
  const seen = new Set<string>();
  stages.forEach((stageRaw, i) => {
    const where = `stages[${i}]`;
    if (!stageRaw || typeof stageRaw !== "object" || Array.isArray(stageRaw)) {
      errors.push(`${where} : mapping attendu`);
      return;
    }
    const stage = stageRaw as Record<string, unknown>;
    const sid = stage["id"];
    if (typeof sid !== "string" || !sid) {
      errors.push(`${where} : id requis (chaîne non vide)`);
    } else if (seen.has(sid)) {
      errors.push(`${where} : id dupliqué \`${sid}\``);
    } else {
      seen.add(sid);
    }
    const agent = stage["agent"];
    if (typeof agent !== "string" || !(ROLES as readonly string[]).includes(agent)) {
      errors.push(
        `${where} : agent \`${String(agent)}\` inconnu (attendu : ${pyList(ROLES)})`,
      );
    }
    const condition = stage["condition"];
    if (
      condition !== undefined &&
      condition !== null &&
      !(KNOWN_CONDITIONS as readonly string[]).includes(String(condition))
    ) {
      errors.push(
        `${where} : condition \`${String(condition)}\` inconnue (attendu : ${pyList(KNOWN_CONDITIONS)})`,
      );
    }
    const trigger = stage["trigger"];
    if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) {
      errors.push(`${where} : trigger requis (report + status)`);
    } else {
      const trig = trigger as Record<string, unknown>;
      for (const key of Object.keys(trig)) {
        if (key !== "report" && key !== "status") {
          errors.push(`${where} : trigger : cle inattendue \`${key}\``);
        }
      }
      const report = trig["report"];
      const status = trig["status"];
      if (typeof report !== "string" || !(report in REPORT_PRODUCERS)) {
        errors.push(
          `${where} : trigger.report \`${String(report)}\` inconnu (attendu : ${pyList(Object.keys(REPORT_PRODUCERS))})`,
        );
      }
      if (typeof status !== "string" || !status) {
        errors.push(`${where} : trigger.status requis`);
      } else if (typeof report === "string" && report in REPORT_PRODUCERS) {
        const producer = REPORT_PRODUCERS[report];
        const allowed = ROLE_STATUSES[producer] ?? [];
        if (!allowed.includes(normalizeStatus(status))) {
          errors.push(
            `${where} : status \`${String(status)}\` non autorisé pour ${report} ` +
              `(rôle ${producer} : ${pyList(allowed)})`,
          );
        }
      }
    }
    const auto = stage["auto"] ?? false;
    if (typeof auto !== "boolean") {
      errors.push(`${where} : auto doit être booléen (reçu : ${pyRepr(auto)})`);
    }
    for (const key of Object.keys(stage)) {
      if (!["id", "agent", "condition", "trigger", "auto"].includes(key)) {
        errors.push(`${where} : cle inattendue \`${key}\``);
      }
    }
  });
  return errors;
}

/** Agents requis par la config : [étape, agent, état]. */
export function summarizeAgents(
  workflowData: unknown,
  conditions: Record<string, unknown>,
): Array<[string, string, string]> {
  const rows: Array<[string, string, string]> = [];
  const stages =
    workflowData && typeof workflowData === "object" && !Array.isArray(workflowData)
      ? (workflowData as Record<string, unknown>)["stages"]
      : [];
  if (!Array.isArray(stages)) return rows;
  for (const stageRaw of stages) {
    if (!stageRaw || typeof stageRaw !== "object" || Array.isArray(stageRaw)) continue;
    const stage = stageRaw as Record<string, unknown>;
    const sid = String(stage["id"] ?? "?");
    const agent = String(stage["agent"] ?? "?");
    if (!stage["auto"]) {
      rows.push([sid, agent, "manuel"]);
    } else if (!stage["condition"]) {
      rows.push([sid, agent, "requis"]);
    } else if (conditions[String(stage["condition"])]) {
      rows.push([sid, agent, "requis"]);
    } else {
      rows.push([sid, agent, `inactif (${String(stage["condition"])} à false)`]);
    }
  }
  return rows;
}
