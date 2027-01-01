// CLI remove — retrait prudent de l'intégration Sayrhazi.
// seuls les fichiers pilotés
// par le noyau sont supprimés ; rapports, historique, configuration et
// skills locales ne sont jamais touchés.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { MANIFEST_NAME, loadManifest } from "../../engine/skills/registry.js";

const NUCLEUS_DIRS = ["static", "state"] as const;

function skillsTargets(opencode: string): string[] {
  const targets: string[] = [];
  const skillsRoot = join(opencode, "skills");
  for (const key of loadManifest(skillsRoot)) {
    const path = join(skillsRoot, key);
    if (existsSync(path)) targets.push(path);
  }
  const manifest = join(skillsRoot, MANIFEST_NAME);
  if (existsSync(manifest)) targets.push(manifest);
  return targets;
}

export function noyauTargets(opencode: string): string[] {
  const targets: string[] = [];
  for (const name of NUCLEUS_DIRS) {
    const path = join(opencode, name);
    if (existsSync(path)) targets.push(path);
  }
  targets.push(...skillsTargets(opencode));
  return targets;
}

export function runRemove(
  projectArg: string,
  opts: { yes?: boolean; log?: (line: string) => void } = {},
): number {
  const log = opts.log ?? ((line: string) => console.log(line));
  const root = resolve(projectArg);
  const opencode = join(root, ".opencode");
  if (!existsSync(opencode)) {
    log("Rien a retirer (dossier .opencode/ absent).");
    return 3;
  }
  const targets = noyauTargets(opencode);
  if (targets.length === 0) {
    log("Rien a retirer (aucun fichier noyau trouve).");
    return 3;
  }

  log("Fichiers noyau concernes :");
  for (const t of targets) {
    const kind = existsSync(t) && !existsSync(join(t, "..")) ? "" : "";
    void kind;
    let isDir = false;
    try {
      isDir = readdirSync(t).length >= 0 && !t.endsWith(".yaml");
    } catch {
      isDir = false;
    }
    log(`  ${relative(root, t).split("\\").join("/")} [${isDir ? "dossier" : "fichier"}]`);
  }
  log("");
  log("JAMAIS touches : agent/, resume/, history/, backup/, features/,");
  log("skills/local/, sayrhazi.yaml, workflow.yaml, models.yaml, opencode.json, AGENTS.md,");
  log("node_modules/, package.json, package-lock.json, bun.lock, .gitignore.");

  if (!opts.yes) {
    log("");
    log("Simulation : relancez avec --yes pour supprimer.");
    return 0;
  }

  let removed = 0;
  for (const t of targets) {
    try {
      rmSync(t, { recursive: true, force: true });
      removed += 1;
    } catch (exc) {
      log(
        `ERREUR retirant ${relative(root, t).split("\\").join("/")} : ${String(exc)}`,
      );
      return 2;
    }
  }
  log(`Retires : ${removed} fichier/dossier(s).`);
  log("Pour reinstaller : lancez 'sayrhazi .' depuis le projet.");
  return 0;
}
