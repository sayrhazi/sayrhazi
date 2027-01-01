// Skills Sayrhazi — contrat, catalogue, résolution et installation.
// Port TypeScript fidèle de .
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseSimpleYaml } from "../config/sayrhazi-config.js";
import {
  ROLES,
  normalizeRole,
  normalizeStatus,
  parseReport,
  type ReportData,
} from "../reports/report.js";
import { parseWorkflow } from "../workflow/workflow.js";
import { readFullstack } from "../fullstack/fullstack.js";

export const DOMAINS = ["planning", "design", "backend", "review", "security", "qa"] as const;
export const ACTIVATIONS = ["explicite"] as const;
export const CHECKLIST_STATES = ["OK", "KO", "N/A"] as const;
export const SKILL_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const KNOWN_FIELDS = [
  "id",
  "name",
  "domain",
  "description",
  "agents",
  "activation",
  "budget_lines",
  "requires",
  "conflicts",
];
export const MANIFEST_NAME = ".sayrhazi-managed.yaml";

export const SUGGESTED_BY_TYPE: Record<string, string[]> = {
  application: ["design-foundations", "dashboard-ui"],
  website: ["design-foundations", "landing-ui"],
  api: ["design-foundations", "docs-portal-ui"],
  library: ["design-foundations", "playground-ui"],
};

export interface ChecklistItem {
  id: string;
  label: string;
  verifier: string[];
  required: boolean;
  skills?: string[];
}

export type SkillData = Record<string, any> & {
  id: string;
  instructions?: string;
  lines?: number;
  checklist_items?: ChecklistItem[];
};

export type Catalog = Record<string, SkillData>;

export function asList(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter((s) => s.length > 0);
  }
  const s = String(value).trim();
  return s ? [s] : [];
}

export function validateSkill(data: unknown): string[] {
  const errors: string[] = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return ["skill : mapping attendu"];
  }
  const rec = data as Record<string, unknown>;
  const skillId = rec["id"];
  if (typeof skillId !== "string" || !SKILL_ID_RE.test(skillId)) {
    errors.push(`id \`${String(skillId)}\` invalide (kebab-case attendu)`);
  }
  for (const field of ["name", "description"]) {
    const value = rec[field];
    if (typeof value !== "string" || !value.trim()) {
      errors.push(`${field} requis (chaine non vide)`);
    }
  }
  const domain = rec["domain"];
  if (typeof domain !== "string" || !(DOMAINS as readonly string[]).includes(domain)) {
    errors.push(`domain \`${String(domain)}\` inconnu (attendu : [${DOMAINS.map((d) => `'${d}'`).join(", ")}])`);
  }
  const agents = rec["agents"];
  if (!Array.isArray(agents) || agents.length === 0) {
    errors.push("agents requis (liste non vide)");
  } else {
    for (const name of agents) {
      if (!(ROLES as readonly string[]).includes(normalizeRole(name))) {
        errors.push(
          `agent \`${String(name)}\` inconnu (attendu : [${ROLES.map((r) => `'${r}'`).join(", ")}])`,
        );
      }
    }
  }
  if (!(ACTIVATIONS as readonly string[]).includes(String(rec["activation"]))) {
    errors.push(
      `activation \`${String(rec["activation"])}\` inconnue (attendu : [${ACTIVATIONS.map((a) => `'${a}'`).join(", ")}])`,
    );
  }
  const budget = rec["budget_lines"];
  if (
    budget !== undefined &&
    budget !== null &&
    (typeof budget !== "number" || !Number.isInteger(budget) || budget < 1)
  ) {
    errors.push("budget_lines doit etre un entier >= 1");
  }
  for (const field of ["requires", "conflicts"]) {
    const value = rec[field];
    if (value !== undefined && value !== null) {
      if (!Array.isArray(value)) {
        errors.push(`${field} doit etre une liste d'identifiants`);
      } else {
        for (const item of value) {
          if (typeof item !== "string" || !SKILL_ID_RE.test(item)) {
            errors.push(`${field} : identifiant \`${String(item)}\` invalide`);
          }
        }
      }
    }
  }
  for (const key of Object.keys(rec)) {
    if (!KNOWN_FIELDS.includes(key)) errors.push(`champ inattendu \`${key}\``);
  }
  return errors;
}

function listSkillYamlFiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 2) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      if (depth === 1 && existsSync(join(full, "skill.yaml"))) {
        out.push(join(full, "skill.yaml"));
      } else {
        walk(full, depth + 1);
      }
    }
  };
  walk(rootDir, 0);
  const priority = (p: string) => {
    const parts = p.split(/[\\/]/);
    const domain = parts[parts.length - 3] ?? "";
    return (DOMAINS as readonly string[]).includes(domain) ? 0 : 1;
  };
  out.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b));
  return out;
}

export function loadCatalog(skillsRoot: string): [Catalog, string[]] {
  const catalog: Catalog = {};
  const notes: string[] = [];
  if (!existsSync(skillsRoot)) return [catalog, notes];
  for (const path of listSkillYamlFiles(skillsRoot)) {
    let data: Record<string, unknown> | null;
    let err: string | null;
    try {
      [data, err] = parseSimpleYaml(readFileSync(path, "utf-8"));
    } catch (exc) {
      notes.push(`skills : ${path} illisible (${String(exc)})`);
      continue;
    }
    if (err || !data) {
      notes.push(`skills : ${path} illisible (${String(err)})`);
      continue;
    }
    const problems = validateSkill(data);
    if (problems.length > 0) {
      notes.push(`skills : ${path} ignoree (${problems[0]})`);
      continue;
    }
    const skillId = String(data["id"]);
    if (skillId in catalog) {
      notes.push(
        `skills : id \`${skillId}\` duplique (${path}), ignore au profit de la version geree`,
      );
      continue;
    }
    const skillDir = join(path, "..");
    const instructions = join(skillDir, "instructions.md");
    let lines = 0;
    if (existsSync(instructions)) {
      lines = readFileSync(instructions, "utf-8").split(/\r?\n/).length;
 // splitlines : un fichier finissant par \n n'a pas de ligne vide finale.
      const text = readFileSync(instructions, "utf-8");
      lines = text === "" ? 0 : text.split(/\r?\n/).length - (text.endsWith("\n") ? 1 : 0);
    } else {
      notes.push(`skills : \`${skillId}\` sans instructions.md`);
    }
    let checklist: ChecklistItem[] = [];
    const checklistPath = join(skillDir, "checklist.yaml");
    if (existsSync(checklistPath)) {
      const [items, cnotes] = loadChecklist(checklistPath);
      checklist = items;
      notes.push(...cnotes);
    }
    catalog[skillId] = {
      ...(data as SkillData),
      instructions,
      lines,
      checklist_items: checklist,
    };
  }
  return [catalog, notes];
}

export function planSkills(planText: string): string[] {
  if (!planText) return [];
  let raw: unknown = parseReport(planText)["skills"] ?? [];
  if (typeof raw === "string") {
    raw = raw
      .trim()
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
  }
  return asList(raw);
}

