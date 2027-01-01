// Contrats Sayrhazi — parsing tolérant et validation des rapports/tâches.
// Port TypeScript fidèle de (mêmes messages).
// Référence normative : core/schemas/report.schema.yaml et task.schema.yaml.

export const ROLES = ["architect", "build-front", "build-back", "reviewer", "security", "qa"] as const;

export const TASK_STATUSES = ["À IMPLÉMENTER", "INFORMATIF", "EN COURS", "TERMINÉ", "BLOQUÉ", "VALIDÉ"] as const;

export const ROLE_STATUSES: Record<string, readonly string[]> = {
  architect: ["À IMPLÉMENTER", "INFORMATIF", "VALIDÉ"],
  "build-front": ["EN COURS", "TERMINÉ", "BLOQUÉ"],
  "build-back": ["EN COURS", "TERMINÉ", "BLOQUÉ"],
  reviewer: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES", "CORRECTIONS NÉCESSAIRES"],
  security: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES", "CORRECTIONS NÉCESSAIRES"],
  qa: ["VALIDÉ", "VALIDÉ AVEC RÉSERVES", "CORRECTIONS NÉCESSAIRES", "À COMPLÉTER"],
};

// Compatibilité de lecture : l'ancien couple `build-front` + PROPOSÉ|VALIDÉ.
export const LEGACY_ROLE_STATUSES: Record<string, readonly string[]> = {
  "build-front": ["PROPOSÉ", "VALIDÉ"],
};

export const ROLE_VERDICTS: Record<string, readonly string[]> = {
  "build-front": ["PROPOSÉ", "CONFORME"],
};

export const REQUIRED_REPORT_FIELDS = ["task_id", "agent", "status", "completed_at", "summary"] as const;
export const REQUIRED_TASK_FIELDS = ["task_id", "title", "status"] as const;

export const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,}$/;
const KEY_RE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/;
const ITEM_RE = /^\s*-\s+(.*)$/;

const INDICATOR_ROLES: ReadonlyArray<readonly [string, string]> = [
  ["security_required", "security"],
  ["visual_qa_required", "qa"],
  ["design_required", "build-front"],
];

export const SCOPE_VALUES = ["frontend", "backend", "fullstack"] as const;
export const SCOPE_REQUIRED_ROLES: Record<string, readonly string[]> = {
  frontend: ["build-front"],
  backend: ["build-back"],
  fullstack: ["build-front", "build-back"],
};

export const ROLE_ALIASES: Record<string, string> = {
  "builder-front": "build-front",
  "builder-back": "build-back",
  designer: "build-front",
  builder: "build-back",
  frontend: "build-front",
  backend: "build-back",
};

export function normalizeRole(value: unknown): string {
  const text = String(value ?? "").trim().toLowerCase();
  return ROLE_ALIASES[text] ?? text;
}

export const CONTROL_STATES = ["OK", "KO", "Non requis", "En attente"] as const;
export const CONTROL_NAMES = ["review", "security", "visual_qa", "integrated"] as const;
export const FRONTEND_QA_MODES = ["avant_backend", "apres_integration", "non_requise"] as const;

export type ReportData = Record<string, unknown>;

export function normalizeStatus(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/_/g, " ")
    .replace(/\s+/g, " ");
}

function clean(value: string): string {
  let text = value.trim();
  if (text.length >= 2 && text[0] === text[text.length - 1] && (text[0] === "'" || text[0] === '"')) {
    text = text.slice(1, -1);
  }
  return text.trim();
}

function coerce(value: string): unknown {
  const low = value.toLowerCase();
  if (low === "true") return true;
  if (low === "false") return false;
  if (low === "null" || low === "~") return null;
  return value;
}

function flowList(value: string): unknown[] | null {
  const text = value.trim();
  if (!(text.startsWith("[") && text.endsWith("]"))) return null;
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map((p) => coerce(clean(p)));
}

