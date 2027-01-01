// CLI info — noyau + projet installé (informatif, jamais bloquant).
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { banner } from "../../engine/version/banner.js";
import { resolveCompat } from "../../engine/version/resolver.js";

export function runInfo(
  projectArg: string,
  coreRoot: string,
  log: (line: string) => void = (line) => console.log(line),
): number {
  const project = resolve(projectArg);
  const info = resolveCompat(project, coreRoot);
  log(banner(coreRoot, "info sayrhazi", Boolean(process.stdout.isTTY)));
  log("noyau : " + (info.latest ?? "(inconnu)"));
  const agentsDir = join(coreRoot, "runtimes", "opencode", "agents");
  const adapters = existsSync(agentsDir)
    ? readdirSync(agentsDir)
        .filter((f) => f.endsWith(".md"))
        .map((f) => f.replace(/\.md$/, ""))
        .sort()
    : [];
  log("adaptateurs : " + adapters.join(", "));
  log("projet : " + project);
  log("version installee : " + (info.installed ?? "(absente)"));
  log("statut : " + info.status);
  const opencode = join(project, ".opencode");
  for (const name of ["resume", "history", "features"]) {
    const dir = join(opencode, name);
    const present = existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => {
            try {
              return statSync(join(dir, f)).isFile();
            } catch {
              return false;
            }
          })
          .sort()
      : [];
    log(name + " : " + (present.length > 0 ? present.join(", ") : "(vide/absent)"));
  }
  return 0;
}