export function resolveSkills(
  catalog: Catalog,
  config: Record<string, unknown> | null | undefined,
  planIds: string[],
  agent: string,
): [SkillData[], string[]] {
  const notes: string[] = [];
  const cfg: Record<string, unknown> =
    config && typeof config === "object" && !Array.isArray(config) ? config : {};
  const mode = String(cfg["mode"] ?? "off").trim().toLowerCase();
  const planIdList = asList(planIds);
  if (mode === "off") {
    if (planIdList.length > 0 || asList(cfg["enabled"]).length > 0) {
      notes.push("skills : mode off, aucune skill chargee");
    }
    return [[], notes];
  }
  if (mode !== "manuel") {
    notes.push(`skills : mode \`${mode}\` inconnu, aucune skill chargee`);
    return [[], notes];
  }

  const explicit: string[] = [];
  for (const skillId of [...planIdList, ...asList(cfg["enabled"])]) {
    if (!explicit.includes(skillId)) explicit.push(skillId);
  }
  const order: string[] = [...explicit];
  const requiredBy = new Map<string, string[]>();
  const queue: string[] = [...explicit];
  while (queue.length > 0) {
    const skillId = queue.shift() as string;
    const skill = catalog[skillId];
    if (!skill) continue;
    for (const dep of asList(skill["requires"])) {
      const list = requiredBy.get(dep) ?? [];
      list.push(skillId);
      requiredBy.set(dep, list);
      if (!order.includes(dep)) {
        order.push(dep);
        queue.push(dep);
      }
    }
  }

  const disabled = new Set(asList(cfg["disabled"]));
  const wanted = order.filter((id) => !disabled.has(id));
  for (const skillId of order) {
    if (!disabled.has(skillId)) continue;
    const parents = (requiredBy.get(skillId) ?? []).filter((p) => wanted.includes(p));
    if (parents.length > 0) {
      for (const parent of parents) {
        notes.push(
          `skills : conflit, \`${skillId}\` requise par \`${parent}\` mais desactivee (disabled)`,
        );
      }
    } else {
      notes.push(`skills : \`${skillId}\` desactivee (disabled), ignoree`);
    }
  }

  const priority = (skillId: string): [number, number, string] => {
    const skill = catalog[skillId] ?? {};
    const domain = skill["domain"];
    return [
      explicit.includes(skillId) ? 0 : 1,
      (DOMAINS as readonly string[]).includes(String(domain))
        ? (DOMAINS as readonly string[]).indexOf(String(domain))
        : DOMAINS.length,
      skillId,
    ];
  };

  const role = normalizeRole(agent);
  const active: SkillData[] = [];
  const kept = new Set<string>();
  const wantedSorted = [...new Set(wanted)].sort((a, b) => {
    const pa = priority(a);
    const pb = priority(b);
    return pa[0] - pb[0] || pa[1] - pb[1] || pa[2].localeCompare(pb[2]);
  });
  for (const skillId of wantedSorted) {
    const skill = catalog[skillId];
    if (!skill) {
      notes.push(`skills : \`${skillId}\` inconnue, ignoree`);
      continue;
    }
    if (!asList(skill["agents"]).map(normalizeRole).includes(role)) {
      notes.push(`skills : \`${skillId}\` non applicable a ${role}, ignoree`);
      continue;
    }
    const conflicts = asList(skill["conflicts"]).filter((c) => kept.has(c)).sort();
    if (conflicts.length > 0) {
      notes.push(
        `skills : \`${skillId}\` en conflit avec [${conflicts.map((c) => `'${c}'`).join(", ")}], ignoree`,
      );
      continue;
    }
    const budget = skill["budget_lines"];
    const skillLines = Number(skill["lines"] ?? 0);
    if (typeof budget === "number" && skillLines > budget) {
      notes.push(
        `skills : \`${skillId}\` depasse son budget (${skillLines} > ${budget} lignes)`,
      );
    }
    active.push(skill);
    kept.add(skillId);
  }
  active.sort((a, b) => {
    const da = (DOMAINS as readonly string[]).indexOf(String(a["domain"] ?? ""));
    const db = (DOMAINS as readonly string[]).indexOf(String(b["domain"] ?? ""));
    const ia = da < 0 ? DOMAINS.length : da;
    const ib = db < 0 ? DOMAINS.length : db;
    return ia - ib || String(a["id"]).localeCompare(String(b["id"]));
  });
  return [active, notes];
}

export function suggestedSkills(projectType: string | null | undefined, catalog: Catalog): string[] {
  return (SUGGESTED_BY_TYPE[String(projectType ?? "")] ?? []).filter((sid) => sid in catalog);
}

export function projectTypeFromText(configText: string): string | null {
  if (!configText) return null;
  const [data, err] = parseSimpleYaml(configText);
  if (err || !data || typeof data["project"] !== "object" || data["project"] === null) return null;
  const t = (data["project"] as Record<string, unknown>)["type"];
  return typeof t === "string" ? t : null;
}

