// Moteur du watcher Sayrhazi — boucle de transitions (tranches T4b-1/T4b-2).
//
// Un tick : snapshot des rapports surveillés, prune des déclencheurs
// périmés/archivés, conditions du projet, reprise persistante,
// éligibilité des étapes automatiques, garde de consommation et de
// rework bornée, exécution des branches (séquentielle ou parallélisme
// borné), journalisation et persistance de l'état réconcilié.
// Boucle `run_generic` ; le lanceur de
// chaque étape (`opencode run`) est injectable pour les tests.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  loadState,
  reconcile,
  saveState,
  type WorkflowStateData,
} from "../../../engine/state/state.js";
import { parseWorkflow } from "../../../engine/workflow/workflow.js";
import { resumeDir } from "../../../engine/paths.js";
import { opencodeDbPath } from "../shared/opencode-db.js";
import { ROLE_AGENT_FILE, ROLE_REPORT } from "../server/project-data.js";
import {
  decideSession,
  recordSessionAfterRun,
  acquireLock,
  releaseLock,
  lockHolderPid,
  touchLock,
} from "./session-store.js";
import {
  agentModel,
  cancelActiveAgentCalls,
  formatDuration,
  runAgentCall,
  shortModel,
  type RunAgentCallInput,
  type RunAgentCallResult,
} from "./runner.js";
import {
  buildSnapshot,
  consumptionCycle,
  contentHashes,
  classifyFailure,
  eligibleTransitions,
  fullstackSectionStatus,
  loadCounters,
  maxParallelAgents,
  MAX_REWORK,
  pruneStaleTriggers,
  readConditions,
  recordConsumption,
  recordRepriseAttempt,
  replayInvalidation,
  saveCounters,
  selectAutoStages,
  trackReprise,
  watchedReports,
  REWORK_STAGES,
  type FoundItem,
} from "./decisions.js";

export { readConditions };

export const AGENT_PROMPTS: Record<string, string> = {
  "build-back":
    "Build Sayrhazi task {task} : lis .opencode/resume/plan.txt et produis backend.txt",
  reviewer:
    "Review Sayrhazi task {task} : lis .opencode/resume/backend.txt et produis review.txt",
  security:
    "Audit Sayrhazi task {task} : lis .opencode/resume/backend.txt et produis security.txt",
  qa: "QA Sayrhazi task {task} : lis .opencode/resume/backend.txt et produis qa.txt",
  "build-front":
    "Design Sayrhazi task {task} : lis .opencode/resume/plan.txt et produis frontend.txt",
  frontend:
    "Frontend Sayrhazi task {task} : lis .opencode/resume/plan.txt, ecris uniquement ta section de .opencode/resume/fullstack.txt",
  backend:
    "Backend Sayrhazi task {task} : lis .opencode/resume/fullstack.txt (section frontend doit etre TERMINÉ), ecris uniquement ta section de .opencode/resume/fullstack.txt",
};

const OWN_REPORT: Record<string, string> = {
  "build-back": "backend.txt",
  reviewer: "review.txt",
  security: "security.txt",
  qa: "qa.txt",
  "build-front": "frontend.txt",
  frontend: "fullstack.txt",
  backend: "fullstack.txt",
};

const ALL_REPORTS = [
  "plan.txt",
  "review.txt",
  "security.txt",
  "qa.txt",
  "frontend.txt",
  "backend.txt",
  "fullstack.txt",
];

/** Clause anti-débordement : seul le rapport de l'agent peut être écrit. */
export function isolationClause(agent: string): string {
  const own = OWN_REPORT[agent ?? ""] ?? "";
  const others = ALL_REPORTS.filter((r) => r !== own).join(", ");
  return (
    `Ne produis QUE .opencode/resume/${own} : n'écris jamais ${others} ` +
    `(lecture autorisée, écriture interdite ; archivage vers .opencode/history/ autorisé).`
  );
}

