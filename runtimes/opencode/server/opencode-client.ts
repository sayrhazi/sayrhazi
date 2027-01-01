// Client OpenCode v2 pour Sayrhazi — transport unique vers le serveur local.
//
// Adossé au client généré officiel `@opencode/client` (types alignés sur
// l'OpenAPI capturé en phase 0, version 2.7.0). Ce wrapper présente des
// signatures stables pour le reste du serveur Sayrhazi (handlers HTTP,
// watcher) quel que soit le détail du client généré, et normalise les
// erreurs en une seule classe.
//
// Auth : le serveur v2 exige un Basic `opencode:<mot de passe>` ; Sayrhazi
// génère son propre secret au lancement, le fournit au processus serveur
// via OPENCODE_PASSWORD, et l'envoie ici en en-tête. Aucun compte requis.
import { OpenCode, type OpenCodeClient } from "@opencode/client";
import type {
  AgentInfo,
  ConfigGetOutput,
  FormInfo,
  ModelListOutput,
  PermissionRequest,
  ProviderListOutput,
  ServerInfo,
  SessionActive,
  SessionInfo,
  SessionInterruptResponse,
  SessionMessagesResponse,
  SessionRevert,
  SessionsResponse,
} from "@opencode/client";

export class OpenCodeClientError extends Error {
  readonly status?: number;
  readonly body?: unknown;
  readonly cause?: unknown;

  constructor(message: string, opts: { status?: number; body?: unknown; cause?: unknown } = {}) {
    super(message);
    this.name = "OpenCodeClientError";
    this.status = opts.status;
    this.body = opts.body;
    this.cause = opts.cause;
  }
}

export interface ModelRef {
  id: string;
  providerID: string;
  variant?: string;
}

export interface CreateSessionInput {
  agent?: string;
  title?: string;
  model?: ModelRef;
  parentID?: string;
  directory?: string;
}

export interface ListSessionsInput {
  directory?: string;
  parentID?: string | null;
  search?: string;
  limit?: number;
  order?: "asc" | "desc";
  cursor?: string;
}

export interface PromptFileInput {
  uri: string;
  source?: { type: "inline" } | { type: "uri"; uri: string };
  name?: string;
  description?: string;
  mention?: { start: number; end: number; text: string };
}

export interface PromptInput {
  text: string;
  files?: PromptFileInput[];
  agents?: Array<{ name: string; mention?: { start: number; end: number; text: string } }>;
  skills?: Array<{
    id: string;
    name: string;
    text?: string;
    mention?: { start: number; end: number; text: string };
  }>;
  resume?: boolean;
  delivery?: string;
}

export type PermissionDecision = "once" | "always" | "reject";

export type FormAnswer = Record<string, string | number | boolean | readonly string[]>;

export interface OpenCodeClientOptions {
  baseUrl: string;
  password?: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

function basicAuthHeader(password: string): string {
  return "Basic " + Buffer.from(`opencode:${password}`, "utf-8").toString("base64");
}

/**
 * Statut HTTP au mieux : le client généré ne le propage pas toujours
 * (son erreur porte surtout le corps décodé). On cherche en surface
 * puis dans les sous-objets error/cause/response, sans jamais inventer.
 */
function errorStatus(err: unknown, depth = 0): number | undefined {
  if (!err || typeof err !== "object" || depth > 3) return undefined;
  const e = err as Record<string, unknown>;
  for (const key of ["status", "statusCode"]) {
    const v = e[key];
    if (typeof v === "number") return v;
  }
  for (const key of ["error", "cause", "response", "data", "body"]) {
    const found = errorStatus(e[key], depth + 1);
    if (found !== undefined) return found;
  }
  const message = e["message"];
  if (typeof message === "string") {
    const m = message.match(/(?:HTTP|status)\D*(\d{3})/i);
    if (m) return Number(m[1]);
  }
  return undefined;
}

function errorBody(err: unknown): unknown {
  if (!err || typeof err !== "object") return err;
  const e = err as Record<string, unknown>;
  return e["body"] ?? e["error"] ?? e["data"] ?? err;
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    const inner = e["error"];
    if (inner && typeof inner === "object") {
      const m = (inner as Record<string, unknown>)["message"];
      if (typeof m === "string" && m) return m;
    }
    const m = e["message"];
    if (typeof m === "string" && m) return m;
  }
  return fallback;
}

export class SayrhaziOpenCodeClient {
  readonly baseUrl: string;
  private readonly client: OpenCodeClient;