export function configFromText(configText: string): Record<string, unknown> {
  if (!configText) return {};
  const [data, err] = parseSimpleYaml(configText);
  if (err || !data) return {};
  const section = data["skills"];
  return section && typeof section === "object" && !Array.isArray(section)
    ? (section as Record<string, unknown>)
    : {};
}

/* ------------------------------------------------------------------ */
/* Manifeste et installation non destructive */
/* ------------------------------------------------------------------ */

export function loadManifest(skillsRoot: string): string[] {
  const path = join(skillsRoot, MANIFEST_NAME);
  if (!existsSync(path)) return [];
  let data: Record<string, unknown> | null;
  let err: string | null;
  try {
    [data, err] = parseSimpleYaml(readFileSync(path, "utf-8"));
  } catch {
    return [];
  }
  if (err || !data) return [];
  return [...new Set(asList(data["managed"]))].sort();
}

export function saveManifest(skillsRoot: string, managed: string[]): string {
  mkdirSync(skillsRoot, { recursive: true });
  const path = join(skillsRoot, MANIFEST_NAME);
  const items = [...new Set(managed)].sort().join(", ");
  writeFileSync(path, `managed: [${items}]\n`, "utf-8");
  return path;
}

export function installSkills(coreRoot: string, projectRoot: string): string[] {
  const messages: string[] = [];
  const source = join(coreRoot, "core", "skills");
  const targetRoot = join(projectRoot, ".opencode", "skills");
  let manifest = loadManifest(targetRoot);
  const kernel: string[] = [];
  if (existsSync(source)) {
    const skillYamls = listSkillYamlFiles(source);
    for (const skillYaml of skillYamls) {
      const srcDir = join(skillYaml, "..");
      const domainDir = join(srcDir, "..");
      const key = `${basenameOf(domainDir)}/${basenameOf(srcDir)}`;
      kernel.push(key);
      const dst = join(targetRoot, basenameOf(domainDir), basenameOf(srcDir));
      if (existsSync(dst) && manifest.includes(key)) {
        rmSync(dst, { recursive: true, force: true });
        messages.push(`${key} (mis a jour)`);
      } else if (existsSync(dst)) {
        const localRoot = join(targetRoot, "local");
        mkdirSync(localRoot, { recursive: true });
        let dest = join(localRoot, basenameOf(srcDir));
        let n = 1;
        while (existsSync(dest)) {
          n += 1;
          dest = join(localRoot, `${basenameOf(srcDir)}-${n}`);
        }
        movePath(dst, dest);
        messages.push(`${key} : copie locale deplacee vers local/${basenameOf(dest)}`);
      }
      mkdirSync(join(dst, ".."), { recursive: true });
      cpSync(srcDir, dst, { recursive: true });
      if (!manifest.includes(key)) {
        manifest.push(key);
        messages.push(key);
      }
    }
  }
  for (const key of [...manifest].sort()) {
    if (!kernel.includes(key)) messages.push(`${key} : absente du noyau, conservee`);
  }
  if (manifest.length > 0) saveManifest(targetRoot, manifest);
  return messages;
}

