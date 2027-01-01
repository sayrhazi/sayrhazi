// Adaptation des événements OpenCode v2 vers le protocole interne du
// dashboard Sayrhazi (les `kind` que le front consomme déjà, format
// historique du traducteur `_translate_opencode_event`).
//
// Entrée : objets d'événement tels que produits par
// `client.event.subscribe` (@opencode/client) — {id, type, data, ...}.
// Formes vérifiées sur captures réelles 2.7.0 (phases 0/3,
// tests/fixtures/events-v2/) ; les formes non capturées (retry,
// échec d'exécution, permission/formulaire) sont lues de façon
// défensive et marquées « à prouver en réel » en commentaire.
import { formatMs } from "../shared/opencode-db.js";

export interface InternalEvent {
  kind: string;
  sessionID?: string;
  [key: string]: unknown;
}

export interface LegacyEvent {
  type: string;
  properties: Record<string, unknown>;
}

export interface ToolState {
  name: string;
  inputText: string;
  input: Record<string, unknown>;
  output: string;
  error: string;
}

type RawRecord = Record<string, any>;

function asRecord(value: unknown): RawRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RawRecord)
    : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

/** Diff unifié minimal (contexte 3 lignes), pour les outils d'édition. */
export function unifiedDiff(filePath: string, oldText: string, newText: string): string {
  if (!oldText || !newText) return "";
  const a = oldText.split("\n");
  const b = newText.split("\n");
  const n = a.length;
  const m = b.length;
  if (n * m > 400_000) return "";
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  type Op = { tag: " " | "-" | "+"; line: string; aIndex: number; bIndex: number };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ tag: " ", line: a[i], aIndex: i, bIndex: j });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ tag: "-", line: a[i], aIndex: i, bIndex: j });
      i++;
    } else {
      ops.push({ tag: "+", line: b[j], aIndex: i, bIndex: j });
      j++;
    }
  }
  while (i < n) ops.push({ tag: "-", line: a[i++], aIndex: i - 1, bIndex: j });
  while (j < m) ops.push({ tag: "+", line: b[j++], aIndex: i, bIndex: j - 1 });

  const CONTEXT = 3;
  const chunks: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];
  let k = 0;
  while (k < ops.length) {
 // Sauter au prochain changement.
    while (k < ops.length && ops[k].tag === " ") k++;
    if (k >= ops.length) break;
    const start = Math.max(0, k - CONTEXT);
    let end = k;
    let lastChange = k;
    while (end < ops.length) {
      if (ops[end].tag !== " ") lastChange = end;
      if (end - lastChange > CONTEXT * 2) break;
      end++;
    }
    const hunk = ops.slice(start, Math.min(ops.length, lastChange + CONTEXT + 1));
    const aStart = hunk[0].tag === "+" ? hunk[0].aIndex : hunk[0].aIndex + 1;
    const bStart = hunk[0].tag === "-" ? hunk[0].bIndex : hunk[0].bIndex + 1;
    const aLen = hunk.filter((o) => o.tag !== "+").length;
    const bLen = hunk.filter((o) => o.tag !== "-").length;
    chunks.push(`@@ -${aStart},${aLen} +${bStart},${bLen} @@`);
    for (const op of hunk) chunks.push(op.tag + op.line);
    k = lastChange + CONTEXT + 1;
  }
  return chunks.length > 2 ? chunks.join("\n") : "";
}

function inputRecord(input: unknown): Record<string, unknown> {
  return asRecord(input) ?? {};
}

function toolFilePath(input: Record<string, unknown>): string {
  for (const key of ["filePath", "file", "file_path", "path"]) {
    const v = input[key];
    if (typeof v === "string" && v) return v;
  }
  return "";
}

function toolParamsText(input: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of ["limit", "offset"]) {
    if (input[key] !== undefined && input[key] !== null) parts.push(`${key}=${String(input[key])}`);
  }
  for (const key of ["pattern", "include", "output_mode", "path"]) {
    const v = input[key];
    if (v !== undefined && v !== null) parts.push(`${key}=${String(v)}`);
  }
  return parts.join(", ");
}