  constructor(opts: OpenCodeClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    const hasAuth = Object.keys(headers).some((k) => k.toLowerCase() === "authorization");
    if (opts.password && !hasAuth) {
      headers["authorization"] = basicAuthHeader(opts.password);
    }
    this.client = OpenCode.make({
      baseUrl: this.baseUrl,
      headers,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  private async call<T>(label: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof OpenCodeClientError) throw err;
      const status = errorStatus(err);
      const message = errorMessage(err, `${label}: erreur inconnue`);
      throw new OpenCodeClientError(status ? `${label} (HTTP ${status}): ${message}` : `${label}: ${message}`, {
        status,
        body: errorBody(err),
        cause: err,
      });
    }
  }

  private location(directory?: string): { location?: { directory: string } } {
    return directory ? { location: { directory } } : {};
  }

 /* -------------------------------------------------------------- */
 /* Serveur / agents / catalogues */
 /* -------------------------------------------------------------- */

  info(): Promise<ServerInfo> {
    return this.call("server info", () => this.client.server.info());
  }

  listAgents(directory?: string): Promise<{ location: unknown; data: AgentInfo[] }> {
    return this.call("agent list", () =>
      this.client.agent.list(directory ? { location: { directory } } : undefined),
    ) as Promise<{ location: unknown; data: AgentInfo[] }>;
  }

  async getAgent(agentID: string, directory?: string): Promise<AgentInfo> {
    const result: any = await this.call("agent get", () =>
      this.client.agent.get({ agentID, ...this.location(directory) }),
    );
 // Le client généré expose ici l'enveloppe complète {data: AgentInfo}.
    return (result?.data ?? result) as AgentInfo;
  }

  listModels(directory?: string): Promise<ModelListOutput> {
    return this.call("model list", () =>
      this.client.model.list(directory ? { location: { directory } } : undefined),
    );
  }

  listProviders(directory?: string): Promise<ProviderListOutput> {
    return this.call("provider list", () =>
      this.client.provider.list(directory ? { location: { directory } } : undefined),
    );
  }

  getConfig(directory?: string): Promise<ConfigGetOutput> {
    return this.call("config get", () =>
      this.client.config.get(directory ? { location: { directory } } : undefined),
    );
  }

 /* -------------------------------------------------------------- */
 /* Sessions */
 /* -------------------------------------------------------------- */

  createSession(input: CreateSessionInput = {}): Promise<SessionInfo> {
    return this.call("session create", () =>
      this.client.session.create({
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.parentID ? { parentID: input.parentID } : {}),
        ...(input.directory ? { location: { directory: input.directory } } : {}),
      }),
    );
  }

