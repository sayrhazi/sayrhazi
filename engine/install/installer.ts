// Installer Sayrhazi.
// Crée .opencode/agent|resume|history|features|state|backup, recopie les
// agents s'ils sont absents, crée les gabarits seulement s'ils manquent,
// migre une configuration existante avec backup. Ne supprime ni ne
// remplace rapports, historiques ou configuration.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { syncHomeOpencode } from "../agents/agent-sync.js";
import { ensureGitignore } from "./gitignore.js";
import { migrateConfig } from "./updater.js";
import { installSkills } from "../skills/registry.js";
import { backupDir } from "../paths.js";

export interface InstallOptions {
  home?: string | null;
  log?: (line: string) => void;
}

export function installProject(
  project: string,
  core: string,
  opts: InstallOptions = {},
): void {
  const log = opts.log ?? ((line: string) => console.log(line));
  const opencode = join(project, ".opencode");
  const agentTarget = join(opencode, "agent");
  for (const d of [agentTarget, join(opencode, "resume"), join(opencode, "history"), join(opencode, "features"), join(opencode, "state"), join(opencode, "backup")]) {
    mkdirSync(d, { recursive: true });
  }

  const adapterAgents = join(core, "runtimes", "opencode", "agents");
  if (existsSync(adapterAgents)) {
    for (const name of readdirSync(adapterAgents).filter((f) => f.endsWith(".md")).sort()) {
      const dst = join(agentTarget, name);
 // Ne pas écraser les fiches déjà présentes (modèle et réglages utilisateur).
      if (existsSync(dst)) continue;
      copyFileSync(join(adapterAgents, name), dst);
    }
  }

  const templates = join(core, "runtimes", "opencode", "templates");
  const copies: Array<[string, string]> = [
    ["AGENTS.md", join(project, "AGENTS.md")],
    ["sayrhazi.yaml", join(opencode, "sayrhazi.yaml")],
    ["opencode.json", join(opencode, "opencode.json")],
    ["workflow.yaml", join(opencode, "workflow.yaml")],
    ["semgrep.yml", join(opencode, "security", "semgrep.yml")],
  ];
  for (const [name, dest] of copies) {
    if (!existsSync(dest)) {
      mkdirSync(join(dest, ".."), { recursive: true });
      copyFileSync(join(templates, name), dest);
    }
  }

  const [added, backup, mwarns] = migrateConfig(
    join(opencode, "sayrhazi.yaml"),
    join(templates, "sayrhazi.yaml"),
    backupDir(project),
  );
  if (backup) {
    log("Config migree (backup: " + backup + ") :");
    for (const item of added) log("  +" + item);
  }
  for (const warning of mwarns) log("  ALERTE: " + warning);

  try {
    const ecrits = syncHomeOpencode(project, core, opts.home ?? null);
    if (ecrits.length > 0) {
      log(
        "Dossier personnel OpenCode (~/.opencode/agent) synchronise : " +
          ecrits.join(", "),
      );
    }
  } catch (exc) {
    log(
      "Avertissement : synchronisation de ~/.opencode/agent impossible (" +
        `${exc instanceof Error ? exc.message : String(exc)})`,
    );
  }

  ensureGitignore(opencode);

  const models = join(core, "core", "runtime", "models.yaml");
  if (existsSync(models) && !existsSync(join(opencode, "models.yaml"))) {
    copyFileSync(models, join(opencode, "models.yaml"));
  }

  const installedSkills = installSkills(core, project);
  if (installedSkills.length > 0) {
    log("Skills installees : " + installedSkills.join(", "));
  }
}