function todosList(name: string, input: Record<string, unknown>): unknown {
  if (!["todowrite", "todo_write", "todo"].includes(name.toLowerCase())) return null;
  const raw = input["todos"];
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((item) => item && typeof item === "object")
    .map((item) => {
      const r = item as Record<string, unknown>;
      return {
        content: str(r["content"]),
        status: str(r["status"]) || "pending",
        priority: str(r["priority"]),
      };
    });
}

function toolContentFor(name: string, input: Record<string, unknown>, output: string): string {
  const key = name.toLowerCase();
  if (key === "bash") {
    const parts: string[] = [];
    if (input["command"]) parts.push(`$ ${String(input["command"])}`);
    if (output) parts.push(output);
    return parts.join("\n");
  }
  if (key === "grep" || key === "glob") {
    const lines: string[] = [];
    if (input["pattern"]) lines.push(`Motif : ${String(input["pattern"])}`);
    if (input["include"]) lines.push(`Filtre : ${String(input["include"])}`);
    if (input["output_mode"]) lines.push(`Affichage : ${String(input["output_mode"])}`);
    if (input["path"]) lines.push(`Chemin : ${String(input["path"])}`);
    return lines.join("\n");
  }
  const knownEmpty = ["read", "edit", "write", "patch", "list", "lsp", "question"];
  if (key.startsWith("playwright") || !knownEmpty.includes(key)) {
    const chunks: string[] = [];
    if (Object.keys(input).length > 0) {
      chunks.push("Parametres :\n" + JSON.stringify(input, null, 2));
    }
    if (output.trim()) chunks.push("Resultat :\n" + output);
    let text = chunks.join("\n\n");
    if (text.length > 4000) text = text.slice(0, 4000) + "\n... (tronque)";
    return text;
  }
  return "";
}

export function buildToolItem(
  callID: string,
  state: ToolState,
  status: "pending" | "running" | "completed" | "error",
  partID: string,
): Record<string, unknown> {
  const input = state.input;
  const filePath = toolFilePath(input);
  const oldContent = str(input["oldString"]);
  const newContent = str(input["newString"] ?? input["content"]);
  const diffContent =
    oldContent && newContent ? unifiedDiff(filePath, oldContent, newContent) : "";
  return {
    kind: "tool",
    tool: state.name,
    file: filePath,
    directory: false,
    source_path: "",
    params: toolParamsText(input),
    url: "",
    mime: "",
    todos: todosList(state.name, input),
    state: status,
    call_id: callID,
    old_content: oldContent,
    new_content: newContent,
    diff_content: diffContent,
    tool_content: toolContentFor(state.name, input, state.output),
    additions: null,
    deletions: null,
    error: state.error,
    duration: "",
    part_id: partID,
  };
}

function extractErrorFields(rawError: unknown): {
  name: string;
  statusCode: unknown;
  message: string;
  isRetryable: boolean;
  responseBody: string;
} {
  const err = asRecord(rawError) ?? {};
  const data = asRecord(err["data"]) ?? {};
  return {
    name: str(err["name"]) || "UnknownError",
    statusCode: data["statusCode"] ?? err["statusCode"] ?? null,
    message: str(data["message"] ?? err["message"] ?? err["name"] ?? ""),
    isRetryable: Boolean(data["isRetryable"] ?? err["isRetryable"] ?? false),
    responseBody: str(data["responseBody"] ?? err["responseBody"] ?? ""),
  };
}

export interface BannerQuestion {
  key: string;
  type: string;
  question: string;
  header: string;
  options: Array<{ label: string; description?: string; value: string }>;
  multiple: boolean;
  custom: boolean;
}

/**
 * FormInfo v2 (`fields`) -> questions du bandeau historique du dashboard
 * (`questions: [{question, header, options, multiple, custom}]`).
 * Le champ `key` et la `value` des options sont conservés pour construire
 * la réponse mappée par clé/valeur à l'envoi.
 */
