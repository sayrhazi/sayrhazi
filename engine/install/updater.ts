// Update Sayrhazi — agents recopies (modèle du projet préservé), config
// migrée en douceur avec backup, opencode.json complété sans écraser.
// Port TypeScript fidèle de .
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { readModel, syncHomeOpencode, writeModel } from "../agents/agent-sync.js";
import { renameAction } from "../agents/renderer.js";
import { ensureGitignore } from "./gitignore.js";
import { mcpServers, permissionPairs } from "../config/permissions.js";
import { installSkills } from "../skills/registry.js";
import { backupDir } from "../paths.js";

const VERSION_RE = /^\s*version:\s*"([^"]+)"\s*(#.*)?$/m;
const TOP_KEY_RE = /^([A-Za-z_][A-Za-z0-9_]*):/;

export function readVersion(yamlPath: string): string | null {
  try {
    const m = readFileSync(yamlPath, "utf-8").match(VERSION_RE);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

export function templateBlock(tmplLines: string[], key: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of tmplLines) {
    if (!inside) {
      if (TOP_KEY_RE.test(line) && line.split(":")[0] === key) {
        inside = true;
        out.push(line);
      }
    } else {
      if (TOP_KEY_RE.test(line)) break;
      out.push(line);
    }
  }
  while (out.length > 0 && !out[out.length - 1].trim()) out.pop();
  return out;
}

function stampNow(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

export function migrateConfig(
  instPath: string,
  tmplPath: string,
  historyDir: string,
): [string[], string | null, string[]] {
  let instLines: Array<string | null> = readFileSync(instPath, "utf-8").split(/\r?\n/);
  const tmplLines = readFileSync(tmplPath, "utf-8").split(/\r?\n/);
  const added: string[] = [];
  const warns: string[] = [];
  let changed = false;

  const has = (pat: RegExp) => instLines.some((l) => l !== null && pat.test(l));
  const valOf = (line: string | null) =>
    (line ?? "").split(":", 2)[1].split("#")[0].trim().replace(/^["']|["']$/g, "");
  const find = (pat: RegExp) => {
    const i = instLines.findIndex((l) => l !== null && pat.test(l));
    return i >= 0 ? i : null;
  };

 // 1. Ancienne clé `database:` -> database_type/driver/name.
  if (!has(/^\s*database_type\s*:/) && has(/^\s*database\s*:/)) {
    const idx = instLines.findIndex((l) => l !== null && /^\s*database\s*:/.test(l));
    const oldVal = valOf(instLines[idx] as string);
    let newBlock = templateBlock(tmplLines, "technical").filter((l) =>
      /^\s*database_(type|driver|name)\s*:/.test(l),
    );
    if (newBlock.length > 0) {
      if (!["", "none", "null", "~"].includes(oldVal.toLowerCase())) {
        newBlock = newBlock.map((l) =>
          /^\s*database_name\s*:/.test(l)
            ? l.replace(/^(\s*database_name\s*:).*$/, `$1 ${oldVal}`)
            : l,
        );
        warns.push(`ancienne cle database=${oldVal} reprise comme database_name (a verifier)`);
      }
      instLines.splice(idx, 1, ...newBlock);
      added.push("technical.database_type/driver/name (remplace database:)");
      changed = true;
    }
  }

 // 1b. builder -> builder-back, designer retiré (valeur reprise pour builder-front).
  const designerIdx0 = find(/^\s*designer\s*:/);
  const builderIdx0 = find(/^\s*builder\s*:/);
  const designerVal =
    designerIdx0 !== null ? valOf(instLines[designerIdx0] as string) : null;
  const builderVal =
    builderIdx0 !== null ? valOf(instLines[builderIdx0] as string) : null;

  const builderIdx = find(/^\s*builder\s*:/);
  if (builderIdx !== null) {
    if (!has(/^\s*builder-back\s*:/)) {
      instLines[builderIdx] = (instLines[builderIdx] as string).replace(
        /^(\s*)builder\s*:/,
        "$1builder-back:",
      );
      added.push("agents.builder-back (ancienne cle builder renommee)");
    } else {
      instLines[builderIdx] = null;
      added.push("agents.builder (cle legacy retiree, builder-back deja present)");
      if (builderVal) {
        warns.push(`ancienne cle builder=${builderVal} ignoree (builder-back deja present)`);
      }
    }
    changed = true;
  }

  const designerIdx = find(/^\s*designer\s*:/);
  if (designerIdx !== null) {
    instLines[designerIdx] = null;
    added.push("agents.designer (cle legacy retiree)");
    changed = true;
  }
  instLines = instLines.filter((l): l is string => l !== null);

  if (!instLines.some((l) => l !== null && /^\s*builder-front\s*:/.test(l))) {
    let frontVal = designerVal;
    if (!frontVal) {
      for (const tmplLine of tmplLines) {
        if (/^\s*builder-front\s*:/.test(tmplLine)) {
          frontVal = valOf(tmplLine);
          break;
        }
      }
    }
    if (frontVal) {
      let anchor = instLines.findIndex((l) => l !== null && /^\s*builder-back\s*:/.test(l));
      if (anchor < 0) anchor = instLines.findIndex((l) => l !== null && /^\s*architect\s*:/.test(l));
      instLines.splice(anchor >= 0 ? anchor : 0, 0, `  builder-front: ${frontVal}`);
      added.push(
        designerVal
          ? "agents.builder-front (ajoutee depuis designer)"
          : "agents.builder-front (cle ajoutee depuis le template)",
      );
      changed = true;
    }
  }

 // 2. Sections top-level absentes intégralement -> ajout depuis le template.
  const instTops = new Set<string>();
  for (const l of instLines) {
    const m = l?.match(TOP_KEY_RE);
    if (m) instTops.add(m[1]);
  }
  const tmplTops: string[] = [];
  for (const l of tmplLines) {
    const m = l.match(TOP_KEY_RE);
    if (m) tmplTops.push(m[1]);
  }
  for (const key of tmplTops) {
    if (key === "workflow" || instTops.has(key)) continue;
    const block = templateBlock(tmplLines, key);
    if (block.length > 0) {
      let anchor = instLines.findIndex((l) => {
        const m = l?.match(TOP_KEY_RE);
        return m !== null && m !== undefined && tmplTops.indexOf(m[1]) > tmplTops.indexOf(key);
      });
      if (anchor < 0) anchor = instLines.length;
      const prefix = instLines.length > 0 && instLines[anchor - 1]?.trim() ? [""] : [];
      instLines.splice(anchor, 0, ...prefix, ...block, "");
      added.push(key + " (section ajoutee)");
      changed = true;
      instTops.add(key);
    }
  }

  let backup: string | null = null;
  if (changed) {
    mkdirSync(historyDir, { recursive: true });
    backup = join(historyDir, `sayrhazi-backup-${stampNow()}.yaml`);
    copyFileSync(instPath, backup);
    writeFileSync(instPath, instLines.join("\n") + "\n", "utf-8");
  }
  return [added, backup, warns];
}

export function mergedOpencodeDefaults(payload: Record<string, any>): string[] {
  const added: string[] = [];
  const rules = payload["permissions"];
  if (Array.isArray(rules)) {
    for (const [action, effect] of [
      ["external_directory", "ask"],
      ["question", "ask"],
    ] as const) {
      if (!rules.some((r) => r && typeof r === "object" && (r as any)["action"] === action)) {
        rules.push({ action, resource: "*", effect });
        added.push(`permissions ${action} = '${effect}'`);
      }
    }
    return added;
  }
  const perm = (payload["permission"] ??= {}) as Record<string, unknown>;
  for (const [key, value] of [
    ["external_directory", "ask"],
    ["question", "ask"],
  ] as const) {
    if (!(key in perm)) {
      perm[key] = value;
      added.push(`permission.${key} = '${value}'`);
    }
  }
  return added;
}

export function mergedMcpDefaults(
  payload: Record<string, any>,
  template: Record<string, any> | null,
): string[] {
  const added: string[] = [];
  if (!template || typeof template !== "object") return added;
  const tmplMcp = template["mcp"];
  let tmplServers: Record<string, any> = {};
  if (tmplMcp && typeof tmplMcp === "object") {
    tmplServers =
      tmplMcp["servers"] && typeof tmplMcp["servers"] === "object"
        ? { ...(tmplMcp["servers"] as Record<string, any>) }
        : Object.fromEntries(
            Object.entries(tmplMcp as Record<string, any>).filter(([k]) => k !== "timeout"),
          );
  }
  let mcp = payload["mcp"];
  if (
    mcp &&
    typeof mcp === "object" &&
    Object.keys(mcp).some((k) => k !== "servers" && k !== "timeout")
  ) {
    const servers: Record<string, any> = {};
    const extra: Record<string, any> = {};
    let declared: Record<string, any> = {};
    for (const [key, val] of Object.entries(mcp as Record<string, any>)) {
      if (key === "servers" && val && typeof val === "object") {
        declared = val as Record<string, any>;
      } else if (key !== "timeout" && val && typeof val === "object") {
        servers[key] = val;
      } else {
        extra[key] = val;
      }
    }
    Object.assign(servers, declared);
    for (const cfg of Object.values(servers)) {
      if (cfg && typeof cfg === "object" && "enabled" in cfg) {
        if ((cfg as any)["enabled"] === false && !("disabled" in cfg)) {
          (cfg as any)["disabled"] = true;
        }
        delete (cfg as any)["enabled"];
      }
    }
    mcp = { ...extra, servers };
    payload["mcp"] = mcp;
    added.push("mcp normalise sous mcp.servers");
  }
  const existing = new Set(mcpServers(payload));
  for (const [name, cfg] of Object.entries(tmplServers)) {
    if (existing.has(name)) continue;
    if (!payload["mcp"] || typeof payload["mcp"] !== "object") {
      payload["mcp"] = { servers: {} };
      mcp = payload["mcp"];
    }
    const mcpRec = payload["mcp"] as Record<string, any>;
    if (!mcpRec["servers"] || typeof mcpRec["servers"] !== "object") mcpRec["servers"] = {};
    mcpRec["servers"][name] = cfg;
    existing.add(name);
    added.push(`mcp server ${name} (nouveau)`);
  }
  if (existing.size === 0) return added;

  const pairs = permissionPairs(payload);
  const rules = payload["permissions"];
  for (const name of [...existing].sort()) {
    const action = `${name}_*`;
    if (pairs.some((p) => p.action === action)) continue;
    if (Array.isArray(rules)) {
      rules.push({ action, resource: "*", effect: "deny" });
    } else {
      const perm = (payload["permission"] ??= {}) as Record<string, unknown>;
      if (!perm || typeof perm !== "object" || Array.isArray(perm)) continue;
      perm[action] = "deny";
    }
    pairs.push({ action, effect: "deny" });
    added.push(`permission ${action} = 'deny' (refus global)`);
  }
  return added;
}

/**
 * Convertit l'objet `permission` v1 d'un projet existant en règles
 * ordonnées natives `permissions` (phase 6) : valeurs préservées,
 * actions renommées (bash->shell, task->subagent, write/patch->edit),
 * motifs imbriqués dépliés. Retourne les ajouts (vide si déjà natif).
 */
export function convertPermissionToNative(payload: Record<string, any>): string[] {
  if (Array.isArray(payload["permissions"])) return [];
  const legacy = payload["permission"];
  if (!legacy || typeof legacy !== "object" || Array.isArray(legacy)) return [];
  const rules: Array<{ action: string; resource: string; effect: string }> = [];
  for (const [action, value] of Object.entries(legacy as Record<string, unknown>)) {
    const renamed = renameAction(action);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [pattern, effect] of Object.entries(value as Record<string, unknown>)) {
        rules.push({ action: renamed, resource: pattern, effect: String(effect) });
      }
    } else if (value !== undefined && value !== null) {
      rules.push({ action: renamed, resource: "*", effect: String(value) });
    }
  }
  delete payload["permission"];
  payload["permissions"] = rules;
  return ["permissions converties depuis permission v1"];
}

export function migrateOpencodeJson(
  opencodePath: string,
  historyDir: string,
  template: Record<string, any> | null = null,
): string[] {
  if (!existsSync(opencodePath)) return [];
  let payload: any;
  try {
    payload = JSON.parse(readFileSync(opencodePath, "utf-8"));
  } catch {
    return [];
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const added = convertPermissionToNative(payload);
  added.push(...mergedOpencodeDefaults(payload));
  if (template !== null) added.push(...mergedMcpDefaults(payload, template));
  if (added.length === 0) return [];
  mkdirSync(historyDir, { recursive: true });
  const backup = join(historyDir, `opencode-json-backup-${stampNow()}.json`);
  copyFileSync(opencodePath, backup);
  try {
    writeFileSync(opencodePath, JSON.stringify(payload, null, 2) + "\n", "utf-8");
  } catch {
    copyFileSync(backup, opencodePath);
    return [];
  }
  return added;
}

export interface UpdateOptions {
  home?: string | null;
  log?: (line: string) => void;
}

export function updateProject(
  root: string,
  core: string,
  opts: UpdateOptions = {},
): number {
  const log = opts.log ?? ((line: string) => console.log(line));
  const opencode = join(root, ".opencode");
  const markers: Array<[string, boolean]> = [
    [".opencode/sayrhazi.yaml", existsSync(join(opencode, "sayrhazi.yaml"))],
    [".opencode/agent", existsSync(join(opencode, "agent"))],
    ["AGENTS.md", existsSync(join(root, "AGENTS.md"))],
  ];
  if (!markers.every(([, present]) => present)) {
    log("Sayrhazi n'est pas initialise dans : " + root);
    for (const [marker, present] of markers) {
      if (!present) log("  manquant : " + marker);
    }
    log("Lancez d'abord l'installation (fonction `sayrhazi`), pas la mise a jour.");
    return 2;
  }

  const before = readVersion(join(opencode, "sayrhazi.yaml")) ?? "(illisible)";
  const tmplYaml = join(core, "runtimes", "opencode", "templates", "sayrhazi.yaml");
  const latest = readVersion(tmplYaml) ?? "(inconnue)";

  for (const d of ["agent", "resume", "history", "features", "state", "backup"]) {
    mkdirSync(join(opencode, d), { recursive: true });
  }

  let updated = 0;
  const adapterAgents = join(core, "runtimes", "opencode", "agents");
  const agentFiles = existsSync(adapterAgents)
    ? readdirSync(adapterAgents).filter((f) => f.endsWith(".md")).sort()
    : [];
  for (const name of agentFiles) {
    const dst = join(opencode, "agent", name);
    const model = existsSync(dst) ? readModel(dst) : null;
    copyFileSync(join(adapterAgents, name), dst);
    if (model) writeModel(dst, model);
    updated += 1;
  }

  try {
    updated += syncHomeOpencode(root, core, opts.home ?? null).length;
  } catch (exc) {
    log(
      "Avertissement : synchronisation de ~/.opencode/agent impossible (" +
        `${exc instanceof Error ? exc.message : String(exc)})`,
    );
  }

  const modelsRegistry = join(core, "core", "runtime", "models.yaml");
  if (existsSync(modelsRegistry) && !existsSync(join(opencode, "models.yaml"))) {
    copyFileSync(modelsRegistry, join(opencode, "models.yaml"));
    updated += 1;
  }

  const semgrepRules = join(core, "runtimes", "opencode", "templates", "semgrep.yml");
  const semgrepDest = join(opencode, "security", "semgrep.yml");
  if (existsSync(semgrepRules) && !existsSync(semgrepDest)) {
    mkdirSync(join(opencode, "security"), { recursive: true });
    copyFileSync(semgrepRules, semgrepDest);
    log("  + security/semgrep.yml (regles Semgrep par defaut)");
    updated += 1;
  }

  const skillsInstalled = installSkills(core, root);
  if (skillsInstalled.length > 0) {
    log("  + skills " + skillsInstalled.join(", "));
    updated += skillsInstalled.length;
  }

  const legacyStatic = join(opencode, "static");
  if (existsSync(legacyStatic)) {
    try {
      rmSync(legacyStatic, { recursive: true, force: true });
      log("  - (legacy) " + relative(root, legacyStatic).split("\\").join("/"));
    } catch (exc) {
      log(
        "  ALERTE: suppression legacy impossible " +
          legacyStatic +
          " : " +
          `${exc instanceof Error ? exc.message : String(exc)}`,
      );
    }
  }

  const addedGitignore = ensureGitignore(opencode);
  if (addedGitignore.length > 0) log("  + .gitignore " + addedGitignore.join(", "));

  const tmplWorkflow = join(core, "runtimes", "opencode", "templates", "workflow.yaml");
  if (!existsSync(join(opencode, "workflow.yaml")) && existsSync(tmplWorkflow)) {
    copyFileSync(tmplWorkflow, join(opencode, "workflow.yaml"));
    log("workflow.yaml créé depuis le modèle (aucun existant à préserver).");
  }

  log(`Sayrhazi mis a jour : version projet=${before} -> noyau=${latest} (rapports et historique preserves).`);
  log(`Fichiers noyau recopies : ${updated}.`);

  const [addedCfg, backup, mwarns] = migrateConfig(
    join(opencode, "sayrhazi.yaml"),
    tmplYaml,
    backupDir(root),
  );
  if (backup) {
    log(`Config migree (backup: ${backup}) :`);
    for (const a of addedCfg) log("  +" + a);
  }
  for (const w of mwarns) log("  ALERTE: " + w);

  const cur = readVersion(join(opencode, "sayrhazi.yaml"));
  if (cur !== latest) {
    const lines = readFileSync(join(opencode, "sayrhazi.yaml"), "utf-8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(VERSION_RE);
      if (m) {
        const tail = m[2] ? " " + m[2].trim() : "";
        lines[i] = `  version: "${latest}"${tail}`;
        break;
      }
    }
    writeFileSync(join(opencode, "sayrhazi.yaml"), lines.join("\n") + "\n", "utf-8");
    log(`version alignee : ${String(cur)} -> ${latest}`);
  }

  const opencodeJson = join(opencode, "opencode.json");
  const tmplOpencodeJson = join(core, "runtimes", "opencode", "templates", "opencode.json");
  let templatePayload: Record<string, any> = {};
  try {
    templatePayload = JSON.parse(readFileSync(tmplOpencodeJson, "utf-8"));
  } catch {
    templatePayload = {};
  }
  for (const a of migrateOpencodeJson(opencodeJson, backupDir(root), templatePayload)) {
    log("  + opencode.json " + a);
  }

  const coreNames = new Set(agentFiles);
  const orphans = existsSync(join(opencode, "agent"))
    ? readdirSync(join(opencode, "agent"))
        .filter((n) => n.endsWith(".md") && !coreNames.has(n))
        .sort()
    : [];
  if (orphans.length > 0) {
    log("Fichiers agent inconnus du noyau (suppression manuelle conseillee) :");
    for (const name of orphans) log("  " + name);
  }
  return 0;
}
