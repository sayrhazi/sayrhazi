// Permissions MCP des agents Sayrhazi — lecture et validation.
// (comportement identique),
// étendu à la forme native v2 des fiches agents (`permissions:` en liste).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, basename } from "node:path";

/** Fiche agent -> actions MCP autorisées. */
export const EXPECTED_MCP: Record<string, ReadonlySet<string>> = {
  "ali.md": new Set(["playwright_*"]),
  "zawadi.md": new Set(["playwright_*"]),
  "hifadhui.md": new Set(["security_*"]),
};

export interface PermissionPair {
  action: string;
  effect: unknown;
}

function stripQuotes(value: string): string {
  const v = value.trim();
  if (
    v.length >= 2 &&
    ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
  ) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * Permissions déclarées dans le frontmatter d'une fiche agent.
 * Forme v1 : bloc `permission:` en map indentée.
 * Forme v2 native : bloc `permissions:` en liste de règles
 * `- action: …` / `resource:` / `effect:` (ou forme flow `{...}`),
 * rendue en map action -> effect (dernière règle gagnante).
 */
export function agentPermissions(path: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
  } catch {
    return {};
  }
  const lines = text.split(/\r?\n/);
  const perms: Record<string, string> = {};

 // Forme v1 : map sous `permission:`.
  let inPermission = false;
  for (const line of lines) {
    const stripped = line.trim();
    if (!inPermission) {
      if (stripped === "permission:") inPermission = true;
      continue;
    }
    if (!stripped || !line.startsWith("  ")) break;
    const idx = stripped.indexOf(":");
    if (idx > 0) {
      perms[stripped.slice(0, idx).trim()] = stripQuotes(stripped.slice(idx + 1));
    }
  }
  if (Object.keys(perms).length > 0) return perms;

 // Forme v2 native : liste de règles sous `permissions:`.
  let inPermissions = false;
  let current: Record<string, string> | null = null;
  const flush = () => {
    if (current && current.action) {
      perms[current.action] = stripQuotes(current.effect ?? "");
    }
    current = null;
  };
  for (const line of lines) {
    const stripped = line.trim();
    if (!inPermissions) {
      if (stripped === "permissions:") inPermissions = true;
      continue;
    }
    if (!stripped) continue;
    if (!line.startsWith(" ") && !stripped.startsWith("-")) break;
    if (stripped.startsWith("-")) {
      flush();
      const rest = stripped.slice(1).trim();
      current = {};
      if (rest.startsWith("{") && rest.endsWith("}")) {
        for (const part of rest.slice(1, -1).split(",")) {
          const kv = part.split(":");
          if (kv.length >= 2) current[kv[0].trim()] = stripQuotes(kv.slice(1).join(":"));
        }
      } else {
        const idx = rest.indexOf(":");
        if (idx > 0) current[rest.slice(0, idx).trim()] = stripQuotes(rest.slice(idx + 1));
      }
      continue;
    }
    if (!current) break;
    const idx = stripped.indexOf(":");
    if (idx > 0) current[stripped.slice(0, idx).trim()] = stripQuotes(stripped.slice(idx + 1));
  }
  flush();
  return perms;
}

/**
 * Permissions effectives d'`opencode.json`, tous formats confondus.
 * V1 : objet `permission` (map action -> effet).
 * V2 : liste ordonnée `permissions` de règles {action, resource, effect}.
 */
export function permissionPairs(data: Record<string, unknown>): PermissionPair[] {
  const pairs: PermissionPair[] = [];
  const legacy = data["permission"];
  if (legacy && typeof legacy === "object" && !Array.isArray(legacy)) {
    for (const [action, effect] of Object.entries(legacy as Record<string, unknown>)) {
      pairs.push({ action: String(action), effect });
    }
  }
  const rules = data["permissions"];
  if (Array.isArray(rules)) {
    for (const rule of rules) {
      if (rule && typeof rule === "object") {
        const r = rule as Record<string, unknown>;
        if (r.action) pairs.push({ action: String(r.action), effect: r.effect });
      }
    }
  }
  return pairs;
}

/** Serveurs MCP déclarés : `mcp.servers` (v2) ou entrées directes (v1). */
export function mcpServers(data: Record<string, unknown>): string[] {
  const mcp = data["mcp"];
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return [];
  const servers = (mcp as Record<string, unknown>)["servers"];
  if (servers && typeof servers === "object" && !Array.isArray(servers)) {
    return Object.keys(servers as Record<string, unknown>);
  }
  return Object.keys(mcp as Record<string, unknown>).filter((name) => name !== "timeout");
}

/** Alertes non bloquantes sur les permissions MCP d'un projet. */
export function validateMcpPermissions(opencodeDirPath: string): string[] {
  const notes: string[] = [];
  const agentDirPath = join(opencodeDirPath, "agent");
  if (existsSync(agentDirPath)) {
    const files = readdirSync(agentDirPath)
      .filter((f) => f.endsWith(".md"))
      .sort();
    for (const file of files) {
      const expected = EXPECTED_MCP[file] ?? new Set<string>();
      for (const [name, value] of Object.entries(agentPermissions(join(agentDirPath, file)))) {
        if (String(value).toLowerCase() !== "allow") continue;
        if (!expected.has(name)) {
          notes.push(
            `permission MCP accordee a un agent non prevu : ${basename(file)} ${name}`,
          );
        }
      }
    }
  }

  let data: unknown;
  try {
    data = JSON.parse(readFileSync(join(opencodeDirPath, "opencode.json"), "utf-8"));
  } catch {
    return notes;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return notes;
  const cfg = data as Record<string, unknown>;

  const pairs = permissionPairs(cfg);
  const prefixes = new Set<string>();
  for (const perms of Object.values(EXPECTED_MCP)) {
    for (const p of perms) prefixes.add(p.replace(/\*$/, ""));
  }
  for (const { action, effect } of pairs) {
    if (
      action.endsWith("*") ||
      [...prefixes].some((prefix) => action.startsWith(prefix))
    ) {
      if (String(effect).toLowerCase() !== "deny") {
        notes.push(`refus global absent : opencode.json permission ${action}=${effect}`);
      }
    }
  }
  for (const server of mcpServers(cfg)) {
    const prefix = `${server}_`;
    const denied = pairs.some(
      (p) => p.action.startsWith(prefix) && String(p.effect).toLowerCase() === "deny",
    );
    if (!denied) {
      notes.push(`refus global absent : aucun deny ${prefix}* dans opencode.json`);
    }
  }
  return notes;
}
