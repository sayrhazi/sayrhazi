// Moteur du watcher (tick unique, lanceur injecté) sur projet temporaire.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadState } from "../../engine/state/state.js";
import { WatcherEngine } from "../../runtimes/opencode/watcher/engine.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function writeReport(root: string, name: string, lines: string[]): void {
  mkdirSync(join(root, ".opencode", "resume"), { recursive: true });
  writeFileSync(join(root, ".opencode", "resume", name), lines.join("\n") + "\n", "utf-8");
}

const PLAN = [
  "task_id: FEATURE-001",
  "agent: architect",
  "status: VALIDÉ",
  'completed_at: "2026-09-26T10:00:00+04:00"',
  "summary: Plan.",
];
const BACKEND = [
  "task_id: FEATURE-001",
  "agent: build-back",
  "status: TERMINÉ",
  'completed_at: "2026-09-26T10:00:00+04:00"',
  "summary: Fait.",
];

test("tick : déclenche la review, rapport produit, état persisté", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-engine-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".opencode"), { recursive: true });
  writeFileSync(
    join(root, ".opencode", "workflow.yaml"),
    [
      "workflow:",
      "  mode: supervised",
      "  auto_start: false",
      "  max_parallel_agents: 3",
      "stages:",
      "  - id: review",
      "    agent: reviewer",
      "    trigger:",
      "      report: backend.txt",
      "      status: TERMINÉ",
      "    auto: true",
      "",
    ].join("\n"),
    "utf-8",
  );
  writeReport(root, "plan.txt", PLAN);
  writeReport(root, "backend.txt", BACKEND);

  let seenPrompt = "";
  const engine = new WatcherEngine(root, {
    dbPath: null,
    kernelRootDir: REPO,
    runCall: async (input) => {
      seenPrompt = input.prompt;
      writeReport(root, "review.txt", [
        "task_id: FEATURE-001",
        "agent: reviewer",
        "status: VALIDÉ",
        'completed_at: "2026-09-26T12:00:00+04:00"',
        "summary: Revue ok.",
      ]);
      return {
        code: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        runId: "20261228-120000-abcd",
        title: input.title ?? "t",
        fullModel: "",
        missing: false,
      };
    },
  });

  const first = await engine.tickOnce();
  assert.equal(first.action, "triggered");
  assert.equal(first.stage, "review");
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.match(seenPrompt, /FEATURE-001/);
  assert.match(seenPrompt, /Ne produis QUE \.opencode\/resume\/review\.txt/);
  assert.ok(existsSync(join(root, ".opencode", "resume", "review.txt")));

  const state = loadState(root);
  assert.ok(state);
  assert.ok(
    (state!["workflow"]["completed_stages"] as string[]).includes("review"),
    JSON.stringify(state),
  );

  const journal = readFileSync(join(root, ".opencode", "history", "workflow-log.md"), "utf-8");
  assert.match(journal, /review déclenchée pour FEATURE-001/);

  const second = await engine.tickOnce();
  assert.equal(second.action, "none");
});

function setupReworkQa(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-engine-reworkqa-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".opencode"), { recursive: true });
  writeFileSync(
    join(root, ".opencode", "workflow.yaml"),
    [
      "workflow:",
      "  mode: supervised",
      "  auto_start: false",
      "  max_parallel_agents: 1",
      "stages:",
      "  - id: rework_qa",
      "    agent: build-back",
      "    trigger:",
      "      report: qa.txt",
      "      status: À COMPLÉTER",
      "    auto: true",
      "",
    ].join("\n"),
    "utf-8",
  );
  writeReport(root, "plan.txt", PLAN);
  writeReport(root, "qa.txt", [
    "task_id: FEATURE-001",
    "agent: qa",
    "status: À COMPLÉTER",
    'completed_at: "2026-09-26T10:00:00+04:00"',
    "summary: À compléter.",
  ]);
  writeReport(root, "rework-qa.txt", [
    "task_id: FEATURE-001",
    "agent: architect",
    "status: À IMPLÉMENTER",
    'completed_at: "2026-09-26T12:00:00+04:00"',
    "summary: Triage produit.",
  ]);
  return root;
}

