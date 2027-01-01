// Archivage conditionnel et idempotent des artefacts fullstack.
// Port TypeScript fidèle de .
// Lecture : .opencode/resume/fullstack.txt
// Écriture : .opencode/history/fullstack-log.md (cumulatif, une entrée par task_id)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { nowIso } from "../state/state.js";

const TASK_ID_LINE_RE = /^## Tâche (\S+)$/gm;

export function archivePath(projectRoot: string): string {
  return join(projectRoot, ".opencode", "history", "fullstack-log.md");
}

export function resumePath(projectRoot: string): string {
  return join(projectRoot, ".opencode", "resume", "fullstack.txt");
}

export function readArchive(projectRoot: string): string {
  try {
    return readFileSync(archivePath(projectRoot), "utf-8");
  } catch {
    return "";
  }
}

export function isArchived(projectRoot: string, taskId: string): boolean {
  return archiveEntries(projectRoot).includes(taskId);
}

export function archiveEntries(projectRoot: string): string[] {
  const content = readArchive(projectRoot);
  return [...content.matchAll(TASK_ID_LINE_RE)].map((m) => m[1]);
}

export function buildEntry(
  taskId: string,
  fullstackText: string,
  controls?: Record<string, string> | null,
  hadjiVerdict?: string | null,
): string {
  const lines: string[] = [];
  lines.push(`## Tâche ${taskId}`);
  lines.push(`Archivé le : ${nowIso()}`);
  lines.push("");
  lines.push("### Artefact fullstack.txt (état final validé)");
  lines.push("```text");
  lines.push(fullstackText.trimEnd());
  lines.push("```");
  lines.push("");
  if (controls) {
    lines.push("### Contrôles requis");
    for (const [name, etat] of Object.entries(controls).sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`- ${name}: ${etat}`);
    }
    lines.push("");
  }
  if (hadjiVerdict) {
    lines.push(`### Verdict qualité (Hadji) : ${hadjiVerdict}`);
    lines.push("");
  }
  lines.push("---");
  lines.push("");
  return lines.join("\n");
}

export function archiveFullstack(
  projectRoot: string,
  taskId: string,
  controls?: Record<string, string> | null,
  hadjiVerdict?: string | null,
): [boolean, string] {
  if (isArchived(projectRoot, taskId)) {
    return [true, `${taskId} deja archive (aucune entree dupliquee).`];
  }
  const resume = resumePath(projectRoot);
  let fullstackText: string;
  try {
    fullstackText = readFileSync(resume, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [false, `${resume} absent : impossible d'archiver.`];
    }
    return [false, `lecture de ${resume} impossible : ${String(err)}`];
  }

  const entry = buildEntry(taskId, fullstackText, controls, hadjiVerdict);
  const path = archivePath(projectRoot);
  try {
    mkdirSync(dirname(path), { recursive: true });
    const existing = existsSync(path) ? readFileSync(path, "utf-8") : "";
    writeFileSync(path, existing.trimEnd() + "\n\n" + entry + "\n", "utf-8");
  } catch (err) {
    return [false, `ecriture de l'archive impossible : ${String(err)}`];
  }
  return [true, `${taskId} archive dans ${path}.`];
}

export function validateArchiveConditions(
  controls: Record<string, string> | null | undefined,
  hadjiVerdict: string | null | undefined,
  requiredControls: string[],
): string[] {
  const errors: string[] = [];
  for (const name of requiredControls) {
    const etat = (controls ?? {})[name];
    if (etat === undefined || etat === null) {
      errors.push(`controle requis \`${name}\` absent`);
    } else if (String(etat).trim() !== "OK") {
      errors.push(`controle requis \`${name}\` n'est pas OK (etat : ${String(etat)})`);
    }
  }
  if (hadjiVerdict === null || hadjiVerdict === undefined || String(hadjiVerdict).trim() !== "OK") {
    errors.push("verdict qualité de Hadji absent ou non OK");
  }
  return errors;
}
