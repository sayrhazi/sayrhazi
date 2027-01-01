// Faux serveur OpenCode v2 pour les tests (harnais T0).
// Implémente le sous-ensemble du contrat capturé en phase 0
// (tests/fixtures/openapi-v2.json) dont le futur client TS a besoin :
// sessions, prompt+wait, interruption, permissions, formulaires,
// revert en trois temps, catalogue et MCP factices. Les formes sont
// celles de la capture 2.7.0 (réponses enveloppées `{data: ...}`) ;
// là où la capture ne tranche pas l'enveloppe d'une réponse, le choix
// du faux est signalé en commentaire et devra être confronté au réel.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeMessage =
  | {
      id: string;
      type: "user";
      text: string;
      time: { created: number };
    }
  | {
      id: string;
      type: "assistant";
      agent: string;
      model: { id: string; providerID: string };
      content: Array<{ type: "text"; text: string }>;
      time: { created: number; completed?: number };
    };

export interface FakePermission {
  id: string;
  action: string;
  resource: string;
}

export interface FakeForm {
  id: string;
  fields: Record<string, unknown>;
}

export interface FakeSession {
  id: string;
  title: string;
  created: number;
  updated: number;
  agent?: string;
  model?: { id: string; providerID: string };
  directory: string;
  parentID?: string;
  messages: FakeMessage[];
  running: boolean;
  permissions: FakePermission[];
  forms: FakeForm[];
  stagedRevert?: { messageID: string };
}

export interface FakeReplyRecord {
  sessionID: string;
  requestID: string;
  reply: string;
}

export interface FakeFormRecord {
  sessionID: string;
  formID: string;
  answer?: unknown;
  message?: string;
}

export interface FakeHandle {
  url: string;
  port: number;
  state: {
    sessions: Map<string, FakeSession>;
    permissionReplies: FakeReplyRecord[];
    formReplies: FakeFormRecord[];
    formCancels: FakeFormRecord[];
  };
  seedPermission(sessionID: string, action: string): FakePermission;
  seedForm(sessionID: string, fields?: Record<string, unknown>): FakeForm;
  close(): Promise<void>;
}

const FAKE_AGENTS = [
  { id: "build", name: "Build", mode: "primary" },
  { id: "ali", name: "Ali", mode: "primary", model: { id: "big-pickle", providerID: "opencode" } },
  { id: "bamse", name: "Bamse", mode: "primary", model: { id: "big-pickle", providerID: "opencode" } },
  { id: "hadji", name: "Hadji", mode: "primary" },
  { id: "hifadhui", name: "Hifadhui", mode: "primary" },
  { id: "nasuya", name: "Nasuya", mode: "primary" },
  { id: "zawadi", name: "Zawadi", mode: "primary" },
];

