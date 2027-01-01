// Lectures en lecture seule de la base OpenCode (sessions, messages, jetons).
// Schéma v2 uniquement (session_v2 / session_message / session_part),
// capturé en phase 0 — les tables v1 session/message/part ont disparu
// du schéma v2 neuf. Sayrhazi n'écrit jamais dans cette base.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SESSION_DB_PARTS = [".local", "share", "opencode", "opencode.db"] as const;

export function opencodeDbPath(home: string = homedir()): string | null {
  const candidate = join(home, ...SESSION_DB_PARTS);
  return existsSync(candidate) ? candidate : null;
}

function openReadonly(dbPath: string): DatabaseSync {
  return new DatabaseSync(dbPath, { readOnly: true });
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : value == null ? 0 : Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
}

export interface SessionRow {
  id: string;
  title: string | null;
  cost: number;
  time_created: number;
  time_updated: number;
  auto: boolean;
}

/** Alias d'identifiants d'agents renommés : les sessions de l'ancien nom
 * restent rattachées au nouvel agent (ex. lawibrahim -> nasuya). */
const AGENT_ID_ALIASES: Record<string, string[]> = {
  nasuya: ["nasuya", "lawibrahim"],
};

/** Sessions d'un répertoire pour un agent (miroir de find_sessions). */
export function findSessions(
  dbPath: string,
  directory: string,
  agent: string,
  prefix: string | string[] = "",
  order: "asc" | "desc" = "asc",
): SessionRow[] {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const agents = AGENT_ID_ALIASES[agent] ?? [agent];
    const placeholders = agents.map(() => "?").join(", ");
    const rows = db
      .prepare(
        "SELECT id, title, cost, time_created, time_updated FROM session_v2" +
          ` WHERE directory = ? AND agent IN (${placeholders}) ORDER BY time_updated ${order.toUpperCase()}`,
      )
      .all((directory || "").replace(/\\/g, "/"), ...agents) as Array<Record<string, unknown>>;
    const prefixes = (Array.isArray(prefix) ? prefix : [prefix]).filter(Boolean);
    return rows.map((row) => ({
      id: String(row["id"]),
      title: (row["title"] as string | null) ?? null,
      cost: Number(row["cost"] ?? 0),
      time_created: Number(row["time_created"] ?? 0),
      time_updated: Number(row["time_updated"] ?? 0),
      auto: prefixes.some((p) => String(row["title"] ?? "").startsWith(p)),
    }));
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/**
 * Parts d'anciens messages convertis v1 -> v2 : la conversion a mirroré
 * les messages dans `session_message` sans peupler `session_part` ; leurs
 * parts vivent dans l'ancienne table `part` (mêmes formes JSON).
 * Retourne les parts par message, dans l'ordre d'origine (rowid).
 */
function legacyPartsByMessage(
  db: DatabaseSync,
  messageIDs: string[],
): Map<string, StoredMessage["parts"]> {
  const out = new Map<string, StoredMessage["parts"]>();
  if (messageIDs.length === 0) return out;
  try {
    const hasLegacy = db
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'part'")
      .get();
    if (!hasLegacy) return out;
    const placeholders = messageIDs.map(() => "?").join(", ");
    const rows = db
      .prepare(
        `SELECT message_id, data FROM part WHERE message_id IN (${placeholders}) ORDER BY rowid ASC`,
      )
      .all(...messageIDs) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const mid = String(row["message_id"]);
      const data = parseJsonObject(row["data"]);
      if (Object.keys(data).length === 0) continue;
      const list = out.get(mid) ?? [];
      list.push({
        ordinal: list.length,
        call_id: typeof data["callID"] === "string" ? data["callID"] : null,
        type: String(data["type"] ?? ""),
        data,
      });
      out.set(mid, list);
    }
  } catch {
    /* ancienne table absente ou illisible : aucune part legacy */
  }
  return out;
}