function basenameOf(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function movePath(src: string, dest: string): void {
  try {
    renameSync(src, dest);
  } catch {
    cpSync(src, dest, { recursive: true });
    rmSync(src, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
/* Édition de sayrhazi.yaml (CLI skills enable/disable) */
/* ------------------------------------------------------------------ */

function flowListStr(items: string[]): string {
  return "[" + items.join(", ") + "]";
}

function splitKeepEnds(text: string): string[] {
  if (text === "") return [];
  const parts = text.split(/(?<=\n)/);
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

export function editSkillList(
  configText: string,
  key: string,
  skillId: string,
  add: boolean,
): [string, string | null] {
  if (key !== "enabled" && key !== "disabled") {
    return [configText, `cle inconnue \`${key}\``];
  }
  if (!SKILL_ID_RE.test(skillId ?? "")) {
    return [configText, `identifiant \`${skillId}\` invalide`];
  }
  const lines = splitKeepEnds(configText);
  let skillsIdx: number | null = null;
  let keyIdx: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      if (skillsIdx !== null) break;
      if (stripped.startsWith("skills:")) skillsIdx = i;
    } else if (skillsIdx !== null && indent === 2 && stripped.startsWith(key + ":")) {
      keyIdx = i;
      break;
    }
  }
  let current: string[] = [];
  if (keyIdx !== null) {
    let raw = lines[keyIdx].split(":", 2)[1] ?? "";
    raw = raw.split("#")[0].trim();
    if (raw.startsWith("[") && raw.endsWith("]")) {
      current = raw
        .slice(1, -1)
        .split(",")
        .map((p) => p.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    }
  }
  if (add) {
    if (current.includes(skillId)) return [configText, null];
    current.push(skillId);
  } else {
    if (!current.includes(skillId)) return [configText, null];
    current = current.filter((item) => item !== skillId);
  }
  const eol = "\n";
  if (keyIdx !== null) {
    const ending = lines[keyIdx].slice(lines[keyIdx].trimEnd().length);
    lines[keyIdx] = `  ${key}: ${flowListStr(current)}${ending}`;
    return [lines.join(""), null];
  }
  if (!add && skillsIdx === null) return [configText, null];
  if (skillsIdx === null) {
    const suffix = configText.endsWith("\n") || configText === "" ? "" : eol;
    return [
      configText + suffix + `skills:${eol}  mode: manuel${eol}  ${key}: ${flowListStr(current)}${eol}`,
      null,
    ];
  }
  const insert = `  ${key}: ${flowListStr(current)}${eol}`;
  let modeIdx: number | null = null;
  for (let i = skillsIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() && line.length - line.trimStart().length === 0) break;
    if (line.trim().startsWith("mode:")) {
      modeIdx = i;
      break;
    }
  }
  const pos = modeIdx !== null ? modeIdx + 1 : skillsIdx + 1;
  lines.splice(pos, 0, insert);
  return [lines.join(""), null];
}

export function setSkillMode(
  configText: string,
  mode: string,
): [string, string | null] {
  if (mode !== "manuel" && mode !== "off") {
    return [configText, `mode inconnu \`${mode}\``];
  }
  const lines = splitKeepEnds(configText);
  let skillsIdx: number | null = null;
  let modeIdx: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      if (skillsIdx !== null) break;
      if (stripped.startsWith("skills:")) skillsIdx = i;
    } else if (skillsIdx !== null && indent === 2 && stripped.startsWith("mode:")) {
      modeIdx = i;
      break;
    }
  }
  if (modeIdx !== null) {
    const ending = lines[modeIdx].slice(lines[modeIdx].trimEnd().length);
    lines[modeIdx] = `  mode: ${mode}${ending}`;
    return [lines.join(""), null];
  }
  if (skillsIdx !== null) {
    lines.splice(skillsIdx + 1, 0, `  mode: ${mode}\n`);
    return [lines.join(""), null];
  }
  const eol = "\n";
  const suffix = configText.endsWith("\n") || configText === "" ? "" : eol;
  return [configText + suffix + `skills:${eol}  mode: ${mode}${eol}`, null];
}

/* ------------------------------------------------------------------ */
/* Checklists */
/* ------------------------------------------------------------------ */

export function loadChecklist(path: string): [ChecklistItem[], string[]] {
  const notes: string[] = [];
  let data: Record<string, unknown> | null;
  let err: string | null;
  try {
    [data, err] = parseWorkflow(readFileSync(path, "utf-8"));
  } catch (exc) {
    return [[], [`checklist ${path} illisible (${String(exc)})`]];
  }
  if (err) return [[], [`checklist ${path} illisible (${err})`]];
  const raw = data ? data["items"] : null;
  if (!Array.isArray(raw)) {
    return [[], [`checklist ${path} : \`items\` requis (liste)`]];
  }
  const items: ChecklistItem[] = [];
  const seen = new Set<string>();
  raw.forEach((itemRaw, i) => {
    if (!itemRaw || typeof itemRaw !== "object" || Array.isArray(itemRaw)) {
      notes.push(`checklist ${path} : items[${i}] ignore (mapping attendu)`);
      return;
    }
    const item = itemRaw as Record<string, unknown>;
    const itemId = item["id"];
    if (typeof itemId !== "string" || !SKILL_ID_RE.test(itemId)) {
      notes.push(`checklist ${path} : items[${i}] id \`${String(itemId)}\` invalide, ignore`);
      return;
    }
    if (seen.has(itemId)) {
      notes.push(`checklist ${path} : id \`${itemId}\` duplique, ignore`);
      return;
    }
    seen.add(itemId);
    const verifier = asList(item["verifier"]).map(normalizeRole);
    for (const role of verifier) {
      if (!(ROLES as readonly string[]).includes(role)) {
        notes.push(`checklist ${path} : verificateur \`${role}\` inconnu`);
      }
    }
    items.push({
      id: itemId,
      label: String(item["label"] ?? ""),
      verifier,
      required: Boolean(item["required"] ?? false),
    });
  });
  return [items, notes];
}

export function checklistItems(activeSkills: SkillData[]): ChecklistItem[] {
  const merged = new Map<string, ChecklistItem & { skills: string[] }>();
  for (const skill of activeSkills) {
    for (const item of skill["checklist_items"] ?? []) {
      const current = merged.get(item.id);
      if (!current) {
        merged.set(item.id, { ...item, skills: [String(skill["id"])] });
        continue;
      }
      current.required = current.required || item.required;
      current.skills.push(String(skill["id"]));
      for (const role of item.verifier) {
        if (!current.verifier.includes(role)) current.verifier.push(role);
      }
    }
  }
  return [...merged.keys()].sort().map((k) => merged.get(k) as ChecklistItem);
}

export function normalizeChecklist(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  let raw: Record<string, unknown>;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    raw = value as Record<string, unknown>;
  } else if (typeof value === "string") {
    raw = {};
    const text = value.trim().replace(/^\{|\}$/g, "");
    for (const part of text.split(",")) {
      const idx = part.indexOf(":");
      if (idx >= 0) raw[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
  } else if (Array.isArray(value)) {
    raw = {};
    for (const part of value) {
      const s = String(part);
      const idx = s.indexOf(":");
      if (idx >= 0) raw[s.slice(0, idx).trim()] = s.slice(idx + 1).trim();
    }
  } else {
    raw = {};
  }
  for (const [k, v] of Object.entries(raw)) {
    result[String(k).trim()] = String(v).trim().toUpperCase();
  }
  return result;
}

export function validateChecklist(
  items: ChecklistItem[],
  declared: unknown,
  stageStatus?: string | null,
): string[] {
  const errors: string[] = [];
  const states = normalizeChecklist(declared);
  const known = new Set(items.map((i) => i.id));
  for (const [itemId, state] of Object.entries(states)) {
    if (!known.has(itemId)) {
      errors.push(`checklist \`${itemId}\` inconnu des skills actives`);
    } else if (!(CHECKLIST_STATES as readonly string[]).includes(state)) {
      errors.push(
        `checklist \`${itemId}\` : état \`${state}\` invalide (attendu : [${CHECKLIST_STATES.map((s) => `'${s}'`).join(", ")}])`,
      );
    }
  }
  const fini = normalizeStatus(stageStatus ?? "") === "TERMINÉ";
  for (const item of items) {
    if (item.required && !(item.id in states)) {
      errors.push(`checklist : point requis \`${item.id}\` non déclaré`);
    }
    if (item.required && states[item.id] === "KO" && fini) {
      errors.push(
        `checklist : \`${item.id}\` KO interdit le statut TERMINÉ (BLOQUÉ attendu)`,
      );
    }
  }
  return errors;
}

export function qaChecklist(
  items: ChecklistItem[],
  aliDeclared: unknown,
  qaDeclared: unknown,
): [Record<string, string>, string[]] {
  const notes: string[] = [];
  const final = normalizeChecklist(aliDeclared);
  const qaStates = normalizeChecklist(qaDeclared);
  for (const item of items) {
    if (!item.verifier.includes("qa") || !(item.id in qaStates)) continue;
    const previous = final[item.id];
    const state = qaStates[item.id];
    if (previous && previous !== state) {
      notes.push(
        `checklist : \`${item.id}\` Ali ${previous} / Zawadi ${state} - le verdict QA fait foi`,
      );
    }
    final[item.id] = state;
  }
  return [final, notes];
}

function readReportFile(path: string): ReportData | null {
  if (!existsSync(path)) return null;
  try {
    const data = parseReport(readFileSync(path, "utf-8"));
    return "task_id" in data ? data : null;
  } catch {
    return null;
  }
}

function readFullstackFrontend(resume: string): Record<string, unknown> | null {
  const path = join(resume, "fullstack.txt");
  if (!existsSync(path)) return null;
  let headers: Record<string, string>;
  let sections: Record<string, string[]>;
  try {
    [headers, sections] = readFullstack(path);
  } catch {
    return null;
  }
  const parsed = parseReport((sections["frontend"] ?? []).join("\n"));
  const taskId = parsed["task_id"] ?? headers["task_id"];
  if (!taskId) return null;
  const status =
    parsed["stage_status"] ?? parsed["status"] ?? headers["stage_status"] ?? headers["status"];
  let checklist = parsed["checklist"];
  if (checklist === undefined) checklist = headers["checklist"];
  return { task_id: String(taskId), status, checklist };
}

function aliReport(opencodeDir: string): Record<string, unknown> | null {
  const resume = join(opencodeDir, "resume");
  const plan = readReportFile(join(resume, "plan.txt"));
  const front = readReportFile(join(resume, "frontend.txt"));
  if (plan && String(plan["scope"] ?? "").trim().toLowerCase() === "fullstack") {
    const section = readFullstackFrontend(resume);
    if (section) {
      const merged: Record<string, unknown> = { ...(front ?? {}) };
      for (const key of ["task_id", "status", "checklist"]) {
        const v = section[key];
        if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0)) {
          merged[key] = v;
        }
      }
      return "task_id" in merged ? merged : section;
    }
  }
  return front;
}

