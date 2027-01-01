// Tunda — petit contrôle de la configuration Sayrhazi d'un projet.
// (mêmes messages et codes).
// Exit 0 = VALIDE, 1 = INVALIDE, 2 = NON INSTALLE.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  loadSchema,
  parseSimpleYaml,
  validateAgainstSchema,
} from "../config/sayrhazi-config.js";
import { parseReport, validateReport, validateTask } from "../reports/report.js";
import {
  parseWorkflow,
  summarizeAgents,
  validateWorkflow,
} from "../workflow/workflow.js";
import { loadState, validateState } from "../state/state.js";
import { readFullstack, validateFullstack } from "../fullstack/fullstack.js";
import { archiveEntries } from "../archive/archive.js";
import { validateMcpPermissions } from "../config/permissions.js";
import {
  checklistNotes,
  configFromText,
  loadCatalog,
  planSkills,
  projectTypeFromText,
  suggestedSkills,
  summaryLines,
} from "../skills/registry.js";
import { validateRepriseState } from "../../runtimes/opencode/watcher/decisions.js";

const REQUIRED_AGENTS = [
  "ali.md",
  "bamse.md",
  "hadji.md",
  "hifadhui.md",
  "nasuya.md",
  "zawadi.md",
];
const REQUIRED_DIRS = ["agent", "resume", "history", "features"] as const;
const REQUIRED_CONFIG_KEYS = [
  "workflow:",
  "  name: Sayrhazi",
  "project:",
  "  name:",
  "agents:",
  "  builder-front:",
  "  builder-back:",
  "technical:",
  "commands:",
  "quality:",
];
const VERSION_RE = /^\s*version:\s*"([^"]+)"\s*(#.*)?$/m;