export function formToQuestions(form: unknown): BannerQuestion[] {
  const f = asRecord(form) ?? {};
  const fields = Array.isArray(f["fields"]) ? f["fields"] : [];
  const out: BannerQuestion[] = [];
  for (const rawField of fields) {
    const field = asRecord(rawField);
    if (!field || field["hidden"] === true) continue;
    const type = str(field["type"]) || "string";
    const optionsRaw = Array.isArray(field["options"]) ? field["options"] : [];
    const options = optionsRaw
      .map((o) => {
        const r = asRecord(o) ?? {};
        return {
          label: str(r["label"] ?? r["value"]),
          ...(str(r["description"]) ? { description: str(r["description"]) } : {}),
          value: str(r["value"] ?? r["label"]),
        };
      })
      .filter((o) => o.label);
    const maxItems = typeof field["maxItems"] === "number" ? (field["maxItems"] as number) : null;
    out.push({
      key: str(field["key"]),
      type,
      question: str(field["description"] || field["title"] || field["key"]),
      header: str(field["title"] || field["description"] || field["key"]),
      options,
      multiple: type === "multiselect" && maxItems !== 1,
      custom: field["custom"] !== false,
    });
  }
  return out;
}

export class SseAdapter {
  private readonly filterSessionID?: string;
  private readonly messageAgents = new Map<string, string>();
  private readonly tools = new Map<string, ToolState>();
  private readonly reasoningStarts = new Map<string, number>();

  constructor(filterSessionID?: string) {
    this.filterSessionID = filterSessionID;
  }

  reset(): void {
    this.messageAgents.clear();
    this.tools.clear();
    this.reasoningStarts.clear();
  }

