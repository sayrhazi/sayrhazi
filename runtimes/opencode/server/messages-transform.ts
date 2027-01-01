// Transformation des messages stockés v2 (base) ou reçus par l'API v2
// vers le format des réponses du dashboard (`/api/chat/session/:id/messages`),
// compatible avec les items que le front consomme déjà.
import type { StoredMessage } from "../shared/opencode-db.js";
import {
  formatMs,
  messageContextTokens,
  messageModelKey,
  messageTokenSplit,
} from "../shared/opencode-db.js";

export { formatMs };
import { buildToolItem, type ToolState } from "./sse-adapter.js";

export type FrontMessage = Record<string, unknown>;

export function formatTimeMs(ms: unknown): string {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) {
    const v = Math.round(totalSec * 10) / 10;
    return `${Number.isInteger(v) ? v.toFixed(0) : v}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  return `${mins}m${String(secs).padStart(2, "0")}s`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function extractError(data: Record<string, unknown>): Record<string, unknown> | null {
  const err = asRecord(data["error"]);
  if (Object.keys(err).length === 0) return null;
  const errData = asRecord(err["data"]);
  return {
    name: str(err["name"]) || "UnknownError",
    statusCode: errData["statusCode"] ?? null,
    message: str(errData["message"]),
    isRetryable: Boolean(errData["isRetryable"] ?? false),
    responseBody: str(errData["responseBody"]),
  };
}

function toolErrorText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const data = asRecord(rec["data"]);
    return str(rec["message"] ?? data?.["message"] ?? rec["name"] ?? "");
  }
  return "";
}

function toolStateFromPart(part: Record<string, unknown>): ToolState {
  const state = asRecord(part["state"]);
  const inputRaw = part["input"] ?? state["input"] ?? {};
  const input = asRecord(inputRaw);
  let output = "";
  const outRaw = part["output"] ?? state["output"];
  if (typeof outRaw === "string") {
    output = outRaw;
  } else if (Array.isArray(part["content"])) {
    output = (part["content"] as any[])
      .map((c) => (c && typeof c === "object" && c["type"] === "text" ? str(c["text"]) : ""))
      .filter(Boolean)
      .join("\n");
  }
  return {
    name: str(part["name"] ?? part["tool"] ?? state["tool"]) || "tool",
    inputText: "",
    input,
    output,
    error: toolErrorText(state["error"] ?? part["error"]),
  };
}

function toolStatusFromPart(part: Record<string, unknown>): "pending" | "running" | "completed" | "error" {
  const state = asRecord(part["state"]);
  const s = str(state["status"] || part["status"] || "completed").toLowerCase();
  if (s === "pending" || s === "running" || s === "error") return s;
  return "completed";
}

const SYNTHETIC_USER_TEXT = "The following tool was executed by the user";

interface RawPart {
  type: string;
  tool: string;
  text: string;
  synthetic: boolean;
}

/** Reproduit Mo : message utilisateur synthétique (port fidèle, y compris
 * la contradiction apparente avec _has_synthetic_user_part côté). */
export function isSyntheticUserMessage(role: string, text: string, parts: RawPart[]): boolean {
  if (role !== "user") return false;
  if ((text || "").trim()) return false;
  if (parts.length > 0) return false;
  return true;
}

export function hasSyntheticUserPart(parts: RawPart[]): boolean {
  return parts.some(
    (p) => p.type === "text" && p.synthetic && p.text === SYNTHETIC_USER_TEXT,
  );
}

export function hasBashTool(parts: RawPart[]): boolean {
  return parts.some((p) => p.type === "tool" && p.tool === "bash");
}

function turnDurationMs(
  assistantMessages: FrontMessage[],
  parentId: string,
  userCreated: number | undefined,
): number | null {
  let end: number | null = null;
  for (const m of assistantMessages) {
    if (str(m["role"]) !== "agent") continue;
    if (str(m["parent_id"]) !== parentId) continue;
    const mEnd = m["_end"];
    if (typeof mEnd === "number" && Number.isInteger(mEnd) && (end === null || mEnd > end)) {
      end = mEnd;
    }
  }
  if (typeof userCreated !== "number" || !Number.isInteger(userCreated) || end === null) {
    return null;
  }
  if (end < userCreated) return null;
  return end - userCreated;
}

/**
 * Sélection du footer agent par tour (port de _select_assistant_footers :
 * reproduit ko/To/Mo d'OpenCode — le plus récent assistant de chaque
 * tour porte `series_end` et la durée du tour).
 */
export function selectAssistantFooters(
  messages: FrontMessage[],
  syntheticUserIds: Set<string> = new Set(),
): void {
  const ordered = [...messages].sort((a, b) => {
    const sa = typeof a["_start"] === "number" ? (a["_start"] as number) : 0;
    const sb = typeof b["_start"] === "number" ? (b["_start"] as number) : 0;
    if (sa !== sb) return sa - sb;
    return String(a["_msg_id"] ?? "").localeCompare(String(b["_msg_id"] ?? ""));
  });

  const userCreated = new Map<string, number>();
  for (const m of ordered) {
    if (str(m["role"]) !== "user") continue;
    const mid = str(m["_msg_id"]);
    const start = m["_start"];
    if (mid && typeof start === "number" && Number.isInteger(start)) {
      userCreated.set(mid, start);
    }
  }

  const seenParents = new Set<string>();
  for (const m of [...ordered].reverse()) {
    if (str(m["role"]) !== "agent") continue;
    const parentId = str(m["parent_id"]);
    if (syntheticUserIds.has(parentId) && hasBashTool((m["raw_parts"] as RawPart[]) ?? [])) {
      continue;
    }
    if (seenParents.has(parentId)) continue;
    seenParents.add(parentId);
    const start = m["_start"];
    const end = m["_end"];
    if (typeof end !== "number" || !Number.isInteger(end) || !start || end <= (start as number)) {
      continue;
    }
    m["series_end"] = true;
    const turnMs = turnDurationMs(ordered, parentId, userCreated.get(parentId));
    const effectiveMs = turnMs ?? (end - (start as number));
    m["duration"] = formatMs(effectiveMs);
    let turnTokens = 0;
    for (const other of ordered) {
      if (str(other["role"]) !== "agent" || str(other["parent_id"]) !== parentId) continue;
      const tb = other["tokens_breakdown"] as Record<string, unknown> | null;
      if (tb) turnTokens += (Number(tb["output"]) || 0) + (Number(tb["reasoning"]) || 0);
    }
    if (turnTokens > 0 && effectiveMs > 0) {
      m["tok_s"] = `${(turnTokens / (effectiveMs / 1000)).toFixed(1)} tok/s`;
    }
  }
}

/**
 * Messages stockés (base v2) -> messages du dashboard.
 * Parité fonctionnelle avec le handler, sélection de footer
 * (ko/To/Mo) comprise.
 */
export function transformStoredMessages(
  stored: StoredMessage[],
  seqBase = 0,
): FrontMessage[] {
  const messages: FrontMessage[] = [];
  const syntheticCandidates: Array<{ id: string; role: string; text: string; parts: RawPart[] }> = [];
  let seq = seqBase;
  let lastUserId = "";

  for (const row of stored) {
    seq += 1;
    const data = row.data;
    const role =
      row.type === "user" ? "user" : row.type === "assistant" ? "agent" : row.type;

 // Artefacts internes de compaction : masqués.
    const isUserCompaction =
      role === "user" && row.parts.some((p) => p.type === "compaction");
    const agentName = str(data["agent"] || data["mode"]).toLowerCase();
    const isAssistantCompaction = role === "agent" && agentName === "compaction";
    if (isUserCompaction || isAssistantCompaction) continue;

    const items: Record<string, unknown>[] = [];
    const tools: Record<string, unknown>[] = [];
    const textParts: string[] = [];
    const rawParts: RawPart[] = row.parts.map((part) => ({
      type: str(part.data["type"] || part.type),
      tool:
        part.type === "tool"
          ? str(part.data["name"] ?? part.data["tool"] ?? asRecord(part.data["state"])["tool"])
          : "",
      text: str(part.data["text"]),
      synthetic: Boolean(part.data["synthetic"]),
    }));

    if (role === "user") {
      const text = str(data["text"]);
      if (text) {
        items.push({ kind: "text", text, part_id: `${row.id}:user:0` });
        textParts.push(text);
      }
    }

    for (const part of row.parts) {
      const p = part.data;
      const ptype = str(p["type"] || part.type);
      const partID = `${row.id}:${ptype}:${part.ordinal}`;
      if (ptype === "text" && str(p["text"])) {
        items.push({ kind: "text", text: str(p["text"]), part_id: partID });
        textParts.push(str(p["text"]));
      } else if (ptype === "reasoning") {
        const text = str(p["text"]);
        const opaque = Boolean(p["metadata"]) && !text;
        if (!text && !opaque) continue;
        const partTime = asRecord(p["time"]);
        const pStart = typeof partTime["start"] === "number" ? (partTime["start"] as number) : null;
        const pEnd = typeof partTime["end"] === "number" ? (partTime["end"] as number) : null;
        items.push({
          kind: "reasoning",
          text,
          duration: pStart !== null && pEnd !== null && pEnd >= pStart ? formatMs(pEnd - pStart) : "",
          done: pEnd !== null,
          native: true,
          opaque,
          part_id: partID,
        });
      } else if (ptype === "tool" || ptype === "file") {
        const callID = part.call_id ?? str(p["callID"] ?? p["id"]) ?? partID;
        const item = buildToolItem(
          callID,
          toolStateFromPart(p),
          toolStatusFromPart(p),
          partID,
        );
        items.push(item);
        tools.push(item);
      }
 // step-*/retry/compaction : pas d'item inline (comme avant).
    }

    if (items.length === 0) {
      syntheticCandidates.push({
        id: row.id,
        role: row.type === "synthetic" ? "user" : row.type,
        text: textParts.join(" "),
        parts: rawParts,
      });
      continue;
    }

    const timeRec = asRecord(data["time"]);
    const created = typeof timeRec["created"] === "number" ? timeRec["created"] : row.time_created;
    const completed = typeof timeRec["completed"] === "number" ? timeRec["completed"] : null;
    if (completed !== null) {
      for (const it of items) {
        if (it["kind"] === "reasoning") it["done"] = true;
      }
    }
    let duration = "";
    if (typeof created === "number" && typeof completed === "number" && completed >= created) {
      duration = formatDurationMs(completed - created);
    }

    const modelKey = messageModelKey(data);
    const providerID =
      str(data["providerID"]) ||
      str(asRecord(data["model"])["providerID"]);

 // v2 : l'assistant ne porte pas de parentID — le tour est le dernier
 // message utilisateur vu dans la page (les pages démarrent sur un
 // message utilisateur quand `turns` est utilisé).
    const parentId = str(data["parentID"]) || (role === "agent" ? lastUserId : "");
    if (row.type === "user") lastUserId = row.id;

    messages.push({
      role,
      text: textParts.join(" "),
      reasoning: "",
      tools,
      items,
      model: modelKey,
      model_provider: providerID,
      parent_id: parentId,
      message_id: row.id,
      time: formatTimeMs(row.time_created),
      time_raw: row.time_created,
      metrics_only: false,
      duration,
      completed,
      seq,
      error: extractError(data),
      tokens_breakdown:
        data["tokens"] && typeof data["tokens"] === "object"
          ? messageTokenSplit(data)
          : null,
      _start: created ?? null,
      _end: completed ?? null,
      _msg_id: row.id,
      raw_parts: rawParts,
      raw_role: row.type,
    });
  }

  const syntheticIds = new Set(
    syntheticCandidates
      .filter(
        (c) =>
          hasSyntheticUserPart(c.parts) &&
          isSyntheticUserMessage(c.role, c.text, c.parts),
      )
      .map((c) => c.id),
  );
  selectAssistantFooters(messages, syntheticIds);
  for (const m of messages) {
    delete m["_start"];
    delete m["_end"];
    delete m["_msg_id"];
    delete m["raw_parts"];
    delete m["raw_role"];
  }

  return messages;
}

/**
 * Messages reçus par l'API v2 (listMessages) -> même format front.
 * Le contenu d'un assistant y est déjà joint par le serveur.
 */
export function transformApiMessages(apiMessages: unknown[]): FrontMessage[] {
  const stored: StoredMessage[] = apiMessages.map((raw, idx) => {
    const m = asRecord(raw);
    const type = str(m["type"] || m["role"] || "assistant");
    const timeRec = asRecord(m["time"]);
    const parts: StoredMessage["parts"] = [];
    const content = Array.isArray(m["content"]) ? m["content"] : [];
    content.forEach((c: any, ordinal: number) => {
      const rec = asRecord(c);
      parts.push({
        ordinal,
        call_id: typeof rec["callID"] === "string" ? rec["callID"] : null,
        type: str(rec["type"]),
        data: rec,
      });
    });
    return {
      id: str(m["id"]) || `api-${idx}`,
      type: type === "agent" ? "assistant" : type,
      seq: idx + 1,
      time_created: typeof timeRec["created"] === "number" ? timeRec["created"] : 0,
      data: m,
      parts,
    };
  });
  return transformStoredMessages(stored, 0);
}
