// Gestion du .gitignore dans `.opencode/`.
// Le fichier n'est jamais supprimé ; seules les entrées manquantes sont ajoutées.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const OPENCODE_ENTRIES = [
  "node_modules",
  "package.json",
  "package-lock.json",
  "bun.lock",
  ".gitignore",
];
const SAYRHAZI_ENTRIES = ["state/", "backup/"];

/** Crée/met à jour `.opencode/.gitignore`. Retourne les entrées ajoutées. */
export function ensureGitignore(opencodeDir: string): string[] {
  const path = join(opencodeDir, ".gitignore");
  const created = !existsSync(path);
  const existing = new Set<string>();
  if (!created) {
    try {
      for (const line of readFileSync(path, "utf-8").split(/\r?\n/)) {
        const s = line.trim();
        if (s && !s.startsWith("#")) existing.add(s);
      }
    } catch {
 /* repart d'un ensemble vide */
    }
  }

  const toAdd: string[] = [];
  if (created) {
    for (const entry of OPENCODE_ENTRIES) {
      if (!existing.has(entry) && !toAdd.includes(entry)) toAdd.push(entry);
    }
  }
  for (const entry of SAYRHAZI_ENTRIES) {
    if (!existing.has(entry) && !toAdd.includes(entry)) toAdd.push(entry);
  }
  if (toAdd.length === 0) return [];

  try {
    mkdirSync(opencodeDir, { recursive: true });
    appendFileSync(path, created ? "# OpenCode\n" : "\n# Sayrhazi\n", "utf-8");
    for (const entry of toAdd) appendFileSync(path, entry + "\n", "utf-8");
  } catch {
    return [];
  }
  return toAdd;
}