  listSessions(input: ListSessionsInput = {}): Promise<SessionsResponse> {
    return this.call("session list", () =>
      this.client.session.list({
        ...(input.directory ? { directory: input.directory } : {}),
        ...(input.parentID !== undefined ? { parentID: input.parentID } : {}),
        ...(input.search ? { search: input.search } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.order ? { order: input.order } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
      }),
    );
  }

  async listChildren(sessionID: string, directory?: string): Promise<SessionInfo[]> {
    const resp = await this.listSessions({ parentID: sessionID, directory });
    return resp.data;
  }

  getSession(sessionID: string): Promise<SessionInfo> {
    return this.call("session get", () => this.client.session.get({ sessionID }));
  }

  removeSession(sessionID: string): Promise<void> {
    return this.call("session remove", () => this.client.session.remove({ sessionID }));
  }

  renameSession(sessionID: string, title: string): Promise<void> {
    return this.call("session update", () =>
      this.client.session.update({ sessionID, title }),
    );
  }

 /** Sessions en cours d'exécution : {sessionID: {type: "running"}}. */
  activeSessions(): Promise<Record<string, SessionActive>> {
    return this.call("session active", () => this.client.session.active());
  }

  switchModel(sessionID: string, model: ModelRef): Promise<void> {
    return this.call("session switchModel", () =>
      this.client.session.switchModel({ sessionID, model }),
    );
  }

  switchAgent(sessionID: string, agent: string): Promise<void> {
    return this.call("session switchAgent", () =>
      this.client.session.switchAgent({ sessionID, agent }),
    );
  }

 /* -------------------------------------------------------------- */
 /* Messages */
 /* -------------------------------------------------------------- */

  prompt(sessionID: string, input: PromptInput) {
    return this.call("session prompt", () =>
      this.client.session.prompt({
        sessionID,
        text: input.text,
        ...(input.files ? { files: input.files } : {}),
        ...(input.agents ? { agents: input.agents } : {}),
        ...(input.skills ? { skills: input.skills } : {}),
        ...(input.resume !== undefined ? { resume: input.resume } : {}),
      }),
    );
  }

  waitForIdle(sessionID: string): Promise<void> {
    return this.call("session wait", () => this.client.session.wait({ sessionID }));
  }

  listMessages(
    sessionID: string,
    opts: { limit?: number; order?: "asc" | "desc"; cursor?: string } = {},
  ): Promise<SessionMessagesResponse> {
    return this.call("message list", () =>
      this.client.message.list({
        sessionID,
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
        ...(opts.order ? { order: opts.order } : {}),
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      }),
    );
  }

 /** Envoie un prompt, attend la fin du tour, relit les messages. */
  async promptAndWait(
    sessionID: string,
    input: PromptInput,
  ): Promise<SessionMessagesResponse["data"]> {
    await this.prompt(sessionID, input);
    await this.waitForIdle(sessionID);
    const resp = await this.listMessages(sessionID);
    const data = (resp as { data?: unknown })?.data;
    return (Array.isArray(data) ? data : []) as SessionMessagesResponse["data"];
  }

  async interrupt(sessionID: string): Promise<SessionInterruptResponse> {
    const result = await this.call("session interrupt", () =>
      this.client.session.interrupt({ sessionID }),
    );
    const maybe = result as unknown as Record<string, any>;
    if (maybe && typeof maybe.interrupted === "boolean") return result;
    if (maybe?.data && typeof maybe.data.interrupted === "boolean") return maybe.data;
    return { interrupted: false } as SessionInterruptResponse;
  }

 /* -------------------------------------------------------------- */
 /* Revert */
 /* -------------------------------------------------------------- */

  revertStage(sessionID: string, messageID: string, files?: boolean): Promise<SessionRevert> {
    return this.call("session revert stage", () =>
      this.client.session.revert.stage({
        sessionID,
        messageID,
        ...(files !== undefined ? { files } : {}),
      }),
    );
  }

  revertCommit(sessionID: string): Promise<void> {
    return this.call("session revert commit", () =>
      this.client.session.revert.commit({ sessionID }),
    );
  }

  revertClear(sessionID: string): Promise<void> {
    return this.call("session revert clear", () =>
      this.client.session.revert.clear({ sessionID }),
    );
  }

 /* -------------------------------------------------------------- */
 /* Permissions et formulaires */
 /* -------------------------------------------------------------- */

  listPermissions(sessionID: string): Promise<PermissionRequest[]> {
    return this.call("permission list", () =>
      this.client.permission.list({ sessionID }),
    );
  }

  listPendingPermissions(directory?: string) {
    return this.call("permission request list", () =>
      this.client.permission.request.list(
        directory ? { location: { directory } } : undefined,
      ),
    );
  }

  replyPermission(
    sessionID: string,
    requestID: string,
    decision: PermissionDecision,
    message?: string,
  ): Promise<void> {
    return this.call("permission reply", () =>
      this.client.permission.reply({
        sessionID,
        requestID,
        decision,
        ...(message ? { message } : {}),
      }),
    );
  }

  listForms(sessionID: string): Promise<FormInfo[]> {
    return this.call("session form list", () =>
      this.client.session.form.list({ sessionID }),
    );
  }

  replyForm(sessionID: string, formID: string, answer: FormAnswer): Promise<void> {
    return this.call("session form reply", () =>
      this.client.session.form.reply({ sessionID, formID, answer }),
    );
  }

  cancelForm(sessionID: string, formID: string, message?: string): Promise<void> {
    return this.call("session form cancel", () =>
      this.client.session.form.cancel({
        sessionID,
        formID,
        ...(message ? { message } : {}),
      }),
    );
  }

 /**
 * Flux d'événements v2 (`GET /api/event`), en itération asynchrone.
 * Les événements sont livrés tels que décodés par le client généré
 * ({id, type, data, ...}) ; l'adaptation vers les kinds internes du
 * dashboard appartient à `sse-adapter.ts`.
 */
  subscribeEvents(opts: { types?: string[]; signal?: AbortSignal } = {}): AsyncIterable<unknown> {
 // Le client généré prend un seul objet d'options {types?, signal?}.
    return this.client.event.subscribe({
      ...(opts.types ? { types: opts.types } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    } as any) as AsyncIterable<unknown>;
  }
}

export function createOpenCodeClient(opts: OpenCodeClientOptions): SayrhaziOpenCodeClient {
  return new SayrhaziOpenCodeClient(opts);
}