function flowMap(value: string): Record<string, unknown> | null {
  const text = value.trim();
  if (!(text.startsWith("{") && text.endsWith("}"))) return null;
  const inner = text.slice(1, -1).trim();
  if (!inner) return {};
  const result: Record<string, unknown> = {};
  for (const part of inner.split(",")) {
    const idx = part.indexOf(":");
    if (idx < 0) return null;
    result[clean(part.slice(0, idx))] = coerce(clean(part.slice(idx + 1)));
  }
  return result;
}

/**
 * Parse tolérant d'un rapport/tâche : lignes `clé: valeur`, listes `- `
 * ou `[a, b]`. Titres `#`, lignes libres et puces hors clé ignorés.
 * Première occurrence gagne. Le BOM UTF-8 est ignoré.
 */
export function parseReport(text: string): ReportData {
  const data: ReportData = {};
  let pendingKey: string | null = null;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) {
      pendingKey = null;
      continue;
    }
    const item = raw.match(ITEM_RE);
    if (item && pendingKey && !(pendingKey in data)) {
      (data[pendingKey] as unknown[]).push(coerce(clean(item[1])));
      continue;
    }
    const match = raw.match(KEY_RE);
    pendingKey = null;
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (key in data) continue;
    const value = match[2].trim();
    if (value === "") {
      data[key] = [];
      pendingKey = key;
      continue;
    }
    const flow = flowList(value);
    if (flow !== null) {
      data[key] = flow;
      continue;
    }
    const mapping = flowMap(value);
    data[key] = mapping !== null ? mapping : coerce(clean(value));
  }
  return data;
}

