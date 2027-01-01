// Renderer Sayrhazi — génère les .md OpenCode depuis core/agents (trio).
// format natif v2 par défaut
// (`permissions:` en liste, actions renommées) ; format v1 disponible
// (`--v1`) pour la parité historique octet-pour-octet.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type RenderFormat = "v1" | "v2";

/** Renommages d'actions de permission v1 -> v2 (guide officiel). */
const ACTION_RENAMES: Record<string, string> = {
  bash: "shell",
  task: "subagent",
  write: "edit",
  patch: "edit",
};

export function renameAction(action: string): string {
  return ACTION_RENAMES[action] ?? action;
}

function field(agentYaml: string, key: string): string | null {
  const m = agentYaml.match(new RegExp(`^${key.replace(/[.*+?^${"{}"}()|[\]\\]/g, "\\$&")}:\\s*(.+)$`, "m"));
  return m ? m[1].trim() : null;
}

/** Lignes ` action: effect` du bloc `permission:` d'un agent.yaml. */
export function permissionLines(agentYaml: string): string[] {
  const perm: string[] = [];
  let inPerm = false;
  for (const line of agentYaml.split("\n")) {
    if (/^permission:\s*$/.test(line)) {
      inPerm = true;
      continue;
    }
    if (inPerm) {
      if (/^  \S/.test(line)) perm.push(line);
      else break;
    }
  }
  return perm;
}

function parsePermPairs(lines: string[]): Array<{ action: string; effect: string }> {
  const pairs: Array<{ action: string; effect: string }> = [];
  for (const line of lines) {
    const stripped = line.trim();
    const idx = stripped.indexOf(":");
    if (idx > 0) {
      pairs.push({
        action: stripped.slice(0, idx).trim(),
        effect: stripped.slice(idx + 1).trim(),
      });
    }
  }
  return pairs;
}

/**
 * Rend la fiche OpenCode d'un trio core/agents/<id>/.
 * Les lectures normalisent CRLF -> LF, comme le mode texte
 * (les adaptateurs versionnés sont en LF).
 */
export function renderAgent(trioDir: string, format: RenderFormat = "v2"): string {
  const agentYaml = readFileSync(join(trioDir, "agent.yaml"), "utf-8").replace(/\r\n/g, "\n");
  const body = readFileSync(join(trioDir, "instructions.md"), "utf-8").replace(/\r\n/g, "\n");

  const lines: string[] = [
    "---",
    "description: " + (field(agentYaml, "description") ?? ""),
    "mode: " + (field(agentYaml, "mode") ?? ""),
    "model: " + (field(agentYaml, "model") ?? ""),
    "color: " + (field(agentYaml, "color") ?? ""),
  ];

  const perm = permissionLines(agentYaml);
  if (perm.length > 0) {
    if (format === "v2") {
      lines.push("permissions:");
      for (const { action, effect } of parsePermPairs(perm)) {
        lines.push(`  - action: ${renameAction(action)}`);
        lines.push(`    resource: "*"`);
        lines.push(`    effect: ${effect}`);
      }
    } else {
      lines.push("permission:");
      lines.push(...perm);
    }
  }
  lines.push("---");

  const head = lines.join("\n");
  return body.startsWith("\n") ? head + body : head + "\n" + body;
}

export function trioDirs(coreAgentsDir: string): string[] {
  return readdirSync(coreAgentsDir)
    .map((name) => join(coreAgentsDir, name))
    .filter((p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    })
    .sort();
}

export function renderAll(
  root: string,
  format: RenderFormat = "v2",
): Map<string, string> {
  const out = new Map<string, string>();
  for (const trio of trioDirs(join(root, "core", "agents"))) {
    out.set(basenameOf(trio), renderAgent(trio, format));
  }
  return out;
}

function basenameOf(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1];
}

/** Racine du dépôt : remonte depuis ce fichier jusqu'à trouver core/agents. */
export function findRoot(startDir: string): string {
  let dir = resolve(startDir);
  for (let i = 0; i < 8; i++) {
    if (
      existsSync(join(dir, "core", "agents")) &&
      existsSync(join(dir, "runtimes", "opencode", "agents"))
    ) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(startDir);
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const check = argv.includes("--check");
  const format: RenderFormat = argv.includes("--v1") ? "v1" : "v2";
  const root = findRoot(dirname(fileURLToPath(import.meta.url)));
  const outRoot = join(root, "runtimes", "opencode", "agents");
  let drift = 0;
  for (const trio of trioDirs(join(root, "core", "agents"))) {
    const name = basenameOf(trio);
    const rendered = renderAgent(trio, format);
    const target = join(outRoot, `${name}.md`);
    const current = existsSync(target) ? readFileSync(target, "utf-8") : null;
    if (check) {
      if (current !== rendered) {
        console.log("DERIVE : " + name);
        drift++;
      }
    } else {
      mkdirSync(outRoot, { recursive: true });
 // writeFileSync écrit la chaîne telle quelle : les LF sont préservés.
      writeFileSync(target, rendered, "utf-8");
      console.log((current !== rendered ? "regenere" : "identique") + " : " + name);
    }
  }
  if (check && drift > 0) {
    console.log(`${drift} adaptateur(s) en derive.`);
    return 1;
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main());
}
