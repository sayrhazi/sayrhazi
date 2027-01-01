// Serveur HTTP du dashboard Sayrhazi (tranche T4a).
//
// Sert le front statique existant inchangé et les routes /api/chat/*
// adossées au client v2, à l'adaptateur SSE, au lecteur de base v2 et
// aux rapports du projet. Le watcher et les agrégats d'activité fins sont
// pilotés depuis ici (T4b).
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  OpenCodeClientError,
  type SayrhaziOpenCodeClient,
} from "./opencode-client.js";
import { SseAdapter, formToQuestions } from "./sse-adapter.js";
import {
  buildDashboardData,
  getChatHistory,
  kernelRoot,
  loadModelLimits,
  lockInfo,
  readTextSafe as readTextSafeForServer,
} from "./project-data.js";
import {
  findSessions,
  formatCost,
  lastAssistantMessage,
  listSessionMessages,
  messageContextTokens,
  messageModelKey,
  messageTokenSplit,
  opencodeDbPath,
  projectCounts,
  projectDailyActivity,
  sessionHourlyActivity,
  sessionModel,
  sessionTokenTotals,
} from "../shared/opencode-db.js";
import {
  transformApiMessages,
  transformStoredMessages,
} from "./messages-transform.js";
import { resumeDir } from "../../../engine/paths.js";
import { WatcherEngine } from "../watcher/engine.js";
import { readRunningCalls } from "../watcher/session-store.js";
import { callTimeout } from "../watcher/runner.js";

export interface SayrhaziServerOptions {
  root: string;
  client: SayrhaziOpenCodeClient;
  dbPath?: string | null;
  staticDir: string;
  kernelRootDir?: string;
}

export interface OpenCodeServerHandle {
  server: ReturnType<typeof createServer>;
  watcher: WatcherEngine;
}

const STATIC_FILES: Record<string, string> = {
  "/sayrhazi-server.js": "application/javascript; charset=utf-8",
  "/diff-view.js": "application/javascript; charset=utf-8",
  "/diff.esm.js": "application/javascript; charset=utf-8",
  "/diff.js": "application/javascript; charset=utf-8",
  "/marked.min.js": "application/javascript; charset=utf-8",
  "/purify.min.js": "application/javascript; charset=utf-8",
  "/highlight.min.js": "application/javascript; charset=utf-8",
  "/hljs.bundle.js": "application/javascript; charset=utf-8",
  "/chart.umd.min.js": "application/javascript; charset=utf-8",
  "/style.css": "text/css; charset=utf-8",
};

const AGENT_DISPLAY: Record<string, string> = {
  nasuya: "Nasuya",
  ali: "Ali",
  bamse: "Bamse",
  hadji: "Hadji",
  hifadhui: "Hifadhui",
  zawadi: "Zawadi",
};

const AGENT_FILES_ORDER: Array<[string, string]> = [
  ["architect", "nasuya"],
  ["build-front", "ali"],
  ["build-back", "bamse"],
  ["reviewer", "hadji"],
  ["security", "hifadhui"],
  ["qa", "zawadi"],
];

const AGENT_REPORTS: Record<string, string> = {
  nasuya: "plan.txt",
  ali: "frontend.txt",
  bamse: "backend.txt",
  hadji: "review.txt",
  hifadhui: "security.txt",
  zawadi: "qa.txt",
};

function sendJson(res: ServerResponse, body: unknown, status = 200): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(payload);
}

function sendError(res: ServerResponse, err: unknown): void {
  if (err instanceof OpenCodeClientError) {
    sendJson(
      res,
      { ok: false, message: err.message, error: err.body ?? null },
      err.status ?? 500,
    );
    return;
  }
  sendJson(
    res,
    { ok: false, message: err instanceof Error ? err.message : String(err) },
    500,
  );
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > 16 * 1024 * 1024) throw new Error("corps trop volumineux");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("corps JSON invalide");
  }
  return parsed as Record<string, any>;
}

function intParam(url: URL, name: string): number {
  const v = Number.parseInt(url.searchParams.get(name) ?? "0", 10);
  return Number.isFinite(v) ? Math.max(0, v) : 0;
}

