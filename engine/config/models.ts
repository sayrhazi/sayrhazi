// Fenêtres de contexte déclarées des modèles (registre tolérant).
// Port de load_model_limits ) : le registre du noyau
// d'abord, puis celui du projet qui surcharge par modèle.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function loadModelLimits(
  projectRoot: string,
  kernelRootDir: string,
): Record<string, number> {
  const candidates = [
    join(kernelRootDir, "core", "runtime", "models.yaml"),
    join(projectRoot, ".opencode", "models.yaml"),
  ];
  const limits: Record<string, number> = {};
  for (const path of candidates) {
    let text: string;
    try {
      text = readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
    } catch {
      continue;
    }
    let current: string | null = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim().startsWith("#") ? "" : raw.split("#")[0].trimEnd();
      if (!line.trim()) continue;
      const head = line.match(/^\s{2}(\S+):\s*$/);
      if (head) {
        current = head[1].replace(/^["']|["']$/g, "");
        continue;
      }
      const ctx = line.match(/^\s+context_tokens\s*:\s*(\S+)/);
      if (ctx && current) {
        const value = Number.parseInt(ctx[1].replace(/^["']|["']$/g, ""), 10);
        if (Number.isFinite(value) && value > 0) limits[current] = value;
        current = null;
      }
    }
  }
  return limits;
}