const ISO_RE =
  /^\d{4}-\d{2}-\d{2}([Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function parseMoment(value: unknown): boolean {
  const text = String(value ?? "")
    .trim()
    .replace(/^["']|["']$/g, "");
  if (!ISO_RE.test(text)) return false;
  return !Number.isNaN(Date.parse(text));
}

function pyList(values: readonly string[]): string {
  return `[${values.map((v) => `'${v}'`).join(", ")}]`;
}

function isMissing(data: ReportData, field: string): boolean {
  if (!(field in data)) return true;
  const v = data[field];
  return v === "" || v === null || v === undefined || (Array.isArray(v) && v.length === 0);
}

export function validateReport(data: ReportData): string[] {
  const errors: string[] = [];
  for (const field of REQUIRED_REPORT_FIELDS) {
    if (isMissing(data, field)) errors.push(`champ requis manquant \`${field}\``);
  }
  const taskID = data["task_id"];
  if (taskID && !TASK_ID_RE.test(String(taskID))) {
    errors.push(
      `task_id \`${String(taskID)}\` instable (lettres/chiffres/._-, min 3 caracteres)`,
    );
  }
  const agentRaw = String(data["agent"] ?? "").trim().toLowerCase();
  const agent = normalizeRole(agentRaw);
  if (agent && !(ROLES as readonly string[]).includes(agent)) {
    errors.push(`agent \`${String(data["agent"])}\` inconnu (attendu : ${pyList(ROLES)})`);
  }
  const status = data["status"];
  if (status && (ROLES as readonly string[]).includes(agent)) {
    const allowed = [
      ...(ROLE_STATUSES[agent] ?? []),
      ...(LEGACY_ROLE_STATUSES[agent] ?? []),
    ];
    if (!allowed.includes(normalizeStatus(status))) {
      errors.push(
        `status \`${String(status)}\` non autorise pour ${agent} (attendu : ${pyList(allowed)})`,
      );
    }
  }
  const verdict = data["verdict"];
  if (verdict !== undefined && verdict !== null && (ROLES as readonly string[]).includes(agent)) {
    const allowedVerdicts = ROLE_VERDICTS[agent];
    if (!allowedVerdicts) {
      errors.push(`verdict \`${String(verdict)}\` non supporte pour ${agent}`);
    } else if (!allowedVerdicts.includes(normalizeStatus(verdict))) {
      errors.push(
        `verdict \`${String(verdict)}\` non autorise pour ${agent} ` +
          `(attendu : ${pyList(allowedVerdicts)})`,
      );
    }
  }
  const completed = data["completed_at"];
  if (completed && !parseMoment(completed)) {
    errors.push(`completed_at \`${String(completed)}\` non ISO 8601`);
  }
  const version = data["version"];
  if (version && parseMoment(version)) {
    errors.push("champ `version` horodatage refuse, utiliser `completed_at`");
  }
  const nextAgents = data["next_agents"];
  if (nextAgents) {
    const names = Array.isArray(nextAgents) ? nextAgents : [nextAgents];
    for (const name of names) {
      if (!(ROLES as readonly string[]).includes(normalizeRole(name))) {
        errors.push(`next_agents \`${String(name)}\` inconnu (attendu : ${pyList(ROLES)})`);
      }
    }
  }
  return errors;
}

export function validateTask(data: ReportData): string[] {
  const errors: string[] = [];
  for (const field of REQUIRED_TASK_FIELDS) {
    if (isMissing(data, field)) errors.push(`champ requis manquant \`${field}\``);
  }
  const taskID = data["task_id"];
  if (taskID && !TASK_ID_RE.test(String(taskID))) {
    errors.push(
      `task_id \`${String(taskID)}\` instable (lettres/chiffres/._-, min 3 caracteres)`,
    );
  }
  const status = data["status"];
  if (status && !(TASK_STATUSES as readonly string[]).includes(normalizeStatus(status))) {
    errors.push(`status \`${String(status)}\` non autorise (attendu : ${pyList(TASK_STATUSES)})`);
  }
  const required = data["agents_required"];
  let agentsNorm: string[] = [];
  if (required !== undefined && required !== null) {
    const agents = Array.isArray(required) ? required : [required];
    agentsNorm = agents.map((a) => normalizeRole(a));
    for (const name of agents) {
      if (!(ROLES as readonly string[]).includes(normalizeRole(name))) {
        errors.push(
          `agents_required \`${String(name)}\` inconnu (attendu : ${pyList(ROLES)})`,
        );
      }
    }
    for (const [indicator, role] of INDICATOR_ROLES) {
      if (data[indicator] === true && !agentsNorm.includes(role)) {
        errors.push(`${indicator}: true exige \`${role}\` dans agents_required`);
      }
    }
  }
  const scope = data["scope"];
  if (scope !== undefined && scope !== null) {
    if (!(SCOPE_VALUES as readonly string[]).includes(String(scope).trim())) {
      errors.push(`scope \`${String(scope)}\` invalide (attendu : ${pyList(SCOPE_VALUES)})`);
    } else {
      for (const role of SCOPE_REQUIRED_ROLES[String(scope).trim()] ?? []) {
        if (!agentsNorm.includes(role)) {
          errors.push(`scope \`${String(scope)}\` exige \`${role}\` dans agents_required`);
        }
      }
    }
  }
  const frontendQA = data["frontend_qa"];
  if (
    frontendQA !== undefined &&
    frontendQA !== null &&
    !(FRONTEND_QA_MODES as readonly string[]).includes(String(frontendQA).trim())
  ) {
    errors.push(
      `frontend_qa \`${String(frontendQA)}\` invalide (attendu : ${pyList(FRONTEND_QA_MODES)})`,
    );
  }
  const correction = data["correction_agent"];
  if (correction !== undefined && correction !== null) {
    const names = Array.isArray(correction) ? correction : [correction];
    for (const name of names) {
      if (!(ROLES as readonly string[]).includes(normalizeRole(name))) {
        errors.push(
          `correction_agent \`${String(name)}\` inconnu (attendu : ${pyList(ROLES)})`,
        );
      }
    }
  }
  const replay = data["controls_to_replay"];
  if (replay !== undefined && replay !== null) {
    const names = Array.isArray(replay) ? replay : [replay];
    for (const name of names) {
      if (!(CONTROL_NAMES as readonly string[]).includes(String(name).trim())) {
        errors.push(
          `controls_to_replay \`${String(name)}\` inconnu (attendu : ${pyList(CONTROL_NAMES)})`,
        );
      }
    }
  }
  const reprise = data["reprise"];
  if (reprise !== undefined && reprise !== null && !TASK_ID_RE.test(String(reprise).trim())) {
    errors.push(`reprise \`${String(reprise)}\` invalide (jeton stable attendu)`);
  }
  const controls = data["controls"];
  if (controls !== undefined && controls !== null) {
    if (typeof controls !== "object" || Array.isArray(controls)) {
      errors.push("controls doit etre un mapping nom_controle -> etat");
    } else {
      for (const [name, etat] of Object.entries(controls as Record<string, unknown>)) {
        if (!(CONTROL_STATES as readonly string[]).includes(String(etat).trim())) {
          errors.push(
            `controle ${name}: etat \`${String(etat)}\` invalide (attendu : ${pyList(CONTROL_STATES)})`,
          );
        }
      }
    }
  }
  const controlsRequired = data["controls_required"];
  if (controlsRequired !== undefined && controlsRequired !== null) {
    const requiredList = Array.isArray(controlsRequired)
      ? controlsRequired
      : [controlsRequired];
    const controlsMap =
      controls && typeof controls === "object" && !Array.isArray(controls)
        ? (controls as Record<string, unknown>)
        : null;
    for (const rawName of requiredList) {
      const name = String(rawName).trim();
      if (!(CONTROL_NAMES as readonly string[]).includes(name)) {
        errors.push(`controle requis \`${name}\` inconnu (attendu : ${pyList(CONTROL_NAMES)})`);
      } else {
        const etat = controlsMap ? controlsMap[name] : undefined;
        if (etat === undefined || etat === null || String(etat).trim() === "En attente") {
          errors.push(`controle requis \`${name}\` est en attente (n'est pas encore OK)`);
        } else if (String(etat).trim() === "Non requis") {
          errors.push(
            `controle requis \`${name}\` ne peut pas etre marque 'Non requis'`,
          );
        }
      }
    }
  }
  return errors;
}

export interface CheckTransitionInput {
  expectedAgent: string;
  expectedTaskId: string;
  allowedStatuses?: readonly string[];
  outputText?: string | null;
}

/** Points 3/4/5/7 du contrat avant transition. Retourne les violations. */
export function checkTransition(data: ReportData, input: CheckTransitionInput): string[] {
  const errors: string[] = [];
  if (String(data["task_id"] ?? "").trim() !== input.expectedTaskId) {
    errors.push(
      `task_id \`${String(data["task_id"])}\` != tache active ${input.expectedTaskId} (point 3)`,
    );
  }
  const expected = normalizeRole(input.expectedAgent);
  if (normalizeRole(data["agent"] ?? "") !== expected) {
    errors.push(
      `agent \`${String(data["agent"])}\` != role attendu ${input.expectedAgent} (point 5)`,
    );
  }
  const allowed =
    input.allowedStatuses ??
    [...(ROLE_STATUSES[expected] ?? []), ...(LEGACY_ROLE_STATUSES[expected] ?? [])];
  const allowedNorm = allowed.map((s) => normalizeStatus(s));
  if (!allowedNorm.includes(normalizeStatus(data["status"] ?? ""))) {
    errors.push(
      `status \`${String(data["status"])}\` non autorise pour cette transition (point 4)`,
    );
  }
  if (input.outputText !== undefined && input.outputText !== null) {
    if (!input.outputText.includes(input.expectedTaskId)) {
      errors.push("rapport de sortie absent ou sans le task_id actif (point 7)");
    }
  }
  return errors;
}