function readWorkflowVersion(yamlPath: string | null): string | null {
  if (!yamlPath || !existsSync(yamlPath)) return null;
  try {
    const m = readFileSync(yamlPath, "utf-8").match(VERSION_RE);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

export interface TundaResult {
  code: number;
  lines: string[];
}

export function runTunda(
  projectArg: string,
  coreRoot: string,
  sub: string = "sayrhazi",
): TundaResult {
  const lines: string[] = [];
  if (sub !== "sayrhazi") {
    return {
      code: 1,
      lines: [`[KO] sous-commande inconnue: ${sub} (usage: tunda sayrhazi)`],
    };
  }

  const root = resolve(projectArg);
  const opencode = join(root, ".opencode");
  const problems: string[] = [];
  const warns: string[] = [];
  const ok = (msg: string) => lines.push(`[OK] ${msg}`);
  const ko = (msg: string) => {
    lines.push(`[KO] ${msg}`);
    problems.push(msg);
  };
  const warn = (msg: string) => {
    lines.push(`[WARN] ${msg}`);
    warns.push(msg);
  };

  lines.push(`Tunda sayrhazi - projet : ${root}`);

  const initMarkers: Array<[string, boolean]> = [
    [".opencode/sayrhazi.yaml", existsSync(join(opencode, "sayrhazi.yaml"))],
    [".opencode/agent", existsSync(join(opencode, "agent"))],
    ["AGENTS.md", existsSync(join(root, "AGENTS.md"))],
  ];
  if (!initMarkers.every(([, present]) => present)) {
    lines.push("[KO] Sayrhazi n'est pas initialise dans ce projet.");
    for (const [marker, present] of initMarkers) {
      if (!present) lines.push(`  manquant : ${marker}`);
    }
    lines.push(
      "Veuillez integrer Sayrhazi avec `sayrhazi`, puis completer .opencode/sayrhazi.yaml.",
    );
    lines.push("Tunda sayrhazi: NON INSTALLE");
    return { code: 2, lines };
  }

  ok(".opencode present");
  for (const d of REQUIRED_DIRS) {
    if (existsSync(join(opencode, d))) ok(`.opencode/${d} present`);
    else ko(`.opencode/${d} absent`);
  }

  const agentDir = join(opencode, "agent");
  if (existsSync(agentDir)) {
    const actual = new Set(readdirSync(agentDir).filter((f) => f.endsWith(".md")));
    const missing = REQUIRED_AGENTS.filter((a) => !actual.has(a));
    if (missing.length === 0) ok(`${REQUIRED_AGENTS.length} agents presents`);
    else for (const m of missing) ko(`agent absent: ${m}`);
  } else {
    ko(".opencode/agent absent");
  }

  const agentsMd = join(root, "AGENTS.md");
  if (existsSync(agentsMd)) {
    ok("AGENTS.md present");
    try {
      const am = readFileSync(agentsMd, "utf-8");
      const amSansCode = am.replace(/`[^`]*`/g, "");
      if (amSansCode.includes("A_COMPLETER")) {
        ko("AGENTS.md contient encore A_COMPLETER");
      }
      if (/^\s*-\s*\.\.\.\s*$/m.test(am)) {
        warn("AGENTS.md §4 local non rempli ('- ...' restant)");
      }
    } catch (exc) {
      ko(`AGENTS.md illisible: ${String(exc)}`);
    }
  } else {
    ko("AGENTS.md absent a la racine du projet");
  }

  const config = join(opencode, "sayrhazi.yaml");
  let configText = "";
  if (!existsSync(config)) {
    ko(".opencode/sayrhazi.yaml absent");
  } else {
    try {
      configText = readFileSync(config, "utf-8");
    } catch (exc) {
      ko(`sayrhazi.yaml illisible: ${String(exc)}`);
    }
    if (configText) {
      for (const key of REQUIRED_CONFIG_KEYS) {
        if (configText.includes(key)) ok(`cle config presente: ${key.trim()}`);
        else ko(`cle config absente: ${key.trim()}`);
      }
      const remaining = configText
        .split(/\r?\n/)
        .map((line, i) => ({ n: i + 1, line: line.trim() }))
        .filter((x) => /(^|:\s*)A_COMPLETER\b/.test(x.line));
      if (remaining.length === 0) {
        ok("0 A_COMPLETER dans sayrhazi.yaml");
      } else {
        ko(`${remaining.length} A_COMPLETER restants dans sayrhazi.yaml:`);
        for (const r of remaining) lines.push(`  sayrhazi.yaml:${r.n}: ${r.line}`);
      }
      if (/^\s*name:\s*$/m.test(configText)) ko("project.name est vide");

      const [schema, schemaErr] = loadSchema(coreRoot);
      if (schemaErr) {
        ko(schemaErr);
      } else if (schema) {
        const [data, parseErr] = parseSimpleYaml(configText);
        if (parseErr) {
          ko(`sayrhazi.yaml illisible : ${parseErr}`);
        } else if (data) {
          const violations = validateAgainstSchema(data, schema).filter(
            (v) => !v.includes("cle requise manquante") && !v.includes("A_COMPLETER"),
          );
          if (violations.length > 0) {
            for (const v of violations) ko(`schema : ${v}`);
          } else {
            ok("schema conforme");
          }
        }
      }
    }
  }

  const oj = join(opencode, "opencode.json");
  if (!existsSync(oj)) {
    ko(".opencode/opencode.json absent");
  } else {
    try {
      JSON.parse(readFileSync(oj, "utf-8"));
      ok("opencode.json JSON valide");
    } catch (exc) {
      ko(`opencode.json invalide: ${String(exc)}`);
    }
  }

  for (const note of validateMcpPermissions(opencode)) warn(note);

  const coreServer = join(
    coreRoot,
    "dist",
    "runtimes",
    "opencode",
    "server",
    "main.js",
  );
  if (existsSync(coreServer)) {
    ok("serveur Sayrhazi present dans le noyau installe");
  } else {
    warn(
      "serveur Sayrhazi introuvable dans le noyau (reinstallez : npm install -g sayrhazi@latest)",
    );
  }

  if (existsSync(join(opencode, "models.yaml"))) {
    ok("models.yaml present (fenetres de contexte)");
  } else {
    warn(
      "models.yaml absent : le dashboard affichera n/d sur le contexte (lance `update sayrhazi`)",
    );
  }

 // Rapports : informatif seulement.
  {
    let checked = 0;
    let bad = 0;
    for (const name of ["plan.txt", "review.txt", "security.txt", "qa.txt", "frontend.txt", "backend.txt"]) {
      const p = join(opencode, "resume", name);
      if (!existsSync(p)) continue;
      let rdata: ReturnType<typeof parseReport>;
      try {
        rdata = parseReport(readFileSync(p, "utf-8"));
      } catch (exc) {
        warn(`rapport ${name} illisible: ${String(exc)}`);
        continue;
      }
      if (!("task_id" in rdata)) continue;
      checked += 1;
      for (const v of validateReport(rdata)) {
        warn(`rapport ${name} : ${v}`);
        bad += 1;
      }
      if (name === "plan.txt" && "scope" in rdata) {
        for (const v of validateTask(rdata)) {
          warn(`rapport ${name} : ${v}`);
          bad += 1;
        }
      }
    }
    if (checked > 0 && bad === 0) ok(`rapports conformes (${checked})`);
  }

  {
    const p = join(opencode, "resume", "fullstack.txt");
    if (existsSync(p)) {
      try {
        const [headers, sections] = readFullstack(p);
        for (const v of validateFullstack(headers, sections)) {
          warn(`rapport fullstack.txt : ${v}`);
        }
      } catch (exc) {
        warn(`rapport fullstack.txt illisible: ${String(exc)}`);
      }
    }
  }

 // État : informatif seulement.
  if (!existsSync(join(opencode, "state"))) {
    warn("dossier .opencode/state absent (lance `update sayrhazi` pour le créer)");
  } else {
    let current: ReturnType<typeof loadState> = null;
    try {
      current = loadState(root);
    } catch (exc) {
      warn(`état illisible : ${exc instanceof Error ? exc.message : String(exc)}`);
    }
    if (current === null) {
      ok("aucun état (le watcher réconcilie l'état au démarrage)");
    } else {
      const violations = validateState(current);
      for (const v of violations) warn(`état : ${v}`);
      if (violations.length === 0) {
        const wf = (current as Record<string, any>)["workflow"] ?? {};
        ok(`état tâche ${String(wf["task_id"])} : ${String(wf["status"])}`);
      }
    }
  }

  {
    const archived = archiveEntries(root);
    if (archived.length > 0) ok(`archives fullstack : ${archived.join(", ")}`);
    else ok("aucune archive fullstack (attendue pour scope fullstack cloture)");
  }

 // Workflow : informatif seulement.
  const wfPath = join(opencode, "workflow.yaml");
  let wdata: Record<string, unknown> | null = null;
  if (!existsSync(wfPath)) {
    warn("workflow.yaml absent (lance `update sayrhazi` pour le créer)");
  } else {
    let werr: string | null = null;
    try {
      const [parsed, err] = parseWorkflow(readFileSync(wfPath, "utf-8"));
      wdata = parsed;
      werr = err;
    } catch (exc) {
      werr = `illisible: ${String(exc)}`;
    }
    if (werr) {
      warn(`workflow.yaml illisible : ${werr}`);
    } else if (wdata) {
      const violations = validateWorkflow(wdata);
      for (const v of violations) warn(`workflow.yaml : ${v}`);
      if (violations.length === 0) {
        const stages = (wdata["stages"] as unknown[] | undefined) ?? [];
        ok(`workflow.yaml conforme (${stages.length} étapes)`);
      }
    }
  }

  if (wdata) {
    const conditions: Record<string, boolean> = {};
    for (const [condition, key] of [
      ["security_required", "security_audit_required_by_default"],
      ["visual_qa_required", "visual_qa_required"],
      ["design_required", "design_required"],
    ] as const) {
      const m = configText.match(
        new RegExp(`^\\s*${key}\\s*:\\s*(\\S+)`, "im"),
      );
      conditions[condition] = !!m && m[1].trim().toLowerCase() === "true";
    }
    for (const [sid, agent, state] of summarizeAgents(wdata, conditions)) {
      lines.push(`  ${sid} -> ${agent} : ${state}`);
    }
  }

 // Skills : informatif seulement.
  {
    const [catalog, skillNotes] = loadCatalog(join(opencode, "skills"));
    const planFile = join(opencode, "resume", "plan.txt");
    const planIds = existsSync(planFile)
      ? planSkills(readFileSync(planFile, "utf-8"))
      : [];
    const cfgSkills = configFromText(configText);
    for (const note of skillNotes) warn(note);
    const summary = summaryLines(catalog, cfgSkills, planIds);
    if (summary.length > 0) {
      lines.push("  skills :");
      lines.push(...summary);
    } else if (Object.keys(catalog).length > 0) {
      ok(`skills : catalogue ${Object.keys(catalog).length} skill(s), aucune active`);
    }
    const ptype = projectTypeFromText(configText);
    const suggested = suggestedSkills(ptype, catalog);
    if (suggested.length > 0) {
      lines.push(
        `  suggestion (project.type=${String(ptype)}, jamais chargee automatiquement) : ${suggested.join(", ")}`,
      );
    }
    for (const note of checklistNotes(opencode, catalog, cfgSkills, planIds)) {
      warn(note);
    }
  }

 // Reprise : invariants de l'état local, informatifs seulement.
  for (const note of validateRepriseState(root)) {
    warn(`reprise : ${note}`);
  }

  const installed = readWorkflowVersion(config);
  const latest = readWorkflowVersion(
    join(coreRoot, "runtimes", "opencode", "templates", "sayrhazi.yaml"),
  );
  if (latest === null) {
 /* rien */
  } else if (installed === null) {
    warn("version installee illisible : lance `update sayrhazi` pour resynchroniser");
  } else if (installed === latest) {
    ok(`version a jour (${installed})`);
  } else {
    warn(`version installee ${installed} < noyau ${latest} : lance \`update sayrhazi\``);
  }

  if (problems.length > 0) {
    lines.push(
      `Tunda sayrhazi: INVALIDE (${problems.length} probleme(s), ${warns.length} alerte(s))`,
    );
    return { code: 1, lines };
  }
  if (warns.length > 0) {
    lines.push(`Tunda sayrhazi: VALIDE avec ${warns.length} alerte(s)`);
  } else {
    lines.push("Tunda sayrhazi: VALIDE");
  }
  return { code: 0, lines };
}