export function checklistNotes(
  opencodeDir: string,
  catalog: Catalog,
  config: Record<string, unknown> | null | undefined,
  planIds: string[],
): string[] {
  const notes: string[] = [];
  const [active] = resolveSkills(catalog, config, planIds, "build-front");
  const items = checklistItems(active);
  if (items.length === 0) return notes;
  const resume = join(opencodeDir, "resume");
  const ali = aliReport(opencodeDir);
  if (!ali) return notes;
  const qa = readReportFile(join(resume, "qa.txt"));
  let qaDeclared: unknown = undefined;
  if (qa) {
    if (String(qa["task_id"]) === String(ali["task_id"])) {
      qaDeclared = qa["checklist"];
    } else {
      notes.push("checklist : verdict QA d'une autre tâche ignoré (périmé)");
    }
  }
  const [final, qaNotes] = qaChecklist(items, ali["checklist"], qaDeclared);
  notes.push(...qaNotes);
  notes.push(
    ...validateChecklist(items, final, ali["status"] ? String(ali["status"]) : null),
  );
  return notes;
}

export function summaryLines(
  catalog: Catalog,
  config: Record<string, unknown> | null | undefined,
  planIds: string[],
): string[] {
  const lines: string[] = [];
  const allNotes: string[] = [];
  for (const role of ROLES) {
    const [active, notes] = resolveSkills(catalog, config, planIds, role);
    allNotes.push(...notes);
    if (active.length > 0) {
      lines.push(`  ${role} : ${active.map((s) => String(s["id"])).join(", ")}`);
    }
  }
  for (const note of [...new Set(allNotes)]) {
    if (note.includes("non applicable")) continue;
    lines.push(`  ${note}`);
  }
  return lines;
}
