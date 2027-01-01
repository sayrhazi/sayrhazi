// CLI update — délègue à engine/install/updater.ts.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { updateProject } from "../../engine/install/updater.js";

export function runUpdate(
  projectArg: string,
  coreRoot: string,
  opts: { home?: string | null; log?: (line: string) => void } = {},
): number {
  const log = opts.log ?? ((line: string) => console.log(line));
  if (!existsSync(join(coreRoot, "runtimes", "opencode", "templates", "sayrhazi.yaml"))) {
    log("ERREUR : noyau Sayrhazi introuvable (templates/sayrhazi.yaml absent).");
    return 2;
  }
  return updateProject(resolve(projectArg), coreRoot, opts);
}
