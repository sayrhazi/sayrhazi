// Synchronisation des fiches agent vers le dossier personnel OpenCode.
// Port TypeScript fidèle de .
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { homeAgentDir } from "../paths.js";

export const AGENT_FICHES = [
  "ali.md",
  "bamse.md",
  "hadji.md",
  "hifadhui.md",
  "nasuya.md",
  "zawadi.md",
] as const;

/** Lit la valeur de `model:` dans le frontmatter YAML en début de fichier. */
export function readModel(path: string): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return null;
  }
  const head = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n/);
  if (!head) return null;
  for (const line of head[1].split(/\r?\n/)) {
    const m = line.match(/^\s*model:\s*"?([^"]+)"?\s*$/);
    if (m) return m[1].trim();
  }
  return null;
}

/** Remplace ou ajoute la ligne `model:` du frontmatter, indentation préservée. */
export function writeModel(path: string, model: string): void {
  const text = readFileSync(path, "utf-8");
  const m = text.match(/(---\s*\n)([\s\S]*?)(\n---\s*\n)/);
  if (!m) return;
  const [, head, body, tail] = m as unknown as [string, string, string, string];
  const lines = body.split("\n");
  let replaced = false;
  for (let i = 0; i < lines.length; i++) {
    const mm = lines[i].match(/^(\s*model:\s*).*?\s*$/);
    if (mm) {
      lines[i] = mm[1] + model;
      replaced = true;
      break;
    }
  }
  if (!replaced) lines.unshift("model: " + model);
  writeFileSync(path, head + lines.join("\n") + tail + text.slice(m[0].length), "utf-8");
}

/**
 * Reproduit les fiches canoniques du noyau dans `~/.opencode/agent/`.
 * La fiche du projet ne sert que de repli si le noyau n'a pas la fiche.
 * Retourne la liste des fiches écrites.
 */
export function syncHomeOpencode(
  project: string,
  core: string,
  home?: string | null,
): string[] {
  const homeAgent = homeAgentDir(home ?? homedir());
  mkdirSync(homeAgent, { recursive: true });
  const projetAgent = join(project, ".opencode", "agent");
  const noyauAgent = join(core, "runtimes", "opencode", "agents");

  const ecrits: string[] = [];
  for (const name of AGENT_FICHES) {
    const projetF = join(projetAgent, name);
    const noyauF = join(noyauAgent, name);
    const src = existsFile(noyauF) ? noyauF : projetF;
    if (!existsFile(src)) continue;
    copyFileSync(src, join(homeAgent, name));
    ecrits.push(name);
  }
  return ecrits;
}

function existsFile(p: string): boolean {
  try {
    return readFileSync(p, "utf-8").length >= 0;
  } catch {
    return false;
  }
}