/** Marqueur de compaction d'une session (`session_v2.time_compacting`). */
export function sessionTimeCompacting(dbPath: string, sessionID: string): number | null {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const row = db
      .prepare("SELECT time_compacting FROM session_v2 WHERE id = ?")
      .get(sessionID) as Record<string, unknown> | undefined;
    if (!row) return null;
    const v = row["time_compacting"];
    return v === null || v === undefined ? null : Number(v);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export type AssistantMessage = Record<string, unknown> & {
  parts?: Array<Record<string, unknown>>;
};

/**
 * Dernier message assistant exploitable (jetons présents) d'une session,
 * parts jointes (`session_part` ordonnées par ordinal). Null si aucun.
 */
export function lastAssistantMessage(
  dbPath: string,
  sessionID: string,
): AssistantMessage | null {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const rows = db
      .prepare(
        "SELECT id, data FROM session_message WHERE session_id = ? AND type = 'assistant'" +
          " ORDER BY seq DESC",
      )
      .all(sessionID) as Array<Record<string, unknown>>;
    for (const row of rows) {
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(String(row["data"])) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!payload || typeof payload !== "object") continue;
      const tokens = payload["tokens"];
      if (!tokens || typeof tokens !== "object") continue;
      if (messageContextTokens(payload) <= 0) continue;
      const partRows = db
        .prepare(
          "SELECT data FROM session_part WHERE message_id = ? ORDER BY ordinal ASC",
        )
        .all(String(row["id"])) as Array<Record<string, unknown>>;
      const parts: Array<Record<string, unknown>> = [];
      for (const p of partRows) {
        try {
          const parsed = JSON.parse(String(p["data"]));
          if (parsed && typeof parsed === "object") parts.push(parsed);
        } catch {
          continue;
        }
      }
      if (parts.length === 0) {
        const legacy = legacyPartsByMessage(db, [String(row["id"])]);
        for (const p of legacy.get(String(row["id"])) ?? []) parts.push(p.data);
      }
      return { ...payload, parts };
    }
    return null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Modèle courant d'une session (`session_v2.model`), choisi via l'API ou la TUI. */
export function sessionModel(
  dbPath: string,
  sessionID: string,
): { providerID: string; modelID: string; variant?: string } | null {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const row = db
      .prepare("SELECT model FROM session_v2 WHERE id = ?")
      .get(sessionID) as Record<string, unknown> | undefined;
    if (!row || row["model"] === null || row["model"] === undefined) return null;
    const m = parseJsonObject(row["model"]);
    const providerID = String(m["providerID"] ?? "");
    const modelID = String(m["id"] ?? m["modelID"] ?? "");
    if (!providerID || !modelID) return null;
    const variant = m["variant"];
    return {
      providerID,
      modelID,
      ...(typeof variant === "string" && variant ? { variant } : {}),
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export function messageContextTokens(payload: Record<string, unknown> | null | undefined): number {
  const tokens = (payload?.["tokens"] ?? {}) as Record<string, unknown>;
  const cache = (tokens["cache"] ?? {}) as Record<string, unknown>;
  return (
    num(tokens["input"]) +
    num(tokens["output"]) +
    num(tokens["reasoning"]) +
    num(cache["read"]) +
    num(cache["write"])
  );
}

export function messageTokenSplit(
  payload: Record<string, unknown> | null | undefined,
): Record<string, number> {
  const tokens = (payload?.["tokens"] ?? {}) as Record<string, unknown>;
  const cache = (tokens["cache"] ?? {}) as Record<string, unknown>;
  return {
    input: num(tokens["input"]),
    "cache.read": num(cache["read"]),
    "cache.write": num(cache["write"]),
    output: num(tokens["output"]),
    reasoning: num(tokens["reasoning"]),
  };
}

export function messageModelKey(payload: Record<string, unknown> | null | undefined): string {
  let provider = String(payload?.["providerID"] ?? "").trim();
  let model = String(payload?.["modelID"] ?? "").trim();
  if (!model) {
    const nested = (payload?.["model"] ?? {}) as Record<string, unknown>;
    provider = provider || String(nested["providerID"] ?? "").trim();
    model = String(nested["modelID"] ?? nested["id"] ?? "").trim();
  }
  if (!model) return "";
  return provider ? `${provider}/${model}` : model;
}

/** Durée formatée comme OpenCode (ms, s, m s, h m, j h) ; "" si invalide. */
export function formatMs(ms: unknown): string {
  const n = typeof ms === "number" ? Math.trunc(ms) : Number.NaN;
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1000) return `${n}ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
  if (n < 3600000) {
    return `${Math.floor(n / 60000)}m ${Math.floor((n % 60000) / 1000)}s`;
  }
  if (n < 86400000) {
    return `${Math.floor(n / 3600000)}h ${Math.floor((n % 3600000) / 60000)}m`;
  }
  return `${Math.floor(n / 86400000)}d ${Math.floor((n % 86400000) / 3600000)}h`;
}

export function formatTokens(count: unknown): string {
  const n = Number(count ?? 0);
  if (!Number.isFinite(n)) return "-";
  return Math.max(0, Math.trunc(n))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function formatCost(value: unknown): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "-";
  return `$${Math.max(0, n).toFixed(2)}`;
}

/* ------------------------------------------------------------------ */
/* Messages stockés (pagination par tours sur `seq`, miroir v2 de */
/* select_message_page : le curseur `before` est un seq exclusif). */
/* ------------------------------------------------------------------ */

export interface StoredPart {
  ordinal: number;
  call_id: string | null;
  type: string;
  data: Record<string, unknown>;
}

export interface StoredMessage {
  id: string;
  type: string;
  seq: number;
  time_created: number;
  data: Record<string, unknown>;
  parts: StoredPart[];
}

export interface MessagePage {
  messages: StoredMessage[];
  has_more: boolean;
  next_before: number | null;
  total: number;
  seqBase: number;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(raw ?? ""));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function listSessionMessages(
  dbPath: string,
  sessionID: string,
  opts: { turns?: number; before?: number; limit?: number } = {},
): MessagePage {
  const empty: MessagePage = {
    messages: [],
    has_more: false,
    next_before: null,
    total: 0,
    seqBase: 0,
  };
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const turns = Math.max(0, Math.trunc(opts.turns ?? 0));
    const before = Math.max(0, Math.trunc(opts.before ?? 0));
    const limit = Math.max(0, Math.trunc(opts.limit ?? 0));

    const total = Number(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM session_message WHERE session_id = ?")
          .get(sessionID) as Record<string, unknown>
      )["n"] ?? 0,
    );

    let start = 0;
    let hasMore = false;
    if (turns > 0) {
      const args: unknown[] = [sessionID];
      let sql =
        "SELECT seq FROM session_message WHERE session_id = ? AND type = 'user'";
      if (before) {
        sql += " AND seq < ?";
        args.push(before);
      }
      sql += " ORDER BY seq DESC LIMIT ?";
      args.push(turns);
      const ids = (
        db.prepare(sql).all(...(args as never[])) as Array<Record<string, unknown>>
      ).map((r) => Number(r["seq"]));
      if (ids.length > 0) {
        start = Math.min(...ids);
        if (ids.length < turns) {
          start = 0;
        } else {
          const older = db
            .prepare(
              "SELECT 1 AS x FROM session_message WHERE session_id = ? AND seq < ? LIMIT 1",
            )
            .get(sessionID, start);
          hasMore = older !== undefined;
        }
      }
    }

    const pageArgs: unknown[] = [sessionID];
    let pageSql =
      "SELECT id, type, seq, time_created, data FROM session_message WHERE session_id = ?";
    if (start) {
      pageSql += " AND seq >= ?";
      pageArgs.push(start);
    }
    if (before) {
      pageSql += " AND seq < ?";
      pageArgs.push(before);
    }
    pageSql += " ORDER BY seq ASC";
    let rows = db.prepare(pageSql).all(...(pageArgs as never[])) as Array<
      Record<string, unknown>
    >;

    if (limit > 0 && rows.length > limit) {
      rows = rows.slice(-limit);
      start = Number(rows[0]["seq"]);
      hasMore = true;
    }

    let seqBase = 0;
    if (start) {
      seqBase = Number(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM session_message WHERE session_id = ? AND seq < ?",
            )
            .get(sessionID, start) as Record<string, unknown>
        )["n"] ?? 0,
      );
    }

    const partStmt = db.prepare(
      "SELECT ordinal, type, call_id, data FROM session_part" +
        " WHERE session_id = ? AND message_id = ? ORDER BY ordinal ASC",
    );
    const messages: StoredMessage[] = rows.map((row) => {
      const id = String(row["id"]);
      const partRows = partStmt.all(sessionID, id) as Array<Record<string, unknown>>;
      return {
        id,
        type: String(row["type"]),
        seq: Number(row["seq"]),
        time_created: Number(row["time_created"]),
        data: parseJsonObject(row["data"]),
        parts: partRows.map((p) => ({
          ordinal: Number(p["ordinal"]),
          call_id: (p["call_id"] as string | null) ?? null,
          type: String(p["type"]),
          data: parseJsonObject(p["data"]),
        })),
      };
    });

    // Conversion v1 -> v2 : repli sur l'ancienne table `part` pour les
    // assistants sans parts natives (voir legacyPartsByMessage).
    const missingParts = messages.filter((m) => m.type === "assistant" && m.parts.length === 0);
    if (missingParts.length > 0) {
      const byMessage = legacyPartsByMessage(db, missingParts.map((m) => m.id));
      for (const m of missingParts) {
        const legacyParts = byMessage.get(m.id);
        if (legacyParts && legacyParts.length > 0) m.parts = legacyParts;
      }
    }

    return {
      messages,
      has_more: hasMore,
      next_before: hasMore ? start : null,
      total,
      seqBase,
    };
  } catch {
    return empty;
  } finally {
    db?.close();
  }
}

/** Dernier message (tout type) d'une session, données parsées. */
export function lastMessageOfSession(
  dbPath: string,
  sessionID: string,
): { type: string; data: Record<string, unknown> } | null {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const row = db
      .prepare(
        "SELECT type, data FROM session_message WHERE session_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(sessionID) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { type: String(row["type"]), data: parseJsonObject(row["data"]) };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/* ------------------------------------------------------------------ */
/* Agrégats d'activité (bornés au répertoire du projet) */
/* ------------------------------------------------------------------ */

/** Sessions + messages utilisateur du projet, bornés au répertoire. */
export function projectCounts(
  dbPath: string,
  directory: string,
): { sessions: number; messages: number } {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const dir = (directory || "").replace(/\\/g, "/");
    const sessions = Number(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM session_v2 WHERE directory = ?")
          .get(dir) as Record<string, unknown>
      )["n"] ?? 0,
    );
    const messages = Number(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM session_message WHERE type = 'user'" +
              " AND session_id IN (SELECT id FROM session_v2 WHERE directory = ?)",
          )
          .get(dir) as Record<string, unknown>
      )["n"] ?? 0,
    );
    return { sessions, messages };
  } catch {
    return { sessions: 0, messages: 0 };
  } finally {
    db?.close();
  }
}

/** Messages utilisateur par jour et par agent (heatmap journalière). */
export function projectDailyActivity(
  dbPath: string,
  directory: string,
): Array<{ day: string; agent: string; count: number }> {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const dir = (directory || "").replace(/\\/g, "/");
    const rows = db
      .prepare(
        "SELECT strftime('%Y-%m-%d', m.time_created / 1000, 'unixepoch', 'localtime') AS day," +
          " s.agent, COUNT(*) AS n" +
          " FROM session_message m JOIN session_v2 s ON s.id = m.session_id" +
          " WHERE s.directory = ? AND json_valid(m.data)" +
          "   AND (json_extract(m.data, '$.role') = 'user' OR m.type = 'user')" +
          " GROUP BY day, s.agent ORDER BY day, s.agent",
      )
      .all(dir) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const agent = String(row["agent"] ?? "");
      return {
        day: String(row["day"] ?? ""),
        agent: agent === "lawibrahim" ? "nasuya" : agent,
        count: Number(row["n"] ?? 0),
      };
    });
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/** Tokens par heure pour une session (graphique d'activité horaire). */
export function sessionHourlyActivity(
  dbPath: string,
  sessionID: string,
): Array<{ hour: number; count: number }> {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const hasLegacy = db
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'part'")
      .get();
    const rows = (hasLegacy
      ? db
          .prepare(
            "SELECT (time_created / 3600000) * 3600000 AS h, COUNT(*) AS n FROM (" +
              "SELECT time_created FROM session_part WHERE session_id = ?" +
              " UNION ALL SELECT time_created FROM part WHERE session_id = ?" +
              ") GROUP BY h ORDER BY h",
          )
          .all(sessionID, sessionID)
      : db
          .prepare(
            "SELECT (time_created / 3600000) * 3600000 AS h, COUNT(*) AS n" +
              " FROM session_part WHERE session_id = ? GROUP BY h ORDER BY h",
          )
          .all(sessionID)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      hour: Number(row["h"] ?? 0),
      count: Number(row["n"] ?? 0),
    }));
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/** Somme des tokens de tous les messages d'une session (décomposition). */
export function sessionTokenTotals(
  dbPath: string,
  sessionID: string,
): {
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
  cache_write: number;
} | null {
  let db: DatabaseSync | null = null;
  try {
    db = openReadonly(dbPath);
    const rows = db
      .prepare("SELECT data FROM session_message WHERE session_id = ?")
      .all(sessionID) as Array<Record<string, unknown>>;
    let seen = false;
    const totals: Record<string, number> = {
      input: 0,
      output: 0,
      reasoning: 0,
      cache_read: 0,
      cache_write: 0,
    };
    for (const row of rows) {
      const breakdown = messageTokenBreakdown(parseJsonObject(row["data"]));
      if (!breakdown) continue;
      seen = true;
      for (const key of Object.keys(totals)) {
        totals[key] += Number(breakdown[key] ?? 0);
      }
    }
    if (!seen) return null;
    return totals as {
      input: number;
      output: number;
      reasoning: number;
      cache_read: number;
      cache_write: number;
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Répartition des tokens d'un message assistant (champ `tokens` du message). */
function messageTokenBreakdown(
  payload: Record<string, unknown> | null | undefined,
): Record<string, number> | null {
  if (!payload || typeof payload !== "object") return null;
  const td = payload["tokens"];
  if (!td || typeof td !== "object" || Array.isArray(td)) return null;
  const tokens = td as Record<string, unknown>;
  const cache = (tokens["cache"] ?? {}) as Record<string, unknown>;
  return {
    input: num(tokens["input"]),
    output: num(tokens["output"]),
    reasoning: num(tokens["reasoning"]),
    cache_read: num(cache["read"]),
    cache_write: num(cache["write"]),
  };
}