export function journal(projectRoot: string, message: string): void {
  try {
    const history = join(projectRoot, ".opencode", "history", "workflow-log.md");
    mkdirSync(join(projectRoot, ".opencode", "history"), { recursive: true });
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp =
      `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    appendFileSync(history, `- [${stamp}] ${message}\n`, "utf-8");
  } catch {
 /* journal best-effort */
  }
}

export function outputVerified(
  projectRoot: string,
  outputReport: string,
  taskId: string,
): boolean {
  if (!outputReport) return false;
  const path = join(resumeDir(projectRoot), outputReport);
  if (!existsSync(path)) return false;
  try {
    return readFileSync(path, "utf-8").includes(taskId);
  } catch {
    return false;
  }
}

export type RunCallFn = (input: RunAgentCallInput) => Promise<RunAgentCallResult>;

export interface WatcherEngineOptions {
  dbPath?: string | null;
  kernelRootDir?: string;
  intervalMs?: number;
  runCall?: RunCallFn;
  log?: (message: string) => void;
}

export interface BranchResult {
  stage: string;
  agent: string;
  ok: boolean;
  kind: string;
}

export interface TickResult {
  action: "triggered" | "none" | "skipped";
  stage?: string;
  agent?: string;
  ok?: boolean;
  kind?: string;
  reason?: string;
  results?: BranchResult[];
}

const MAX_ATTEMPTS = 3;
const BACKOFF_SEC = [30, 90, 270];

type TodoItem = [string, Record<string, any>, string, string];

export class WatcherEngine {
  readonly root: string;
  private readonly opts: WatcherEngineOptions;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  started = false;
  private readonly lastKeys = new Set<string>();
  private readonly attempts = new Map<string, number>();
  private readonly retryDue = new Map<string, number>();
  private readonly quotaBlocked = new Set<string>();
  private readonly exhausted = new Set<string>();
  private readonly escalatedConsumption = new Set<string>();
  private readonly escalatedRework = new Set<string>();
  private counters: ReturnType<typeof loadCounters> | null = null;
  private lastDescription = "";
  private generation = 0;
  private tickGeneration: number | null = null;

  /** Le tick en cours est-il encore légitime (pas d'arrêt ni de redémarrage depuis son départ) ? */
  private tickAlive(): boolean {
    return this.tickGeneration === null || (this.started && this.tickGeneration === this.generation);
  }

  constructor(root: string, opts: WatcherEngineOptions = {}) {
    this.root = root;
    this.opts = opts;
  }

  private readonly logLines: string[] = [];

  private log(message: string): void {
    for (const line of message.split("\n")) {
      this.logLines.push(line);
      if (this.logLines.length > 500) this.logLines.shift();
    }
    try {
      this.opts.log?.(message);
    } catch {
 /* journal externe best-effort */
    }
  }

  /** Lignes de journal capturées (servies par /api/watcher-logs). */
  getLogs(): string[] {
    return [...this.logLines];
  }

  private dbPath(): string | null {
    return this.opts.dbPath !== undefined ? this.opts.dbPath : opencodeDbPath();
  }

  private kernelRootDir(): string {
    return this.opts.kernelRootDir ?? this.root;
  }

  status(): { running: boolean; pid: number | null } {
    return { running: this.started, pid: lockHolderPid(this.root) };
  }

  start(): boolean {
    if (this.started) return true;
    if (!acquireLock(this.root)) return false;
    this.generation += 1;
    this.started = true;
    touchLock(this.root);
    const intervalMs = this.opts.intervalMs ?? 30_000;
    this.timer = setInterval(() => {
      void this.tick().catch((err) => this.log(`ATTENTION : tick ignorée (${String(err)})`));
    }, intervalMs);
    this.timer.unref?.();
    void this.tick().catch((err) =>
      this.log(`ATTENTION : tick initial ignoré (${String(err)})`),
    );
    return true;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.generation += 1;
    const killed = cancelActiveAgentCalls();
    this.started = false;
    releaseLock(this.root);
    if (killed > 0) {
      this.log(`arrêt : ${killed} appel(s) agent interrompu(s).`);
    }
  }

  private setRunningAgents(agentFile: string | null): void {
    try {
      const state = loadState(this.root);
      if (!state) return;
      const wf = state["workflow"] as Record<string, unknown>;
      wf["running_agents"] = agentFile ? [agentFile] : [];
      saveState(this.root, state as WorkflowStateData);
    } catch {
 /* persistance best-effort */
    }
  }

  private stateAgentsAdd(agentFile: string | null): void {
    if (!agentFile) return;
    try {
      const state = loadState(this.root);
      if (!state) return;
      const wf = state["workflow"] as Record<string, unknown>;
      const running = Array.isArray(wf["running_agents"])
        ? (wf["running_agents"] as string[])
        : [];
      if (!running.includes(agentFile)) running.push(agentFile);
      wf["running_agents"] = running;
      saveState(this.root, state as WorkflowStateData);
    } catch {
 /* best-effort */
    }
  }

  private stateAgentsRemove(agentFile: string | null): void {
    if (!agentFile) return;
    try {
      const state = loadState(this.root);
      if (!state) return;
      const wf = state["workflow"] as Record<string, unknown>;
      const running = Array.isArray(wf["running_agents"])
        ? (wf["running_agents"] as string[]).filter((a) => a !== agentFile)
        : [];
      wf["running_agents"] = running;
      saveState(this.root, state as WorkflowStateData);
    } catch {
 /* best-effort */
    }
  }

 /** Déclenche une étape (agent + vérification du rapport). Retourne (ok, kind). */
  async triggerStage(
    stage: Record<string, any>,
    taskId: string,
  ): Promise<[boolean, string]> {
    const agent = String(stage["agent"] ?? "").trim().toLowerCase();
    const agentFile = ROLE_AGENT_FILE[agent] ?? agent;
    const outputReport = ROLE_REPORT[agent] ?? "";
    const trigger = (stage["trigger"] ?? {}) as Record<string, unknown>;
    const template = AGENT_PROMPTS[agent] ?? `Sayrhazi task {task} : avance l'étape ${String(stage["id"] ?? "?")}`;
    const prompt = template.replaceAll("{task}", taskId) + " " + isolationClause(agent);

    const dbPath = this.dbPath();
    let sessionIdToUse: string | null = null;
    let storedCompacting: number | null = null;
    try {
      const decision = decideSession(
        this.root,
        taskId,
        agentFile,
        dbPath,
        this.kernelRootDir(),
      );
      sessionIdToUse = decision.sessionIdToUse;
      storedCompacting = decision.storedCompacting;
    } catch (err) {
      this.log(`ATTENTION : décision de session ignorée (${String(err)})`);
    }

    const [fullModel, modelShort] = agentModel(this.root, agentFile);
    const callLabel =
      `${String(trigger["report"] ?? "")} ${String(trigger["status"] ?? "")} (${taskId})` +
      ` -> appel de ${agentFile}` +
      (modelShort ? ` [${shortModel(fullModel)}]` : "");
    this.log(
      callLabel + "..." + (modelShort ? ` (modèle ${fullModel})` : ""),
    );

    if (!this.tickAlive()) return [false, "stopped"];

    const runCall = this.opts.runCall ?? runAgentCall;
    let result: RunAgentCallResult;
    try {
      result = await runCall({
        root: this.root,
        taskId,
        agentFile,
        prompt,
        stage: String(stage["id"] ?? ""),
        report: outputReport,
        sessionIdToUse,
        model: fullModel || undefined,
        onTick: (elapsed) =>
          this.log(
            `${agentFile} en cours... ${formatDuration(elapsed)} ecoulees (${taskId})`,
          ),
      });
    } catch (err) {
      this.log(`ERREUR inattendue : ${String(err)}`);
      return [false, "other"];
    }

    if (result.missing) {
      this.log("ERREUR : commande 'opencode' introuvable.");
      return [false, "opencode_missing"];
    }

    if (result.timedOut) {
      if (outputReport && outputVerified(this.root, outputReport, taskId)) {
        this.log(
          `${outputReport} produit malgré le timeout (processus bloqué après écriture).`,
        );
        journal(this.root, `${outputReport} produit malgré le timeout pour ${taskId}.`);
        return [true, "ok"];
      }
      return [false, "timeout"];
    }

 // Enregistrement de la session (ne bloque jamais l'appel).
    recordSessionAfterRun({
      projectRoot: this.root,
      taskId,
      agentFile,
      dbPath,
      sessionIdToUse,
      title: result.title,
      storedCompacting,
      kernelRootDir: this.kernelRootDir(),
    });

    if (result.stdout) {
      this.log(`============ AGENT · ${agentFile} ============`);
      this.log(result.stdout.trimEnd());
      this.log(`============ FIN · ${agentFile} ============`);
    }

    if (result.code !== 0) {
      this.log(`opencode erreur ${String(result.code)} :`);
      if (result.stderr) this.log(result.stderr.trimEnd());
      return [false, classifyFailure(result)];
    }

    if (!outputReport) return [true, "ok"];
    const outputPath = join(resumeDir(this.root), outputReport);
    if (!existsSync(outputPath)) {
      this.log(
        `ATTENTION : ${outputReport} absent après déclenchement. Vérifie la session ${agentFile}.`,
      );
      return [false, "other"];
    }
    let text: string;
    try {
      text = readFileSync(outputPath, "utf-8");
    } catch (exc) {
      this.log(`ATTENTION : ${outputReport} illisible (${String(exc)}).`);
      return [false, "other"];
    }
    if (!text.includes(taskId)) {
      this.log(`ATTENTION : ${outputReport} ne mentionne pas ${taskId}.`);
      return [false, "other"];
    }
    this.log(`${outputReport} vérifié pour ${taskId}.`);
    return [true, "ok"];
  }

  private async runBranch(
    stage: Record<string, any>,
    taskId: string,
  ): Promise<[boolean, string]> {
    const sid = String(stage["id"] ?? "?");
    journal(this.root, `${sid} déclenchée pour ${taskId}`);
    this.stateAgentsAdd(stage["agent"] ? String(stage["agent"]) : null);
    try {
      return await this.triggerStage(stage, taskId);
    } finally {
      this.stateAgentsRemove(stage["agent"] ? String(stage["agent"]) : null);
    }
  }

  private async runBranches(
    todo: TodoItem[],
    workers: number,
  ): Promise<{ okAny: boolean; doneKeys: string[]; failed: Array<[string, string, string]> }> {
    const done: string[] = [];
    const failed: Array<[string, string, string]> = [];
    if (todo.length === 0) return { okAny: false, doneKeys: done, failed };

    const sids = [...new Set(todo.map(([, stage]) => String(stage["id"] ?? "?")))].sort();
    const wave = `vague : ${sids.join(", ")} (${todo[0][2]})`;
    this.log("########## " + wave + " ##########");
    journal(this.root, wave);

    if (todo.length <= 1) {
      for (const [key, stage, taskId, why] of todo) {
        if (!this.tickAlive()) break;
        this.log(`État : ${why}`);
        const [ok, kind] = await this.runBranch(stage, taskId);
        journal(
          this.root,
          `${String(stage["id"] ?? "?")} ${ok ? "terminée" : "échouée"} pour ${taskId}`,
        );
        if (ok) {
          done.push(key);
        } else {
          failed.push([key, String(stage["id"] ?? "?"), kind]);
          if (kind === "quota") {
            this.log(
              `⚠ QUOTA atteint par ${String(stage["agent"])} - attente de réinitialisation.`,
            );
            journal(this.root, `QUOTA : pause (${String(stage["agent"])})`);
            return { okAny: false, doneKeys: done, failed };
          }
          this.log("Échec déclenchement, on réessaiera au prochain passage.");
        }
      }
      return { okAny: done.length > 0, doneKeys: done, failed };
    }

 // Parallélisme borné par max_parallel_agents.
    let nextIndex = 0;
    let quotaHit = false;
    let quotaAgent: string | null = null;
    const worker = async () => {
      while (nextIndex < todo.length) {
        if (!this.tickAlive()) return;
        const item = todo[nextIndex++];
        const [key, stage, taskId] = item;
        const sid = String(stage["id"] ?? "?");
        let ok: boolean;
        let kind: string;
        try {
          [ok, kind] = await this.runBranch(stage, taskId);
        } catch (exc) {
          this.log(`État : ${sid} erreur inattendue (${String(exc)})`);
          journal(this.root, `${sid} erreur inattendue (${String(exc)})`);
          ok = false;
          kind = "other";
        }
        journal(this.root, `${sid} ${ok ? "terminée" : "échouée"} pour ${taskId}`);
        if (ok) {
          done.push(key);
        } else {
          failed.push([key, sid, kind]);
          if (kind === "quota") {
            quotaHit = true;
            quotaAgent = String(stage["agent"] ?? "");
            this.log(
              `⚠ QUOTA atteint par ${quotaAgent} - mise en pause de la vague.`,
            );
          }
        }
      }
    };
    const poolSize = Math.max(1, Math.min(workers, todo.length));
    await Promise.all(Array.from({ length: poolSize }, () => worker()));
    if (quotaHit) {
      this.log(
        `⚠ QUOTA global détecté (${quotaAgent}) - vague en pause. Attente de réinitialisation du quota.`,
      );
      journal(this.root, `QUOTA global : pause vague (${quotaAgent})`);
      return { okAny: false, doneKeys: done, failed };
    }
    const names = new Map(todo.map(([key, stage]) => [key, String(stage["id"] ?? "?")]));
    const kinds = new Map(failed.map(([key, , kind]) => [key, kind]));
    const parts = [
      ...done
        .slice()
        .sort((a, b) => String(names.get(a)).localeCompare(String(names.get(b))))
        .map((k) => `${names.get(k)} OK`),
      ...failed
        .map(([k]) => k)
        .sort((a, b) => String(names.get(a)).localeCompare(String(names.get(b))))
        .map((k) => {
          const kind = kinds.get(k);
          return `${names.get(k)} ÉCHEC` + (kind && kind !== "other" ? ` (${kind})` : "");
        }),
    ];
    this.log(`Convergence : ${parts.join(", ")} (${done.length}/${todo.length})`);
    journal(this.root, `convergence (${done.length}/${todo.length}) : ${parts.join(", ")}`);
    return { okAny: done.length > 0, doneKeys: done, failed };
  }

  async tick(): Promise<TickResult> {
    if (this.ticking) return { action: "none", reason: "busy" };
    this.ticking = true;
    const gen = this.generation;
    this.tickGeneration = gen;
    try {
      return await this.tickOnce();
    } finally {
      if (this.tickGeneration === gen) this.tickGeneration = null;
      this.ticking = false;
    }
  }

  async tickOnce(): Promise<TickResult> {
 // Config du workflow (étapes utilisables).
    let config: Record<string, any> | null = null;
    const workflowPath = join(this.root, ".opencode", "workflow.yaml");
    if (existsSync(workflowPath)) {
      try {
        const [parsed, err] = parseWorkflow(readFileSync(workflowPath, "utf-8"));
        if (err) {
          this.log(`workflow.yaml illisible : ${err}`);
          return { action: "none", reason: "workflow-error" };
        }
        config = parsed as Record<string, any> | null;
      } catch (exc) {
        this.log(`workflow.yaml illisible : ${String(exc)}`);
        return { action: "none", reason: "workflow-error" };
      }
    }
    const [usable, selectNotes] = selectAutoStages(config);
    for (const note of selectNotes) this.log(`État : ${note}`);
    if (usable.length === 0) {
      return { action: "none", reason: "no-usable-stage" };
    }

    const watched = watchedReports(usable);
    const resume = resumeDir(this.root);
    const [triggers, outputs] = buildSnapshot(resume, watched, this.root);
    for (const note of pruneStaleTriggers(triggers, this.root)) {
      this.log(`État : ${note}`);
    }
    const conditions = readConditions(this.root);
    const reprise = trackReprise(this.root, triggers);
    const fullstackPath = join(resume, "fullstack.txt");
    const fullstackSections = existsSync(fullstackPath)
      ? {
          frontend: fullstackSectionStatus(fullstackPath, "frontend"),
          backend: fullstackSectionStatus(fullstackPath, "backend"),
        }
      : undefined;
    const repriseArg = reprise && Object.keys(reprise).length > 0 ? reprise : null;
    let found = eligibleTransitions(
      { stages: usable },
      triggers,
      conditions,
      outputs,
      {
        fullstackSections,
        invalidate: replayInvalidation(triggers, outputs, repriseArg),
        reprise: repriseArg,
      },
    );
    const [keptFound, consumptionKeys] = consumptionCycle(
      this.root,
      triggers,
      found,
      this.escalatedConsumption,
      (m) => this.log(m),
    );
    found = keptFound;

    const description =
      Object.entries(triggers)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, info]) => `${name} ${String(info["task_id"] ?? "")}/${String(info["status"] ?? "")}`)
        .join("; ") || "aucun rapport";
    if (description !== this.lastDescription) {
      this.log(`État : ${description}`);
      this.lastDescription = description;
    }

    if (this.counters === null) this.counters = loadCounters(this.root);

    const todo: TodoItem[] = [];
    const seenTargets = new Set<string>();
    let sourcesSnapshot: Record<string, string> | null = null;
    let retryPending = false;
    for (const [stage, taskId, why] of found) {
      const triggerReport = String((stage["trigger"] ?? {})["report"] ?? "");
      let key = `${String(stage["id"])}:${taskId}:${String(triggers[triggerReport]?.["hash"] ?? "")}`;
      if (REWORK_STAGES.includes(stage["id"] as any)) {
        key += `:${String(triggers["plan.txt"]?.["hash"] ?? "")}`;
      }
      if (this.lastKeys.has(key)) {
        this.log(`État : ${taskId} déjà déclenché pour ${String(stage["id"])}`);
        continue;
      }
      if (this.retryDue.has(key) && (this.retryDue.get(key) as number) > Date.now() / 1000) {
        retryPending = true;
        continue;
      }
      if (this.quotaBlocked.has(key)) {
        this.log(
          `État : ${String(stage["agent"])} bloqué quota (voir ci-dessus), pas de relance auto`,
        );
        continue;
      }
      if (this.exhausted.has(key)) continue;
      const marker = `${String(stage["agent"])}:${taskId}`;
      if (seenTargets.has(marker)) continue;
      seenTargets.add(marker);

      if (REWORK_STAGES.includes(stage["id"] as any)) {
        if (sourcesSnapshot === null) sourcesSnapshot = contentHashes(this.root);
        const ckey = `${String(stage["id"])}:${taskId}`;
        const entry = this.counters[ckey];
        let blocked = false;
        if (!entry) {
          this.counters[ckey] = { count: 1, sources: sourcesSnapshot };
        } else if (JSON.stringify(entry.sources) !== JSON.stringify(sourcesSnapshot)) {
          entry.count = 1;
          entry.sources = sourcesSnapshot;
        } else {
          entry.count = Number(entry.count ?? 0) + 1;
          if (entry.count > MAX_REWORK) blocked = true;
        }
        saveCounters(this.root, this.counters);
        if (blocked) {
          if (!this.escalatedRework.has(ckey)) {
            this.escalatedRework.add(ckey);
            const msg =
              `rework ${String(stage["id"])} (${taskId}) : ${MAX_REWORK} vacations ` +
              `sans changement de sources - escalade humaine, pas de relance auto`;
            this.log(`État : ${msg}`);
            journal(this.root, msg);
          }
          continue;
        }
      }
      todo.push([key, stage, taskId, why]);
    }

    if (todo.length === 0) {
      return {
        action: "none",
        reason: retryPending ? "retry-pending" : "no-eligible",
      };
    }

    const workers = Math.min(maxParallelAgents(config), todo.length);
    const { okAny, doneKeys, failed } = await this.runBranches(todo, workers);
    recordConsumption(this.root, consumptionKeys, todo, new Set(doneKeys), triggers);

    if (reprise && typeof reprise === "object" && (reprise as any)["id"]) {
      const repriseId = String((reprise as any)["id"]);
      const outcomes = new Map<string, string>();
      for (const key of doneKeys) outcomes.set(key, "ok");
      for (const [key, , kind] of failed) outcomes.set(key, kind || "failed");
      for (const [key, stage] of todo) {
        recordRepriseAttempt(
          this.root,
          repriseId,
          String(stage["agent"] ?? ""),
          outcomes.get(key) ?? "interrupted",
        );
      }
    }

    const doneSet = new Set(doneKeys);
    for (const key of doneKeys) {
      this.lastKeys.add(key);
      this.attempts.delete(key);
      this.retryDue.delete(key);
      this.exhausted.delete(key);
    }
    for (const [key, sid, kind] of failed) {
      const attempts = (this.attempts.get(key) ?? 0) + 1;
      this.attempts.set(key, attempts);
      if ((kind === "timeout" || kind === "network") && attempts < MAX_ATTEMPTS) {
        const delay = BACKOFF_SEC[Math.min(attempts - 1, BACKOFF_SEC.length - 1)];
        this.retryDue.set(key, Date.now() / 1000 + delay);
        this.log(
          `${sid} : erreur réseau/timeout. Nouvelle tentative dans ${delay}s (${attempts}/${MAX_ATTEMPTS})...`,
        );
      } else if (kind === "timeout" || kind === "network") {
        this.exhausted.add(key);
        this.log(`${sid} : 3 tentatives épuisées, échec normal pour cette version.`);
      } else if (kind === "quota") {
        this.quotaBlocked.add(key);
        this.log(`${sid} : échec - quota/rate limit du provider atteint.`);
        this.log("Aucun retry automatique pour éviter une boucle sur le quota.");
        this.log("Réessayez plus tard ou relancez le watcher.");
      } else {
        this.log(`${sid} : échec normal (${kind}), journalisé.`);
      }
    }
    if (okAny) this.log("En attente d'une autre tâche... (Ctrl+C pour arrêter)");

 // Persistance de l'avancement (réconciliation finale).
    try {
      const [finalState, finalNotes] = reconcile(this.root);
      void finalNotes;
      if (finalState) saveState(this.root, finalState);
    } catch {
 /* la réconciliation du tick suivant rattrapera */
    }

    const first = todo[0];
    const firstResult = failed.find(([k]) => k === first[0]);
    return {
      action: "triggered",
      stage: String(first[1]["id"] ?? "?"),
      agent: String(first[1]["agent"] ?? ""),
      ok: doneSet.has(first[0]),
      kind: doneSet.has(first[0]) ? "ok" : firstResult?.[2] ?? "other",
      results: todo.map(([key, stage]) => {
        const f = failed.find(([k]) => k === key);
        return {
          stage: String(stage["id"] ?? "?"),
          agent: String(stage["agent"] ?? ""),
          ok: doneSet.has(key),
          kind: doneSet.has(key) ? "ok" : f?.[2] ?? "other",
        };
      }),
    };
  }
}

export type { WorkflowStateData };