export async function createFakeOpencodeV2(
  opts: { password?: string; directory?: string } = {},
): Promise<FakeHandle> {
  const directory = opts.directory ?? process.cwd();
  const sessions = new Map<string, FakeSession>();
  const permissionReplies: FakeReplyRecord[] = [];
  const formReplies: FakeFormRecord[] = [];
  const formCancels: FakeFormRecord[] = [];
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_${++seq}`;

 // Forme Session.Info du contrat capturé (champs requis uniquement).
  function sessionInfo(s: FakeSession): Record<string, unknown> {
    const info: Record<string, unknown> = {
      id: s.id,
      projectID: "fake-project",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: s.created, updated: s.updated },
      title: s.title,
      location: { directory: s.directory },
    };
    if (s.parentID) info.parentID = s.parentID;
    if (s.agent) info.agent = s.agent;
    if (s.model) info.model = s.model;
    return info;
  }

  function sendJson(res: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(payload);
  }

  function sendNoContent(res: ServerResponse): void {
    res.writeHead(204);
    res.end();
  }

  function authorized(req: IncomingMessage): boolean {
    if (!opts.password) return true;
    const header = req.headers.authorization ?? "";
    const expected = "Basic " + Buffer.from(`opencode:${opts.password}`).toString("base64");
    return header === expected;
  }

  async function readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf-8").trim();
    if (!raw) return undefined;
    return JSON.parse(raw);
  }

  const sseSubscribers = new Set<ServerResponse>();
  function broadcast(event: Record<string, unknown>): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const sub of sseSubscribers) sub.write(payload);
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = url.pathname;
      const method = (req.method ?? "GET").toUpperCase();

      if (!authorized(req)) {
        sendJson(res, 401, { error: { message: "unauthorized" } });
        return;
      }

      if (method === "GET" && path === "/api/info") {
        sendJson(res, 200, {
          version: "2.7.0-fake",
          pid: process.pid,
          hostname: "fake",
          urls: [`http://127.0.0.1:${(server.address() as AddressInfo).port}`],
          paths: { tmp: "/tmp" },
          capabilities: { persistentPty: true },
        });
        return;
      }

      if (method === "GET" && path === "/api/agent") {
        sendJson(res, 200, { location: { directory }, data: FAKE_AGENTS });
        return;
      }

      const agentMatch = path.match(/^\/api\/agent\/([^/]+)$/);
      if (method === "GET" && agentMatch) {
        const agent = FAKE_AGENTS.find((a) => a.id === agentMatch[1]);
        if (!agent) sendJson(res, 404, { error: { message: "agent not found" } });
        else sendJson(res, 200, { data: agent });
        return;
      }

      if (method === "GET" && path === "/api/session/active") {
        const data: Record<string, { type: string }> = {};
        for (const s of sessions.values()) if (s.running) data[s.id] = { type: "running" };
        sendJson(res, 200, { data });
        return;
      }

      if (method === "GET" && path === "/api/session") {
        let list = [...sessions.values()];
        const parentID = url.searchParams.get("parentID");
        if (parentID === "null") list = list.filter((s) => !s.parentID);
        else if (parentID) list = list.filter((s) => s.parentID === parentID);
        const dir = url.searchParams.get("directory");
        if (dir) list = list.filter((s) => s.directory === dir);
        const search = url.searchParams.get("search");
        if (search) list = list.filter((s) => s.title.toLowerCase().includes(search.toLowerCase()));
        sendJson(res, 200, { data: list.map(sessionInfo), cursor: { previous: null, next: null } });
        return;
      }

      if (method === "POST" && path === "/api/session") {
        const body = (await readBody(req)) as Record<string, any> | undefined;
        const session: FakeSession = {
          id: nextId("ses_fake"),
          title: body?.title ?? "New session (fake)",
          created: Date.now(),
          updated: Date.now(),
          agent: body?.agent,
          model: body?.model,
          directory: body?.location?.directory ?? directory,
          parentID: body?.parentID,
          messages: [],
          running: false,
          permissions: [],
          forms: [],
        };
        sessions.set(session.id, session);
        sendJson(res, 200, { data: sessionInfo(session) });
        return;
      }

      const sessionMatch = path.match(/^\/api\/(?:experimental\/)?session\/([^/]+)(.*)$/);
      if (sessionMatch) {
        const sessionID = decodeURIComponent(sessionMatch[1]);
        const rest = sessionMatch[2] ?? "";
        const isExperimental = path.startsWith("/api/experimental/");
        const session = sessions.get(sessionID);
        if (!session) {
          sendJson(res, 404, { error: { message: "session not found" } });
          return;
        }

        if (method === "GET" && rest === "") {
          sendJson(res, 200, { data: sessionInfo(session) });
          return;
        }
        if (method === "PATCH" && rest === "") {
          const body = (await readBody(req)) as Record<string, any> | undefined;
          if (body?.title) session.title = String(body.title);
          sendNoContent(res);
          return;
        }
        if (method === "DELETE" && rest === "") {
          for (const child of [...sessions.values()]) {
            if (child.parentID === sessionID) sessions.delete(child.id);
          }
          sessions.delete(sessionID);
          sendNoContent(res);
          return;
        }
        if (method === "POST" && rest === "/model") {
          const body = (await readBody(req)) as Record<string, any> | undefined;
 // Contrat réel : corps {model: Model.Ref} (vérifié sur la capture).
          const m = body?.model ?? body;
          if (!m || typeof m.id !== "string" || typeof m.providerID !== "string") {
            sendJson(res, 400, { error: { message: "Model.Ref invalide : {model:{id, providerID}} requis" } });
            return;
          }
          session.model = { id: m.id, providerID: m.providerID, ...(m.variant ? { variant: m.variant } : {}) };
          sendNoContent(res);
          return;
        }
        if (method === "POST" && rest === "/agent") {
          const body = await readBody(req);
          const agent = typeof body === "string" ? body : (body as Record<string, any>)?.agent;
          if (typeof agent !== "string" || !agent) {
            sendJson(res, 400, { error: { message: "agent requis (chaîne)" } });
            return;
          }
          session.agent = agent;
          sendNoContent(res);
          return;
        }
        if (method === "POST" && rest === "/prompt") {
          const body = (await readBody(req)) as Record<string, any> | undefined;
          if (!body || typeof body.text !== "string" || body.text === "") {
            sendJson(res, 400, { error: { message: "text is required" } });
            return;
          }
          const now = Date.now();
          const userId = nextId("msg_fake");
          session.messages.push({
            id: userId,
            type: "user",
            text: body.text,
            time: { created: now },
          });
          const assistantId = nextId("msg_fake");
          session.messages.push({
            id: assistantId,
            type: "assistant",
            agent: session.agent ?? "build",
            model: session.model ?? { id: "big-pickle", providerID: "opencode" },
            content: [{ type: "text", text: `fake reply: ${body.text}` }],
            time: { created: now + 1, completed: now + 2 },
          });
 // Séquence d'événements v2 (formes capturées en phase 3).
          const ev = (type: string, data: Record<string, unknown>) => ({
            id: nextId("evt_fake"),
            type,
            data,
          });
          broadcast(ev("session.execution.started", { sessionID }));
          broadcast(ev("session.step.started", {
            sessionID,
            agent: session.agent ?? "build",
            model: session.model ?? { id: "big-pickle", providerID: "opencode" },
            assistantMessageID: assistantId,
          }));
          broadcast(ev("session.text.started", { sessionID, assistantMessageID: assistantId, ordinal: 0 }));
          broadcast(ev("session.text.delta", { sessionID, assistantMessageID: assistantId, ordinal: 0, delta: "fake reply: " }));
          broadcast(ev("session.text.delta", { sessionID, assistantMessageID: assistantId, ordinal: 0, delta: body.text }));
          broadcast(ev("session.text.ended", {
            sessionID,
            assistantMessageID: assistantId,
            ordinal: 0,
            text: `fake reply: ${body.text}`,
          }));
          broadcast(ev("session.step.ended", {
            sessionID,
            assistantMessageID: assistantId,
            finish: "stop",
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
          }));
          broadcast(ev("session.execution.succeeded", { sessionID }));
          session.running = false;
          session.updated = now + 2;
          sendJson(res, 200, {
            data: {
              id: userId,
              sessionID,
              time: { created: now },
              type: "user",
              payload: { text: body.text },
              delivery: "steer",
            },
          });
          return;
        }
        if (isExperimental && method === "POST" && rest === "/wait") {
 // Contrat réel : 204 No Content.
          sendNoContent(res);
          return;
        }
        if (method === "GET" && rest === "/message") {
          sendJson(res, 200, {
            data: session.messages,
            cursor: { previous: null, next: null },
          });
          return;
        }
        if (method === "POST" && rest === "/interrupt") {
          const was = session.running;
          session.running = false;
          sendJson(res, 200, { data: { interrupted: was } });
          return;
        }
        if (method === "GET" && rest === "/permission") {
          sendJson(res, 200, { data: session.permissions });
          return;
        }
        const permReply = rest.match(/^\/permission\/([^/]+)\/reply$/);
        if (method === "POST" && permReply) {
 // Contrat réel : corps {decision: "once"|"always"|"reject", message?}.
          const body = (await readBody(req)) as Record<string, any> | undefined;
          const decision = body?.decision;
          if (decision !== "once" && decision !== "always" && decision !== "reject") {
            sendJson(res, 400, { error: { message: "decision must be a Permission.Reply enum" } });
            return;
          }
          const requestID = permReply[1];
          permissionReplies.push({ sessionID, requestID, reply: decision });
          session.permissions = session.permissions.filter((p) => p.id !== requestID);
          sendNoContent(res);
          return;
        }
        if (method === "GET" && rest === "/form") {
          sendJson(res, 200, { data: session.forms });
          return;
        }
        const formReply = rest.match(/^\/form\/([^/]+)\/reply$/);
        if (method === "POST" && formReply) {
          const body = (await readBody(req)) as Record<string, any> | undefined;
          if (!body || !("answer" in body)) {
            sendJson(res, 400, { error: { message: "answer is required" } });
            return;
          }
          const formID = formReply[1];
          formReplies.push({ sessionID, formID, answer: body.answer });
          session.forms = session.forms.filter((f) => f.id !== formID);
          sendNoContent(res);
          return;
        }
        const formDelete = rest.match(/^\/form\/([^/]+)$/);
        if (method === "DELETE" && formDelete) {
          const formID = formDelete[1];
          formCancels.push({ sessionID, formID, message: url.searchParams.get("message") ?? undefined });
          session.forms = session.forms.filter((f) => f.id !== formID);
          sendNoContent(res);
          return;
        }
        if (method === "POST" && rest === "/revert/stage") {
          const body = (await readBody(req)) as Record<string, any> | undefined;
          session.stagedRevert = { messageID: String(body?.messageID ?? "") };
          sendJson(res, 200, { data: { ...session.stagedRevert, snapshot: "fake-snapshot" } });
          return;
        }
        if (method === "POST" && rest === "/revert/commit") {
          session.stagedRevert = undefined;
          sendNoContent(res);
          return;
        }
        if (method === "DELETE" && rest === "/revert") {
          session.stagedRevert = undefined;
          sendNoContent(res);
          return;
        }
      }

      if (method === "GET" && path === "/api/permission/request") {
        const all = [...sessions.values()].flatMap((s) => s.permissions);
        sendJson(res, 200, { data: all });
        return;
      }
      if (method === "GET" && path === "/api/form") {
        const all = [...sessions.values()].flatMap((s) => s.forms);
        sendJson(res, 200, { data: all });
        return;
      }
      if (method === "GET" && path === "/api/model") {
        sendJson(res, 200, {
          location: { directory },
          data: [
            { id: "big-pickle", providerID: "opencode" },
            {
              id: "minimax-m2", modelID: "minimax-m2", providerID: "opencode", name: "MiniMax M2",
              capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
              variants: [{ id: "low", settings: { reasoningEffort: "low" } }],
              limit: { context: 100000 },
            },
          ],
        });
        return;
      }
      if (method === "GET" && path === "/api/provider") {
        sendJson(res, 200, { location: { directory }, data: [{ id: "opencode" }] });
        return;
      }
      if (method === "GET" && path === "/api/config") {
        sendJson(res, 200, {
          location: { directory },
          data: {
            permissions: [
              { action: "playwright_*", resource: "*", effect: "deny" },
              { action: "security_*", resource: "*", effect: "deny" },
              { action: "external_directory", resource: "*", effect: "ask" },
              { action: "question", resource: "*", effect: "ask" },
            ],
            mcp: {
              servers: {
                playwright: { type: "local", command: ["npx", "-y", "@playwright/mcp@latest"] },
                security: { type: "local", command: ["sayrhazi", "mcp", "security"] },
              },
            },
          },
        });
        return;
      }
      if (method === "GET" && path === "/api/mcp") {
        sendJson(res, 200, {
          location: { directory },
          data: [
            { name: "playwright", status: { type: "connected" } },
            { name: "security", status: { type: "connected" } },
          ],
        });
        return;
      }
      if (method === "GET" && path === "/api/event") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        sseSubscribers.add(res);
        res.write(
          `data: ${JSON.stringify({ id: "evt_fake_1", type: "server.connected", data: { stream: "fake-stream" } })}\n\n`,
        );
        req.on("close", () => {
          sseSubscribers.delete(res);
          res.end();
        });
        return;
      }

      sendJson(res, 404, { error: { message: `route fake inconnue: ${method} ${path}` } });
    } catch (err) {
      sendJson(res, 500, { error: { message: String(err) } });
    }
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    state: { sessions, permissionReplies, formReplies, formCancels },
    seedPermission(sessionID, action) {
      const session = sessions.get(sessionID);
      if (!session) throw new Error(`seedPermission: session inconnue ${sessionID}`);
      const perm: FakePermission = { id: nextId("req_fake"), action, resource: "*" };
      session.permissions.push(perm);
      return perm;
    },
    seedForm(sessionID, fields = {}) {
      const session = sessions.get(sessionID);
      if (!session) throw new Error(`seedForm: session inconnue ${sessionID}`);
      const form: FakeForm = { id: nextId("form_fake"), fields };
      session.forms.push(form);
      return form;
    },
    close() {
      return new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}