function setMtime(root: string, name: string, epochSec: number): void {
  const p = join(root, ".opencode", "resume", name);
  utimesSync(p, epochSec, epochSec);
}

test("rework_qa : triage déjà produit et plus récent que qa.txt -> aucun appel", async (t) => {
  const root = setupReworkQa(t);
  const now = Math.floor(Date.now() / 1000);
  setMtime(root, "plan.txt", now - 40);
  setMtime(root, "qa.txt", now - 20);
  setMtime(root, "rework-qa.txt", now);
  const engine = new WatcherEngine(root, {
    dbPath: null,
    kernelRootDir: REPO,
    runCall: async () => {
      throw new Error("ne doit pas être appelé");
    },
  });
  const result = await engine.tickOnce();
  assert.equal(result.action, "none", JSON.stringify(result));
});

test("rework_qa : qa.txt plus récent que le triage -> architect relancé", async (t) => {
  const root = setupReworkQa(t);
  const now = Math.floor(Date.now() / 1000);
  setMtime(root, "plan.txt", now - 40);
  setMtime(root, "rework-qa.txt", now - 20);
  setMtime(root, "qa.txt", now);
  const calls: string[] = [];
  const engine = new WatcherEngine(root, {
    dbPath: null,
    kernelRootDir: REPO,
    runCall: async (input) => {
      calls.push(input.agentFile);
      return {
        code: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        runId: "20261228-120000-abcd",
        title: input.title ?? "t",
        fullModel: "",
        missing: false,
      };
    },
  });
  const result = await engine.tickOnce();
  assert.equal(result.action, "triggered", JSON.stringify(result));
  assert.equal(result.stage, "rework_qa");
  assert.deepEqual(calls, ["nasuya"]);
});

test("tick sans aucun état ni rapport : rien à faire", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-engine-vide-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const engine = new WatcherEngine(root, {
    dbPath: null,
    kernelRootDir: REPO,
    runCall: async () => {
      throw new Error("ne doit pas être appelé");
    },
  });
  const result = await engine.tickOnce();
  assert.equal(result.action, "none");
  assert.equal(result.reason, "no-usable-stage");
});

test("stop pendant un appel : les branches suivantes ne sont pas lancées", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-engine-stop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".opencode"), { recursive: true });
  writeFileSync(
    join(root, ".opencode", "workflow.yaml"),
    [
      "workflow:",
      "  mode: supervised",
      "  auto_start: false",
      "  max_parallel_agents: 1",
      "stages:",
      "  - id: review",
      "    agent: reviewer",
      "    trigger:",
      "      report: backend.txt",
      "      status: TERMINÉ",
      "    auto: true",
      "  - id: security",
      "    agent: security",
      "    trigger:",
      "      report: backend.txt",
      "      status: TERMINÉ",
      "    auto: true",
      "",
    ].join("\n"),
    "utf-8",
  );
  writeReport(root, "plan.txt", PLAN);
  writeReport(root, "backend.txt", BACKEND);

  const calls: string[] = [];
  const engine = new WatcherEngine(root, {
    dbPath: null,
    kernelRootDir: REPO,
    intervalMs: 60_000,
    runCall: async (input) => {
      calls.push(input.agentFile);
      engine.stop();
      const isSecurity = input.agentFile.includes("hifadhui");
      writeReport(root, isSecurity ? "security.txt" : "review.txt", [
        "task_id: FEATURE-001",
        isSecurity ? "agent: security" : "agent: reviewer",
        "status: VALIDÉ",
        'completed_at: "2026-09-26T12:00:00+04:00"',
        "summary: Ok.",
      ]);
      return {
        code: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        runId: "20261228-120000-abcd",
        title: input.title ?? "t",
        fullModel: "",
        missing: false,
      };
    },
  });
  t.after(() => engine.stop());

  assert.equal(engine.start(), true);
  for (let i = 0; i < 100 && calls.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(calls.length >= 1, "le premier appel doit avoir lieu");
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(calls.length, 1, `appels lancés : ${calls.join(", ")}`);
  assert.equal(engine.status().running, false);
});
