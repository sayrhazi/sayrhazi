// CLI install — délègue à engine/install/installer.ts.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { installProject } from "../../engine/install/installer.js";

export function runInstall(
  projectArg: string,
  coreRoot: string,
  opts: { home?: string | null; log?: (line: string) => void } = {},
): number {
  const log = opts.log ?? ((line: string) => console.log(line));
  if (!existsSync(join(coreRoot, "runtimes", "opencode", "templates", "sayrhazi.yaml"))) {
    log("ERREUR : noyau incomplet (templates/sayrhazi.yaml absent).");
    return 2;
  }
  const project = resolve(projectArg);
  if (!existsSync(project)) {
    log("ERREUR : projet introuvable : " + project);
    return 2;
  }
  installProject(project, coreRoot, opts);
  log("Sayrhazi installe dans : " + project);
  log("A completer avant usage : " + join(project, ".opencode", "sayrhazi.yaml"));
  log("Aucun conteneur Docker n'a ete cree. Docker reste une decision du projet applicatif.");
  return 0;
}