 /** Adapte un événement v2 vers les kinds internes du dashboard. */
  adapt(raw: unknown): InternalEvent[] {
    const event = asRecord(raw);
    if (!event) return [];
    const type = str(event["type"]);
    const data = asRecord(event["data"]) ?? {};
    const sessionID = str(data["sessionID"] || event["durable"]?.aggregateID || "");
    const created = typeof event["created"] === "number" ? (event["created"] as number) : null;

    if (this.filterSessionID && sessionID && sessionID !== this.filterSessionID) {
      return [];
    }
    if (this.filterSessionID && !sessionID && type !== "server.connected") {
 // Sans session identifiable et avec filtre actif : rien à relayer.
      if (type.startsWith("session.")) return [];
    }

    const messageID = str(data["assistantMessageID"] || data["messageID"] || "");
    const ordinal = typeof data["ordinal"] === "number" ? data["ordinal"] : 0;

    switch (type) {
      case "server.connected":
      case "session.instructions.updated":
      case "session.inbox.enqueued":
      case "session.inbox.delivered":
      case "session.inbox.cancelled":
      case "session.usage.updated":
      case "session.step.streamed":
      case "session.tool.durable":
      case "session.tool.progress":
        return [];

      case "session.execution.started":
        return [{ kind: "busy", sessionID }];

      case "session.step.first-token":
        return [{ kind: "busy", sessionID }];

      case "session.step.started": {
        const agent = str(data["agent"]);
        if (messageID && agent) this.messageAgents.set(messageID, agent);
        return [
          {
            kind: "message",
            messageID,
            role: "assistant",
            completed: null,
            agent,
          },
        ];
      }

      case "session.step.ended":
        return [
          {
            kind: "message",
            messageID,
            role: "assistant",
            completed: created,
            agent: this.messageAgents.get(messageID) ?? "",
          },
        ];

      case "session.text.started":
 // L'item sera créé par le premier delta (comme le front v1).
        return [];

      case "session.reasoning.started": {
        if (created !== null) {
          this.reasoningStarts.set(`${messageID}:reasoning:${ordinal}`, created);
        }
        return [];
      }

      case "session.text.delta":
      case "session.reasoning.delta": {
        const field = type.startsWith("session.text") ? "text" : "reasoning";
        const delta = str(data["delta"]);
        if (!delta) return [];
        return [
          {
            kind: "text_delta",
            sessionID,
            messageID,
            partID: `${messageID}:${field}:${ordinal}`,
            field,
            delta,
          },
        ];
      }

      case "session.text.ended":
      case "session.reasoning.ended": {
        const field = type.startsWith("session.text") ? "text" : "reasoning";
        const partID = `${messageID}:${field}:${ordinal}`;
        const text = str(data["text"]);
        let reasoningDuration = "";
        if (field === "reasoning") {
          const startedAt = this.reasoningStarts.get(partID);
          if (startedAt !== undefined && created !== null && created >= startedAt) {
            reasoningDuration = formatMs(created - startedAt);
          }
          this.reasoningStarts.delete(partID);
        }
        const item: Record<string, unknown> =
          field === "text"
            ? { kind: "text", text, part_id: partID }
            : {
                kind: "reasoning",
                text,
                duration: reasoningDuration,
                done: true,
                native: true,
                opaque: text === "",
                part_id: partID,
              };
        if (created !== null) item["time"] = created;
        return [{ kind: "part", sessionID, messageID, partID, item }];
      }

      case "session.tool.input.started": {
        const callID = str(data["id"]);
        const name = str(data["name"]) || "tool";
        this.tools.set(callID, { name, inputText: "", input: {}, output: "", error: "" });
        return [
          {
            kind: "part",
            sessionID,
            messageID,
            partID: callID,
            item: buildToolItem(callID, this.tools.get(callID) as ToolState, "pending", callID),
          },
        ];
      }

      case "session.tool.input.delta": {
        const callID = str(data["id"]);
        const st = this.tools.get(callID);
        if (!st) return [];
        st.inputText += str(data["delta"] ?? data["text"]);
 // N'émettre que lorsque le fragment forme un JSON complet.
        try {
          st.input = inputRecord(JSON.parse(st.inputText));
        } catch {
          return [];
        }
        return [
          {
            kind: "part",
            sessionID,
            messageID,
            partID: callID,
            item: buildToolItem(callID, st, "pending", callID),
          },
        ];
      }

      case "session.tool.input.ended": {
        const callID = str(data["id"]);
        const st = this.tools.get(callID) ?? {
          name: str(data["name"]) || "tool",
          inputText: "",
          input: {},
          output: "",
          error: "",
        };
        st.inputText = str(data["text"]);
        try {
          st.input = inputRecord(JSON.parse(st.inputText));
        } catch {
          st.input = {};
        }
        this.tools.set(callID, st);
        return [
          {
            kind: "part",
            sessionID,
            messageID,
            partID: callID,
            item: buildToolItem(callID, st, "running", callID),
          },
        ];
      }

      case "session.tool.called": {
        const callID = str(data["id"]);
        const st = this.tools.get(callID) ?? {
          name: str(data["name"]) || "tool",
          inputText: "",
          input: {},
          output: "",
          error: "",
        };
        if (data["input"] !== undefined) st.input = inputRecord(data["input"]);
        this.tools.set(callID, st);
        return [
          {
            kind: "part",
            sessionID,
            messageID,
            partID: callID,
            item: buildToolItem(callID, st, "running", callID),
          },
        ];
      }

      case "session.tool.success": {
        const callID = str(data["id"]);
        const st = this.tools.get(callID) ?? {
          name: str(data["name"]) || "tool",
          inputText: "",
          input: {},
          output: "",
          error: "",
        };
        const content = Array.isArray(data["content"]) ? data["content"] : [];
        st.output = content
          .map((c: any) => (c && typeof c === "object" && c.type === "text" ? str(c.text) : ""))
          .filter(Boolean)
          .join("\n");
        this.tools.set(callID, st);
        return [
          {
            kind: "part",
            sessionID,
            messageID,
            partID: callID,
            item: buildToolItem(callID, st, "completed", callID),
          },
        ];
      }

      case "session.tool.failed": {
        const callID = str(data["id"]);
        const st = this.tools.get(callID) ?? {
          name: str(data["name"]) || "tool",
          inputText: "",
          input: {},
          output: "",
          error: "",
        };
        const errRec = asRecord(data["error"]);
        st.error = str(
          errRec?.["message"] ?? data["message"] ?? data["error"] ?? "échec de l'outil",
        );
        this.tools.set(callID, st);
        return [
          {
            kind: "part",
            sessionID,
            messageID,
            partID: callID,
            item: buildToolItem(callID, st, "error", callID),
          },
        ];
      }

      case "session.execution.succeeded":
        this.clearSessionState(sessionID, messageID);
        return [{ kind: "idle", sessionID }];

      case "session.execution.interrupted":
        this.clearSessionState(sessionID, messageID);
        return [{ kind: "idle", sessionID, interrupted: true }];

      case "session.execution.failed": {
        this.clearSessionState(sessionID, messageID);
        const fields = extractErrorFields(data["error"] ?? data);
        return [{ kind: "error", sessionID, ...fields }];
      }

      case "session.retry.scheduled": {
 // Forme non capturée en réel : lecture défensive de champs.
        const errRec = asRecord(data["error"]);
        const delayMs = typeof data["delayMs"] === "number" ? data["delayMs"] : null;
        const next =
          (typeof data["next"] === "number" ? data["next"] : null) ??
          (typeof data["nextRetryAt"] === "number" ? data["nextRetryAt"] : null) ??
          (typeof data["retryAt"] === "number" ? data["retryAt"] : null) ??
          (delayMs !== null && created !== null ? created + delayMs : 0);
        return [
          {
            kind: "retry",
            sessionID,
            attempt: typeof data["attempt"] === "number" ? data["attempt"] : 0,
            message: str(data["message"] ?? errRec?.["message"] ?? ""),
            next,
          },
        ];
      }

      case "session.idle":
        return [{ kind: "idle", sessionID }];

      case "session.status": {
        const status = asRecord(data["status"]) ?? data;
        const stype = str(status["type"]);
        if (stype === "busy") return [{ kind: "busy", sessionID }];
        if (stype === "retry") {
          return [
            {
              kind: "retry",
              sessionID,
              attempt: typeof status["attempt"] === "number" ? status["attempt"] : 0,
              message: str(status["message"]),
              next: typeof status["next"] === "number" ? status["next"] : 0,
            },
          ];
        }
        return [{ kind: "idle", sessionID }];
      }

      case "session.error": {
        const fields = extractErrorFields(data["error"] ?? data);
        return [{ kind: "error", sessionID, ...fields }];
      }

      case "permission.asked":
        return [
          {
            kind: "permission_asked",
            sessionID,
            requestID: str(data["id"] ?? data["requestID"]),
            action: str(data["action"] ?? data["permission"]),
            resource: str(
              data["resource"] ??
                (Array.isArray(data["resources"]) ? data["resources"][0] : ""),
            ),
          },
        ];

      case "permission.replied":
        return [
          {
            kind: "permission_replied",
            sessionID,
            requestID: str(data["requestID"] ?? data["id"]),
          },
        ];

      case "form.created": {
        const form = asRecord(data["form"]) ?? data;
        const formSessionID = str(form["sessionID"]) || sessionID;
        if (this.filterSessionID && formSessionID && formSessionID !== this.filterSessionID) {
          return [];
        }
        return [
          {
            kind: "form_created",
            sessionID: formSessionID,
            formID: str(form["id"] ?? data["id"]),
            questions: formToQuestions(form),
            form,
          },
        ];
      }

      case "form.replied":
      case "form.cancelled": {
        const form = asRecord(data["form"]) ?? data;
        const formSessionID = str(form["sessionID"]) || sessionID;
        if (this.filterSessionID && formSessionID && formSessionID !== this.filterSessionID) {
          return [];
        }
        return [
          {
            kind: type === "form.replied" ? "form_replied" : "form_cancelled",
            sessionID: formSessionID,
            formID: str(form["id"] ?? data["formID"] ?? data["id"]),
          },
        ];
      }

      default:
        return [];
    }
  }

