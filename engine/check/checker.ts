// Validation sans dépendance externe d'une instance Sayrhazi.
// (mêmes messages et codes).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  loadSchema,
  parseSimpleYaml,
  validateAgainstSchema,
} from "../config/sayrhazi-config.js";
import { parseReport, validateReport, validateTask } from "../reports/report.js";
import { readFullstack, validateFullstack } from "../fullstack/fullstack.js";
import { loadState, validateState } from "../state/state.js";
import { parseWorkflow, validateWorkflow } from "../workflow/workflow.js";
import {
  checklistNotes,
  configFromText,
  loadCatalog,
  planSkills,
} from "../skills/registry.js";

export const REQUIRED_AGENTS = new Set([
  "ali.md",
  "bamse.md",
  "hadji.md",
  "hifadhui.md",
  "nasuya.md",
  "zawadi.md",
]);

export const REQUIRED_DIRS = ["agent", "resume", "history", "features"] as const;

export const REQUIRED_CONFIG_KEYS = [
  "workflow:",
  "  name: Sayrhazi",
  "project:",
  "  name:",
  "agents:",
  "  architect:",
  "  builder-front:",
  "  builder-back:",
  "  reviewer:",
  "  security:",
  "  qa:",
  "technical:",
  "commands:",
  "quality:",
] as const;

export interface CheckResult {
  code: number;
  lines: string[];
}

