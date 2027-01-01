// Contrat de chemins Sayrhazi/OpenCode, en un seul endroit.
// Toute autre occurrence de ".opencode" dans le code doit passer par ici.
import { join } from "node:path";

export const OPENCODE_DIR = ".opencode";

export function opencodeDir(projectRoot: string): string {
  return join(projectRoot, OPENCODE_DIR);
}

export function agentDir(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "agent");
}

export function resumeDir(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "resume");
}

export function historyDir(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "history");
}

export function featuresDir(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "features");
}

export function stateDir(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "state");
}

export function backupDir(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "backup");
}

export function skillsDir(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "skills");
}

export function securityDir(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "security");
}

export function sayrhaziYaml(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "sayrhazi.yaml");
}

export function workflowYaml(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "workflow.yaml");
}

export function opencodeJson(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "opencode.json");
}

export function modelsYaml(projectRoot: string): string {
  return join(opencodeDir(projectRoot), "models.yaml");
}

export function agentsMd(projectRoot: string): string {
  return join(projectRoot, "AGENTS.md");
}

/** Fiches agents du répertoire personnel OpenCode (~/.opencode/agent). */
export function homeAgentDir(home: string): string {
  return join(home, OPENCODE_DIR, "agent");
}

/** Sous-dossiers créés par l'installateur dans .opencode/. */
export const INSTALL_SUBDIRS = [
  "agent",
  "resume",
  "history",
  "features",
  "state",
  "backup",
] as const;
