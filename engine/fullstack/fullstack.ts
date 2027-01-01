// Artefact partagé .opencode/resume/fullstack.txt.
// Port TypeScript fidèle de .
// Règle : chaque agent ne met à jour que sa propre section.
import { readFileSync, writeFileSync } from "node:fs";

export const SECTION_AGENT: Record<string, string> = {
  frontend: "build-front",
  backend: "build-back",
};

export const LEGACY_SECTION_AGENTS: Record<string, readonly string[]> = {
  frontend: ["build-front", "frontend"],
  backend: ["build-back", "backend"],
};

export const SECTION_STATUSES = ["EN COURS", "TERMINÉ", "BLOQUÉ"] as const;
export const VALID_SECTIONS = ["frontend", "backend"] as const;

const SECTION_HEADER_RE = /^## Étape (frontend|backend)(?:\s*-\s*.+)?$/;

export class FullstackError extends Error {}

export type FullstackHeaders = Record<string, string>;
export type FullstackSections = Record<string, string[]>;

function splitSections(text: string): [FullstackHeaders, FullstackSections] {
  const headers: FullstackHeaders = {};
  const sections: FullstackSections = { frontend: [], backend: [] };
  let current: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const match = raw.trim().match(SECTION_HEADER_RE);
    if (match) {
      current = match[1];
      continue;
    }
    if (current === null) {
      if (raw.includes(":") && !raw.trim().startsWith("- ")) {
        const idx = raw.indexOf(":");
        headers[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
      }
    } else {
      sections[current].push(raw);
    }
  }
  return [headers, sections];
}

export function readFullstack(path: string): [FullstackHeaders, FullstackSections] {
  let text: string;
  try {
    text = readFileSync(path, "utf-8").replace(/^\uFEFF/, "");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [{}, { frontend: [], backend: [] }];
    }
    throw new FullstackError(`illisible : ${String(err)}`);
  }
  return splitSections(text);
}

export function writeFullstack(
  path: string,
  headers: FullstackHeaders,
  sections: FullstackSections,
  titles: Record<string, string> = {},
): void {
 // Le fichier est lu par le parseur historique : normaliser en LF à l'écriture.
  const lines: string[] = [];
  for (const key of ["task_id", "scope", "status"]) {
    if (key in headers) lines.push(`${key}: ${headers[key]}`);
  }
  for (const [key, value] of Object.entries(headers)) {
    if (!["task_id", "scope", "status"].includes(key)) lines.push(`${key}: ${value}`);
  }
  lines.push("");
  for (const section of VALID_SECTIONS) {
    const fallback = `## Étape ${section} - ${section === "frontend" ? "Ali" : "Bamse"}`;
    lines.push(titles[section] || fallback);
    lines.push(...(sections[section] ?? []));
    lines.push("");
  }
  writeFileSync(path, lines.join("\n") + "\n", "utf-8");
}

export function updateSection(
  path: string,
  section: string,
  newLines: string[],
): [FullstackHeaders, FullstackSections] {
  if (!(VALID_SECTIONS as readonly string[]).includes(section)) {
    throw new FullstackError(`section inconnue : ${section}`);
  }
  const titles: Record<string, string> = {};
  try {
    for (const raw of readFileSync(path, "utf-8").split(/\r?\n/)) {
      const match = raw.trim().match(SECTION_HEADER_RE);
      if (match) titles[match[1]] = raw.trim();
    }
  } catch {
 /* titres par défaut */
  }
  const [headers, sections] = readFullstack(path);
  sections[section] = [...newLines];
  writeFullstack(path, headers, sections, titles);
  return [headers, sections];
}

export function validateFullstack(
  headers: FullstackHeaders,
  sections: FullstackSections,
): string[] {
  const errors: string[] = [];
  const taskId = headers["task_id"] ?? "";
  if (!taskId) errors.push("task_id manquant dans l'en-tête de fullstack.txt");
  const scope = headers["scope"] ?? "";
  if (scope !== "fullstack") {
    errors.push(`scope doit valoir 'fullstack' (reçu : '${scope}')`);
  }
  for (const name of VALID_SECTIONS) {
    const lines = sections[name] ?? [];
    const agentLine = lines.find((l) => l.trim().startsWith("agent:"));
    if (agentLine === undefined) {
      errors.push(`section ${name} : champ 'agent' manquant`);
    } else {
      const value = agentLine
        .slice(agentLine.indexOf(":") + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (!LEGACY_SECTION_AGENTS[name].includes(value)) {
        errors.push(
          `section ${name} : agent \`${value}\` inconnu (attendu : [${LEGACY_SECTION_AGENTS[name].map((a) => `'${a}'`).join(", ")}])`,
        );
      }
    }
    const statusLine = lines.find((l) => l.trim().startsWith("stage_status:"));
    if (statusLine === undefined) {
      errors.push(`section ${name} : champ 'stage_status' manquant`);
    } else {
      const value = statusLine
        .slice(statusLine.indexOf(":") + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (!(SECTION_STATUSES as readonly string[]).includes(value)) {
        errors.push(
          `section ${name} : stage_status \`${value}\` inconnu (attendu : [${SECTION_STATUSES.map((s) => `'${s}'`).join(", ")}])`,
        );
      }
    }
  }
  return errors;
}