export function runChecker(projectArg: string, coreRoot: string): CheckResult {
  const lines: string[] = [];
  const installErrors: string[] = [];
  const configNotes: string[] = [];
  const fail = (msg: string, bucket: string[]) => bucket.push(msg);

  const root = resolve(projectArg);
  const opencode = join(root, ".opencode");
  const config = join(opencode, "sayrhazi.yaml");

  if (!existsSync(root)) fail(`Projet introuvable: ${root}`, installErrors);
  if (!existsSync(opencode)) fail("Dossier .opencode absent", installErrors);
  if (!existsSync(config)) {
    fail(".opencode/sayrhazi.yaml absent", installErrors);
  } else {
    const text = readFileSync(config, "utf-8");
    for (const key of REQUIRED_CONFIG_KEYS) {
      if (!text.includes(key)) {
        fail(`Cle de configuration absente: ${key}`, installErrors);
      }
    }
    const remaining = text
      .split(/\r?\n/)
      .map((line, i) => ({ n: i + 1, line: line.trim() }))
      .filter((x) => /(^|:\s*)A_COMPLETER\b/.test(x.line));
    if (remaining.length > 0) {
      fail(
        `Configuration incomplete : ${remaining.length} valeur(s) A_COMPLETER restante(s).`,
        configNotes,
      );
      for (const r of remaining) fail(`  sayrhazi.yaml:${r.n}: ${r.line}`, configNotes);
    }
    if (/^\s*name:\s*$/m.test(text)) {
      fail("project.name est vide", configNotes);
    }
    const [schema, schemaErr] = loadSchema(coreRoot);
    if (schemaErr) {
      fail(schemaErr, installErrors);
    } else if (schema) {
      const [data, parseErr] = parseSimpleYaml(text);
      if (parseErr) {
        fail(`sayrhazi.yaml illisible : ${parseErr}`, installErrors);
      } else if (data) {
        for (const violation of validateAgainstSchema(data, schema)) {
          if (violation.includes("cle requise manquante")) continue;
          if (violation.includes("A_COMPLETER")) {
            fail(`schema : ${violation}`, configNotes);
          } else {
            fail(`schema : ${violation}`, installErrors);
          }
        }
      }
    }
  }

  const agentDir = join(opencode, "agent");
  if (!existsSync(agentDir)) {
    fail("Dossier .opencode/agent absent", installErrors);
  } else {
    const actual = new Set(readdirSync(agentDir).filter((f) => f.endsWith(".md")));
    for (const missing of [...REQUIRED_AGENTS].filter((a) => !actual.has(a)).sort()) {
      fail(`Agent absent: ${missing}`, installErrors);
    }
  }

  for (const directory of REQUIRED_DIRS) {
    if (!existsSync(join(opencode, directory))) {
      fail(`Dossier .opencode/${directory} absent`, installErrors);
    }
  }

  if (!existsSync(join(root, "AGENTS.md"))) {
    fail("AGENTS.md absent a la racine du projet", installErrors);
  }

 // État : informatif seulement.
  const stateNotes: string[] = [];
  const stateDirPath = join(opencode, "state");
  if (!existsSync(stateDirPath)) {
    stateNotes.push(
      "dossier .opencode/state absent (lance `update sayrhazi` pour le créer)",
    );
  } else {
    let current: ReturnType<typeof loadState> = null;
    try {
      current = loadState(root);
    } catch (exc) {
      stateNotes.push(
        `état illisible : ${exc instanceof Error ? exc.message : String(exc)}`,
      );
    }
    if (current !== null) {
      for (const v of validateState(current)) stateNotes.push(`état : ${v}`);
    }
  }

 // Workflow : informatif seulement.
  const workflowNotes: string[] = [];
  const workflowFile = join(opencode, "workflow.yaml");
  if (!existsSync(workflowFile)) {
    workflowNotes.push("workflow.yaml absent (lance `update sayrhazi` pour le créer)");
  } else {
    let werr: string | null = null;
    let wdata: Record<string, unknown> | null = null;
    try {
      const text = readFileSync(workflowFile, "utf-8");
      const [parsed, err] = parseWorkflow(text);
      wdata = parsed;
      werr = err;
    } catch {
      werr = "illisible";
    }
    if (werr) {
      workflowNotes.push(`workflow.yaml illisible : ${werr}`);
    } else if (wdata) {
      for (const v of validateWorkflow(wdata)) {
        workflowNotes.push(`workflow.yaml : ${v}`);
      }
    }
  }

 // Rapports : informatif seulement.
  const reportNotes: string[] = [];
  const resumeDir = join(opencode, "resume");
  if (existsSync(resumeDir)) {
    for (const name of ["plan.txt", "review.txt", "security.txt", "qa.txt", "frontend.txt", "backend.txt"]) {
      const p = join(resumeDir, name);
      if (!existsSync(p)) continue;
      let rdata: ReturnType<typeof parseReport>;
      try {
        rdata = parseReport(readFileSync(p, "utf-8"));
      } catch {
        continue;
      }
      if (!("task_id" in rdata)) continue;
      for (const v of validateReport(rdata)) {
        reportNotes.push(`rapport ${name} : ${v}`);
      }
      if (name === "plan.txt" && "scope" in rdata) {
        for (const v of validateTask(rdata)) {
          reportNotes.push(`rapport ${name} : ${v}`);
        }
      }
    }
    const p = join(resumeDir, "fullstack.txt");
    if (existsSync(p)) {
      try {
        const [headers, sections] = readFullstack(p);
        for (const v of validateFullstack(headers, sections)) {
          reportNotes.push(`rapport fullstack.txt : ${v}`);
        }
      } catch {
 /* illisible : ignoré comme avant */
      }
    }
  }

 // Skills : informatif seulement.
  const skillNotes: string[] = [];
  {
    const [catalog, notes] = loadCatalog(join(opencode, "skills"));
    skillNotes.push(...notes);
    if (Object.keys(catalog).length > 0) {
      skillNotes.push(
        `${Object.keys(catalog).length} skill(s) valide(s) : ${Object.keys(catalog).sort().join(", ")}`,
      );
    }
    const cfgText = existsSync(config) ? readFileSync(config, "utf-8") : "";
    const planFile = join(opencode, "resume", "plan.txt");
    const planIds = existsSync(planFile)
      ? planSkills(readFileSync(planFile, "utf-8"))
      : [];
    skillNotes.push(
      ...checklistNotes(opencode, catalog, configFromText(cfgText), planIds),
    );
  }

  if (installErrors.length > 0) {
    lines.push("Installation Sayrhazi echouee :");
    for (const e of installErrors) lines.push(`- ${e}`);
    return { code: 1, lines };
  }

  if (configNotes.length > 0) {
    lines.push("Sayrhazi installe avec succes.");
    for (const n of configNotes) lines.push(`- ${n}`);
    for (const n of stateNotes) lines.push(`- [état] ${n}`);
    for (const n of workflowNotes) lines.push(`- [workflow] ${n}`);
    for (const n of reportNotes) lines.push(`- [rapport] ${n}`);
    for (const n of skillNotes) lines.push(`- [skill] ${n}`);
    lines.push("Completez .opencode/sayrhazi.yaml avant utilisation.");
    return { code: 1, lines };
  }

  lines.push(`Sayrhazi installe et configure avec succes : ${root}`);
  lines.push("Les six agents et les dossiers de suivi sont presents.");
  for (const n of stateNotes) lines.push(`- [état] ${n}`);
  for (const n of workflowNotes) lines.push(`- [workflow] ${n}`);
  for (const n of reportNotes) lines.push(`- [rapport] ${n}`);
  for (const n of skillNotes) lines.push(`- [skill] ${n}`);
  return { code: 0, lines };
}