  private clearSessionState(sessionID: string, messageID: string): void {
    if (messageID) {
      this.messageAgents.delete(messageID);
      for (const key of this.reasoningStarts.keys()) {
        if (key.startsWith(messageID)) this.reasoningStarts.delete(key);
      }
    }
    if (sessionID) {
      for (const key of this.messageAgents.keys()) {
        if (key.startsWith(sessionID)) this.messageAgents.delete(key);
      }
    }
  }

 /**
 * Événement au format historique v1 {type, properties} pour les flux
 * globaux du front (session lifecycle, indicateur global), inchangé
 * côté JS. Null quand l'événement ne concerne pas ces flux.
 */
  adaptLifecycle(raw: unknown): LegacyEvent | null {
    const event = asRecord(raw);
    if (!event) return null;
    const type = str(event["type"]);
    const data = asRecord(event["data"]) ?? {};
    const sessionID = str(data["sessionID"] || event["durable"]?.aggregateID || "");

    switch (type) {
      case "session.created":
        return {
          type: "session.created",
          properties: {
            sessionID,
            info: {
              id: sessionID,
              title: str(data["title"]),
              agent: str(data["agent"]),
            },
          },
        };
      case "session.renamed":
        return {
          type: "session.updated",
          properties: {
            sessionID,
            info: {
              id: sessionID,
              title: str(data["title"] ?? (data["info"] as any)?.title),
            },
          },
        };
      case "session.deleted":
        return { type: "session.deleted", properties: { sessionID } };
      case "session.execution.started":
        return {
          type: "session.status",
          properties: { sessionID, status: { type: "busy" } },
        };
      case "session.execution.succeeded":
      case "session.execution.interrupted":
        return { type: "session.idle", properties: { sessionID } };
      case "session.execution.failed": {
        const fields = extractErrorFields(data["error"] ?? data);
        return {
          type: "session.error",
          properties: {
            sessionID,
            error: {
              name: fields.name,
              data: {
                statusCode: fields.statusCode,
                message: fields.message,
                isRetryable: fields.isRetryable,
                responseBody: fields.responseBody,
              },
            },
          },
        };
      }
      case "session.retry.scheduled": {
        const errRec = asRecord(data["error"]);
        return {
          type: "session.status",
          properties: {
            sessionID,
            status: {
              type: "retry",
              attempt: typeof data["attempt"] === "number" ? data["attempt"] : 0,
              message: str(data["message"] ?? errRec?.["message"] ?? ""),
              next: typeof data["next"] === "number" ? data["next"] : 0,
            },
          },
        };
      }
      case "permission.asked":
        return {
          type: "permission.asked",
          properties: {
            id: str(data["id"] ?? data["requestID"]),
            sessionID,
            permission: str(data["action"] ?? data["permission"]),
            patterns: Array.isArray(data["resources"])
              ? (data["resources"] as unknown[]).map((r) => str(r))
              : data["resource"]
                ? [str(data["resource"])]
                : [],
            ...data,
          },
        };
      case "permission.replied":
        return {
          type: "permission.replied",
          properties: { requestID: str(data["requestID"] ?? data["id"]), sessionID },
        };
      case "form.created": {
        const form = asRecord(data["form"]) ?? data;
        return {
          type: "question.asked",
          properties: {
            id: str(form["id"] ?? data["id"]),
            sessionID: str(form["sessionID"]) || sessionID,
            questions: formToQuestions(form),
          },
        };
      }
      case "form.replied": {
        const form = asRecord(data["form"]) ?? data;
        return {
          type: "question.replied",
          properties: {
            requestID: str(form["id"] ?? data["formID"] ?? data["id"]),
            sessionID: str(form["sessionID"]) || sessionID,
          },
        };
      }
      case "form.cancelled": {
        const form = asRecord(data["form"]) ?? data;
        return {
          type: "question.rejected",
          properties: {
            requestID: str(form["id"] ?? data["formID"] ?? data["id"]),
            sessionID: str(form["sessionID"]) || sessionID,
          },
        };
      }
      default:
        return null;
    }
  }
}

/** Adaptation ponctuelle sans état (le streaming garde la même instance). */
export function adaptEvent(raw: unknown, sessionID?: string): InternalEvent[] {
  return new SseAdapter(sessionID).adapt(raw);
}
