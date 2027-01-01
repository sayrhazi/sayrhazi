// Compatibilité noyau / projet installé.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const VERSION_RE = /^\s*version:\s*"([^"]+)"/m;

export function readVersion(yamlPath: string): string | null {
  try {
    const m = readFileSync(yamlPath, "utf-8").match(VERSION_RE);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

export interface ResolveResult {
  installed: string | null;
  latest: string | null;
  status: "up-to-date" | "update-available" | "unknown";
}

export function resolveCompat(project: string, root: string): ResolveResult {
  const latest = readVersion(join(root, "runtimes", "opencode", "templates", "sayrhazi.yaml"));
  const installed = readVersion(join(project, ".opencode", "sayrhazi.yaml"));
  if (installed === null || latest === null) {
    return { installed, latest, status: "unknown" };
  }
  return {
    installed,
    latest,
    status: installed === latest ? "up-to-date" : "update-available",
  };
}

export function coreRootComplete(root: string): boolean {
  return existsSync(join(root, "runtimes", "opencode", "templates", "sayrhazi.yaml"));
}