export function createSayrhaziServer(opts: SayrhaziServerOptions): OpenCodeServerHandle {
  const { root, client, staticDir } = opts;
  const kernel = opts.kernelRootDir ?? kernelRoot();
  const resolveDb = (): string | null =>
    opts.dbPath !== undefined ? opts.dbPath : opencodeDbPath();
  const watcherEngine = new WatcherEngine(root, {
    dbPath: resolveDb(),
    kernelRootDir: kernel,
  });

  function serveStaticFile(res: ServerResponse, pathname: string): boolean {
    const type = STATIC_FILES[pathname];
    if (!type) return false;
    const file = join(staticDir, basename(pathname));
    if (!existsSync(file)) return false;
    res.writeHead(200, { "content-type": type });
    res.end(readFileSync(file));
    return true;
  }

  function serveIndex(res: ServerResponse): void {
    const file = join(staticDir, "index.html");
    if (!existsSync(file)) {
      sendJson(res, { ok: false, message: "index.html introuvable" }, 500);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(readFileSync(file));
  }

  async function handleStream(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const sessionID = url.searchParams.get("session_id") ?? "";
    const adapter = new SseAdapter(sessionID || undefined);
    const abort = new AbortController();
    req.on("close", () => abort.abort());
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.flushHeaders();
    try {
      for await (const ev of client.subscribeEvents({ signal: abort.signal })) {
        for (const item of adapter.adapt(ev)) {
          res.write(`data: ${JSON.stringify(item)}\n\n`);
        }
      }
    } catch {
 /* flux fermé par le client ou le serveur */
    }
    res.end();
  }

  async function handleLifecycleStream(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const adapter = new SseAdapter();
    const abort = new AbortController();
    req.on("close", () => abort.abort());
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.flushHeaders();
    try {
      for await (const ev of client.subscribeEvents({ signal: abort.signal })) {
        const legacy = adapter.adaptLifecycle(ev);
        if (legacy) res.write(`data: ${JSON.stringify(legacy)}\n\n`);
      }
    } catch {
 /* flux fermé */
    }
    res.end();
  }

  async function handleFindFile(res: ServerResponse, url: URL): Promise<void> {
    const query = url.searchParams.get("query") ?? "";
    const fileType = (url.searchParams.get("type") ?? "any").toLowerCase() || "any";
    const limit = intParam(url, "limit") || 20;
    const dirsOnly = (url.searchParams.get("dirs") ?? "").toLowerCase() === "true";
    if (!query) {
      sendJson(res, { ok: true, matches: [] });
      return;
    }
    const skipDirs = new Set([
      ".git", "node_modules", ".venv", "venv", ".cache", "dist",
      "build", ".next", ".idea", ".vscode", ".mypy_cache", ".gradle", "target",
      "bin", "obj", "coverage", ".pytest_cache", ".tox", ".eggs", "site-packages",
    ]);
    const needle = query
      .trim()
      .toLowerCase()
      .split("")
      .filter((c) => /[a-z0-9._\-/]/.test(c))
      .join("");
    const matches: Array<{ rel: string; isDir: boolean }> = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 8) return;
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      const subdirs: string[] = [];
      for (const name of entries) {
        if (name.startsWith(".")) continue;
        const full = join(dir, name);
        let isDir = false;
        try {
          isDir = statSync(full).isDirectory();
        } catch {
          continue;
        }
        const rel = relative(root, full).split(sep).join("/");
        if (isDir) {
          if (!skipDirs.has(name)) subdirs.push(full);
          if (fileType === "directory" || fileType === "any" || dirsOnly) {
            matches.push({ rel, isDir: true });
          }
        } else if (fileType === "file" || fileType === "any" || fileType === "") {
          matches.push({ rel, isDir: false });
        }
      }
      for (const sub of subdirs) walk(sub, depth + 1);
    };
    walk(root, 0);

    const scored: Array<{ score: number; rel: string; isDir: boolean }> = [];
    if (!needle) {
      for (const m of matches) scored.push({ score: -1, rel: m.rel, isDir: m.isDir });
    } else {
      const prefix75 = needle.slice(0, Math.max(1, Math.floor(needle.length * 0.75)));
      for (const m of matches) {
        const lower = m.rel.toLowerCase();
        if (lower.includes(needle)) {
          scored.push({ score: 0, rel: m.rel, isDir: m.isDir });
        } else if (lower.includes(prefix75)) {
          scored.push({ score: 1, rel: m.rel, isDir: m.isDir });
        } else {
          let i = 0;
          for (const ch of lower) if (i < needle.length && ch === needle[i]) i++;
          if (i === needle.length) scored.push({ score: 2, rel: m.rel, isDir: m.isDir });
        }
      }
    }
    scored.sort(
      (a, b) => a.score - b.score || a.rel.length - b.rel.length || a.rel.localeCompare(b.rel),
    );
    const seen = new Set<string>();
    const result: Array<{ path: string; directory: boolean }> = [];
    for (const s of scored) {
      if (seen.has(s.rel)) continue;
      seen.add(s.rel);
      result.push({ path: s.rel, directory: s.isDir });
      if (result.length >= limit) break;
    }
    sendJson(res, { ok: true, matches: result });
  }

  async function resolveCurrentModel(
    agent: string,
    sessionID: string,
  ): Promise<{ providerID: string; modelID: string; variant?: string; source: string } | null> {
    const dbPath = resolveDb();
    if (sessionID && dbPath) {
 // Session : modèle persisté de la session (choix TUI/dashboard), sinon
 // celui du dernier message assistant exploitable.
      const sessionMod = sessionModel(dbPath, sessionID);
      if (sessionMod) return { ...sessionMod, source: "session" };
      const last = lastAssistantMessage(dbPath, sessionID);
      if (last) {
        const key = messageModelKey(last);
        if (key && key.includes("/")) {
          const [providerID, ...rest] = key.split("/");
          const mv = (last["model"] as Record<string, unknown> | undefined)?.["variant"];
          const variant = typeof mv === "string" && mv ? mv : undefined;
          return {
            providerID,
            modelID: rest.join("/"),
            ...(variant ? { variant } : {}),
            source: "session",
          };
        }
      }
    }
 // Fiche de l'agent.
    const fiche = readTextSafeForServer(join(root, ".opencode", "agent", `${agent}.md`));
    if (fiche) {
      const m = fiche.match(/^model:\s*(\S+)\s*$/m);
      if (m) {
        const full = m[1].replace(/^["']|["']$/g, "");
        const slash = full.indexOf("/");
        if (slash > 0) {
          return {
            providerID: full.slice(0, slash),
            modelID: full.slice(slash + 1),
            source: "agent",
          };
        }
      }
    }
    return null;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    try {
 /* ------------------------------ GET ------------------------------ */
      if (method === "GET") {
        if (path === "/api/data") {
          sendJson(res, buildDashboardData(root, { dbPath: resolveDb(), kernelRootDir: kernel }));
          return;
        }
        if (path === "/api/logs") {
          const logPath = join(root, ".opencode", "history", "workflow-log.md");
          const text = readTextSafeForServer(logPath) ?? "";
          res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
          res.end(text);
          return;
        }
        if (path.startsWith("/report/")) {
          const name = basename(path.slice("/report/".length));
          const file = join(resumeDir(root), name);
          if (!existsSync(file)) {
            sendJson(res, { ok: false, message: "rapport introuvable" }, 404);
            return;
          }
          res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
          res.end(readFileSync(file, "utf-8"));
          return;
        }
        if (path === "/api/chat/agents") {
          const agents = AGENT_FILES_ORDER.map(([role, agentFile]) => ({
            agent_file: agentFile,
            role,
            display_name: AGENT_DISPLAY[agentFile] ?? agentFile,
            report: AGENT_REPORTS[agentFile] ?? `${agentFile}.txt`,
          }));
          sendJson(res, { agents });
          return;
        }
        const historyMatch = path.match(/^\/api\/chat\/history\/([^/]+)$/);
        if (historyMatch) {
          const agent = decodeURIComponent(historyMatch[1]);
          sendJson(res, {
            agent,
            messages: getChatHistory(root, agent, { dbPath: resolveDb(), kernelRootDir: kernel }),
          });
          return;
        }
        const metricsMatch = path.match(/^\/api\/chat\/metrics\/([^/]+)$/);
        if (metricsMatch) {
          const agent = decodeURIComponent(metricsMatch[1]);
          const dbPath = resolveDb();
          if (!dbPath) {
            sendJson(res, { agent, sessions: 0, total_cost: "n/d", total_tokens: "n/d", last_activity: "n/d" });
            return;
          }
          const sessions = findSessions(dbPath, root, agent, "");
          let totalCost = 0;
          let lastTime = 0;
          for (const s of sessions) {
            totalCost += Number(s.cost ?? 0) || 0;
            if (s.time_updated > lastTime) lastTime = s.time_updated;
          }
          sendJson(res, {
            agent,
            sessions: sessions.length,
            total_cost: formatCost(totalCost),
            total_tokens: "0",
            last_activity: lastTime ? String(lastTime) : "n/d",
          });
          return;
        }
        if (path === "/api/chat/find-file") {
          await handleFindFile(res, url);
          return;
        }
        if (path === "/api/chat/providers") {
          const [providersResp, modelsResp] = await Promise.all([
            client.listProviders(root),
            client.listModels(root),
          ]);
          const providersRaw = ((providersResp as any)?.data ?? []) as any[];
          const modelsRaw = ((modelsResp as any)?.data ?? []) as any[];
          const isFree = (m: any) =>
            Array.isArray(m.cost) &&
            m.cost.every((c: any) => Number(c?.input ?? 0) === 0 && Number(c?.output ?? 0) === 0);
          const providers = providersRaw
            .map((p: any) => ({
              id: String(p.id),
              name: String(p.name ?? p.id),
              models: modelsRaw
                .filter((m: any) => String(m.providerID) === String(p.id))
                .map((m: any) => {
                  const rawVariants = Array.isArray(m.variants) ? m.variants : [];
                  const variants = rawVariants
                    .map((v: any) => (typeof v === "string" ? v : String(v?.id ?? "")))
                    .filter(Boolean);
                  if (!variants.length && m.variants && typeof m.variants === "object") {
                    variants.push(...Object.keys(m.variants));
                  }
                  const inputList = (
                    Array.isArray(m.capabilities?.input)
                      ? m.capabilities.input
                      : Array.isArray(m.modalities?.input)
                        ? m.modalities.input
                        : []
                  ).map((x: any) => String(x).toLowerCase());
                  const outputList = (
                    Array.isArray(m.capabilities?.output)
                      ? m.capabilities.output
                      : Array.isArray(m.modalities?.output)
                        ? m.modalities.output
                        : []
                  ).map((x: any) => String(x).toLowerCase());
                  const reasoning =
                    m.reasoning === true ||
                    rawVariants.some(
                      (v: any) =>
                        v &&
                        typeof v === "object" &&
                        v.settings &&
                        typeof v.settings === "object" &&
                        "reasoningEffort" in v.settings,
                    ) ||
                    !!m.compatibility?.reasoningField;
                  const inputObj: Record<string, boolean> = {};
                  for (const k of inputList) inputObj[k] = true;
                  return {
                    id: String(m.modelID ?? m.id),
                    name: String(m.name ?? m.modelID ?? m.id),
                    free: isFree(m),
                    context: Number(m.limit?.context ?? 0),
                    variants,
                    capabilities: { reasoning, input: inputObj },
                    modalities: { input: inputList, output: outputList },
                  };
                }),
            }))
            .filter((p: any) => p.models.length > 0);
          sendJson(res, { ok: true, providers });
          return;
        }
        if (path === "/api/chat/current-model") {
          const agent = (url.searchParams.get("agent") ?? "").trim();
          const sessionID = (url.searchParams.get("session") ?? "").trim();
          if (!agent || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(agent)) {
            sendJson(res, { ok: false, message: "agent invalide ou manquant" }, 400);
            return;
          }
          if (sessionID && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(sessionID)) {
            sendJson(res, { ok: false, message: "session invalide" }, 400);
            return;
          }
          const resolved = await resolveCurrentModel(agent, sessionID);
          if (!resolved) {
            sendJson(res, { ok: false, message: "modèle introuvable" }, 400);
            return;
          }
          const modelsResp: any = await client.listModels(root).catch(() => null);
          const catalog: any[] = Array.isArray(modelsResp?.data) ? modelsResp.data : [];
          const modelObj = (pid: string, mid: string, source: string) => {
            const found = catalog.find(
              (m) => String(m.providerID) === pid && String(m.modelID ?? m.id) === mid,
            );
            return {
              providerID: pid,
              modelID: mid,
              variant: resolved.variant ? String(resolved.variant) : "",
              name: found ? String(found.name ?? mid) : mid,
              providerName: pid,
              free: found
                ? Array.isArray(found.cost) &&
                  found.cost.every(
                    (c: any) => Number(c?.input ?? 0) === 0 && Number(c?.output ?? 0) === 0,
                  )
                : false,
              source,
            };
          };
          const fiche = await resolveCurrentModel(agent, "");
          sendJson(res, {
            ok: true,
            source: resolved.source,
            model: modelObj(resolved.providerID, resolved.modelID, resolved.source),
            agentModel: fiche ? modelObj(fiche.providerID, fiche.modelID, "agent") : null,
          });
          return;
        }
        if (path === "/api/chat/session-status") {
          const active = await client.activeSessions();
          const statuses: Record<string, { type: string }> = {};
          for (const id of Object.keys(active)) statuses[id] = { type: "busy" };
          sendJson(res, { ok: true, statuses });
          return;
        }
        if (path === "/api/chat/watcher-calls") {
          const now = Date.now();
          const timeoutMs = callTimeout(root) * 1000;
          const calls = readRunningCalls(root).filter((call) => {
            if (call.started_at && now - call.started_at > timeoutMs) return false;
            if (call.pid) {
              try {
                process.kill(call.pid, 0);
              } catch {
                return false;
              }
            }
            return true;
          });
          sendJson(res, { ok: true, calls });
          return;
        }
        if (path === "/api/chat/activity-stats") {
          const dbPath = resolveDb();
          const counts = dbPath
            ? projectCounts(dbPath, root)
            : { sessions: 0, messages: 0 };
          const daily = dbPath
            ? projectDailyActivity(dbPath, root)
            : [];
          sendJson(res, {
            ok: true,
            sessions: counts.sessions,
            messages: counts.messages,
            daily,
          });
          return;
        }
        if (path === "/api/chat/hourly") {
          const sessionID = (url.searchParams.get("session") ?? "").trim();
          const dbPath = resolveDb();
          if (!sessionID || !dbPath) {
            sendJson(res, { ok: true, hourly: [] });
            return;
          }
          const hourly = sessionHourlyActivity(dbPath, sessionID);
          sendJson(res, { ok: true, hourly });
          return;
        }
        if (path === "/api/chat/session-tokens") {
          const sessionID = (url.searchParams.get("session") ?? "").trim();
          const dbPath = resolveDb();
          if (!sessionID || !dbPath) {
            sendJson(res, { ok: true, tokens: null });
            return;
          }
          const totals = sessionTokenTotals(dbPath, sessionID);
          sendJson(res, { ok: true, tokens: totals });
          return;
        }
        if (path === "/api/watcher-logs") {
          sendJson(res, { logs: watcherEngine.getLogs() });
          return;
        }
        if (path === "/api/worker/status") {
          const { pid } = lockInfo(root);
          const engineStatus = watcherEngine.status();
          const running = engineStatus.running || pid !== null;
          sendJson(res, {
            running,
            pid: engineStatus.pid ?? pid,
            status: running ? `en cours (PID ${engineStatus.pid ?? pid})` : "arrêté",
          });
          return;
        }
        if (path === "/api/chat/stream") {
          await handleStream(req, res, url);
          return;
        }
        if (
          path === "/api/chat/session/event" ||
          path === "/api/chat/event" ||
          path.startsWith("/api/chat/global/event")
        ) {
          await handleLifecycleStream(req, res);
          return;
        }
        if (path === "/api/chat/debug") {
          sendJson(res, { ok: true, events: 0 });
          return;
        }

        const sessionIdMatch = path.match(/^\/api\/chat\/session\/([^/]+)(?:\/(.*))?$/);
        if (sessionIdMatch) {
          const sessionID = decodeURIComponent(sessionIdMatch[1]);
          const sub = sessionIdMatch[2] ?? "";
          if (sub === "") {
            const session = await client.getSession(sessionID);
            sendJson(res, { ok: true, session });
            return;
          }
          if (sub === "info") {
            const session = await client.getSession(sessionID);
            const dbPath = resolveDb();
            let usagePct: number | null = null;
            let usageTokens: number | null = null;
            let usageLimit: number | null = null;
            let cachedPct: number | null = null;
            if (dbPath) {
              const last = lastAssistantMessage(dbPath, sessionID);
              if (last) {
                usageTokens = messageContextTokens(last);
                const split = messageTokenSplit(last);
                const promptTokens = split["input"] + split["cache.read"] + split["cache.write"];
                if (promptTokens > 0) {
                  cachedPct = Math.round((split["cache.read"] / promptTokens) * 1000) / 10;
                }
                const limit = loadModelLimits(root, kernel)[messageModelKey(last)];
                if (typeof limit === "number" && limit > 0) {
                  usageLimit = limit;
                  usagePct = Math.round((usageTokens / limit) * 100);
                }
              }
            }
            sendJson(res, { ok: true, session, usage_pct: usagePct, usage_tokens: usageTokens, usage_limit: usageLimit, cached_pct: cachedPct });
            return;
          }
          if (sub === "children") {
            const children = await client.listChildren(sessionID, root);
            sendJson(res, { ok: true, children });
            return;
          }
          if (sub === "messages") {
            const turns = intParam(url, "turns");
            const before = intParam(url, "before");
            const limit = intParam(url, "limit");
            const dbPath = resolveDb();
            if (dbPath) {
              const page = listSessionMessages(dbPath, sessionID, { turns, before, limit });
              if (page.total > 0) {
                sendJson(res, {
                  ok: true,
                  session: sessionID,
                  messages: transformStoredMessages(page.messages, page.seqBase),
                  has_more: page.has_more,
                  next_before: page.next_before,
                  total: page.total,
                  turns,
                  hourly: sessionHourlyActivity(dbPath, sessionID).map(
                    (h) => [h.hour, h.count],
                  ),
                  tokens_breakdown_total: sessionTokenTotals(dbPath, sessionID),
                });
                return;
              }
            }
            const resp: any = await client.listMessages(sessionID);
            const apiMessages = Array.isArray(resp?.data) ? resp.data : Array.isArray(resp) ? resp : [];
            sendJson(res, {
              ok: true,
              session: sessionID,
              messages: transformApiMessages(apiMessages),
              has_more: false,
              next_before: null,
              total: apiMessages.length,
              turns,
              hourly: [],
              tokens_breakdown_total: null,
            });
            return;
          }
          if (sub === "pending") {
            const [permissions, forms] = await Promise.all([
              client.listPermissions(sessionID).catch(() => []),
              client.listForms(sessionID).catch(() => []),
            ]);
            sendJson(res, {
              ok: true,
              permissions,
              questions: (forms as any[]).map((f: any) => ({
                id: String(f.id),
                sessionID: String(f.sessionID ?? sessionID),
                questions: formToQuestions(f),
              })),
            });
            return;
          }
        }

 // Statiques et pages du front.
        if (
          path === "/" ||
          path === "/index.html" ||
          path === "/dashboard" ||
          path === "/chat" ||
          path === "/activity" ||
          path.startsWith("/agents/") ||
          path.startsWith("/chat/")
        ) {
          serveIndex(res);
          return;
        }
        if (path === "/assets/favicon.png" || path === "/favicon.ico") {
          const file = join(staticDir, "assets", basename(path));
          if (existsSync(file)) {
            res.writeHead(200, {
              "content-type": path.endsWith(".png") ? "image/png" : "image/x-icon",
            });
            res.end(readFileSync(file));
            return;
          }
        }
        if (serveStaticFile(res, path)) return;
        sendJson(res, { ok: false, message: `route inconnue: ${method} ${path}` }, 404);
        return;
      }

 /* ------------------------------ POST ------------------------------ */
      if (method === "POST") {
        if (path === "/api/worker/start") {
          sendJson(res, { ok: true, started: watcherEngine.start() });
          return;
        }
        if (path === "/api/worker/stop") {
          watcherEngine.stop();
          sendJson(res, { ok: true });
          return;
        }
        if (path === "/api/chat/send") {
          sendJson(res, { ok: false, message: "envoi CLI chat : tranche suivante" }, 501);
          return;
        }
        const body = await readJsonBody(req).catch(() => null);
        if (body === null) {
          sendJson(res, { ok: false, message: "JSON invalide" }, 400);
          return;
        }

        if (path === "/api/chat/session") {
          const agent = String(body["agent"] ?? "").trim();
          if (!agent) {
            sendJson(res, { ok: false, message: "agent requis" }, 400);
            return;
          }
          const session: any = await client.createSession({ agent, directory: root });
          sendJson(res, {
            ok: true,
            session_id: String(session?.id ?? ""),
            session,
            title: String(session?.title ?? ""),
            agent: String(session?.agent ?? agent),
          });
          return;
        }

        const sessionMatch = path.match(/^\/api\/chat\/session\/([^/]+)(?:\/(.*))?$/);
        if (sessionMatch) {
          const sessionID = decodeURIComponent(sessionMatch[1]);
          const sub = sessionIdMatchSub(sessionMatch);
          const modelFromBody = (): { providerID: string; id: string; variant?: string } | null => {
            const m = body["model"];
            if (m && typeof m === "object") {
              const rec = m as Record<string, any>;
              const providerID = String(rec["providerID"] ?? "");
              const id = String(rec["modelID"] ?? rec["id"] ?? "");
              if (providerID && id) return { providerID, id, ...(rec["variant"] ? { variant: String(rec["variant"]) } : {}) };
            }
            const providerID = String(body["providerID"] ?? "");
            const modelID = String(body["modelID"] ?? "");
            if (providerID && modelID) {
              return {
                providerID,
                id: modelID,
                ...(typeof body["variant"] === "string" && body["variant"]
                  ? { variant: body["variant"] as string }
                  : {}),
              };
            }
            return null;
          };

          if (sub === "prompt_async") {
            const text = String(body["message"] ?? body["text"] ?? "");
            if (body["agent"]) await client.switchAgent(sessionID, String(body["agent"]));
            const model = modelFromBody();
            if (model) await client.switchModel(sessionID, model);
            const files: any[] = [];
            const attachments = Array.isArray(body["attachments"]) ? body["attachments"] : [];
            for (const att of attachments as any[]) {
              if (att?.path) {
                const abs = resolve(root, String(att.path));
                let uri = pathToFileURL(abs).href;
                if (att.startLine !== undefined) {
                  uri += `?start=${Number(att.startLine)}&end=${Number(att.endLine ?? att.startLine)}`;
                }
                files.push({ uri, name: basename(abs) });
              } else if (att?.url) {
                files.push({ uri: String(att.url), name: String(att.filename ?? att.name ?? "") });
              }
            }
            await client.prompt(sessionID, {
              text,
              ...(files.length ? { files } : {}),
            });
            sendJson(res, { ok: true });
            return;
          }

          if (sub === "message") {
            const text = String(body["message"] ?? body["text"] ?? "");
            if (body["agent"]) await client.switchAgent(sessionID, String(body["agent"]));
            const model = modelFromBody();
            if (model) await client.switchModel(sessionID, model);
            const messages = await client.promptAndWait(sessionID, { text });
            sendJson(res, { ok: true, session: sessionID, messages: transformApiMessages(messages as any[]) });
            return;
          }

          if (sub === "abort") {
            const result = await client.interrupt(sessionID);
            sendJson(res, { ok: true, interrupted: result.interrupted });
            return;
          }

          if (sub === "title") {
            await client.renameSession(sessionID, String(body["title"] ?? ""));
            sendJson(res, { ok: true });
            return;
          }

          if (sub === "model") {
            const model = modelFromBody();
            if (!model) {
              sendJson(res, { ok: false, message: "modèle requis" }, 400);
              return;
            }
            await client.switchModel(sessionID, model);
            sendJson(res, { ok: true });
            return;
          }

          if (sub === "revert/preview") {
            const messageID = String(body["messageID"] ?? "");
            const staged = await client.revertStage(sessionID, messageID, false);
            await client.revertClear(sessionID).catch(() => undefined);
            sendJson(res, { ok: true, preview: staged });
            return;
          }

          if (sub === "revert") {
            const messageID = String(body["messageID"] ?? "");
            await client.revertStage(sessionID, messageID, true);
            await client.revertCommit(sessionID);
            sendJson(res, { ok: true });
            return;
          }

          if (sub === "unrevert") {
            await client.revertClear(sessionID).catch(() => undefined);
            sendJson(res, { ok: true });
            return;
          }

          const permMatch = sub.match(/^permission\/([^/]+)\/reply$/);
          if (permMatch) {
            await client.replyPermission(
              sessionID,
              decodeURIComponent(permMatch[1]),
              (String(body["reply"] ?? "reject") as "once" | "always" | "reject"),
              body["message"] ? String(body["message"]) : undefined,
            );
            sendJson(res, { ok: true });
            return;
          }

          const questionReply = sub.match(/^question\/([^/]+)\/reply$/);
          if (questionReply) {
            const formID = decodeURIComponent(questionReply[1]);
            const answers = body["answers"];
            let answer: Record<string, any>;
            const forms = await client.listForms(sessionID).catch(() => []);
            const form = (forms as any[]).find((f) => String(f.id) === formID);
            if (form && Array.isArray(answers)) {
              answer = {};
              const fields = Array.isArray(form.fields) ? form.fields : [];
              fields.forEach((field: any, i: number) => {
                const rawParts = Array.isArray(answers[i])
                  ? answers[i]
                  : answers[i] != null
                    ? [answers[i]]
                    : [];
                const options = Array.isArray(field.options) ? field.options : [];
                const values = rawParts.map((p: any) => {
                  const s = String(p);
                  const opt = options.find(
                    (o: any) => String(o.label ?? o.value) === s,
                  );
                  return opt ? (opt.value ?? s) : s;
                });
                const key = String(field.key ?? i);
                if (field.type === "multiselect") {
                  answer[key] = values;
                } else if (field.type === "number" || field.type === "integer") {
                  const n = Number(values[0]);
                  answer[key] = Number.isFinite(n) ? n : (values[0] ?? "");
                } else if (field.type === "boolean") {
                  answer[key] = values[0] === true || values[0] === "true";
                } else {
                  answer[key] = values[0] ?? "";
                }
              });
            } else if (answers && typeof answers === "object" && !Array.isArray(answers)) {
              answer = answers as Record<string, any>;
            } else {
              answer = { value: answers };
            }
            await client.replyForm(sessionID, formID, answer as any);
            sendJson(res, { ok: true });
            return;
          }

          const questionReject = sub.match(/^question\/([^/]+)\/reject$/);
          if (questionReject) {
            await client.cancelForm(
              sessionID,
              decodeURIComponent(questionReject[1]),
              body["message"] ? String(body["message"]) : undefined,
            );
            sendJson(res, { ok: true });
            return;
          }
        }

        sendJson(res, { ok: false, message: `route inconnue: ${method} ${path}` }, 404);
        return;
      }

 /* ----------------------------- DELETE ----------------------------- */
      if (method === "DELETE") {
        const delMatch = path.match(/^\/api\/chat\/session\/([^/]+)$/);
        if (delMatch) {
          await client.removeSession(decodeURIComponent(delMatch[1]));
          sendJson(res, { ok: true });
          return;
        }
      }

      sendJson(res, { ok: false, message: `route inconnue: ${method} ${path}` }, 404);
      return;
    } catch (err) {
      if (!res.headersSent) sendError(res, err);
      else res.end();
    }
  }

  function sessionIdMatchSub(m: RegExpMatchArray): string {
    return m[2] ?? "";
  }

  return {
    server: createServer((req, res) => {
      void handle(req, res);
    }),
    watcher: watcherEngine,
  };
}
