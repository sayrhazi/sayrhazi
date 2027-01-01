// Magasin de sessions du watcher : appels publiés, état YAML, rotation.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  clearRunningCall,
  decideSession,
  publishRunningCall,
  readRunningCalls,
  readWatcherState,
  sessionMaxUsage,
  touchRunningCall,
  writeWatcherState,
} from "../../runtimes/opencode/watcher/session-store.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function tempRoot(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-store-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixtureCreates(): string[] {
  const sql = readFileSync(join(REPO, "tests", "fixtures", "opencode-db-schema-v2.sql"), "utf-8")
    .replace(/\r\n/g, "\n");
  const wanted = ["project", "session_v2", "session_message", "session_part"];
  return sql
    .split(";\n")
    .map((c) => c.trim())
    .filter((c) => wanted.some((t) => c.startsWith(`CREATE TABLE \`${t}\``)))
    .map((c) => c + ";");
}

function setupDb(root: string, opts: { tokensInput: number; compacting: number | null }): string {
  const dbPath = join(root, "opencode.db");
  const db = new DatabaseSync(dbPath);
  for (const stmt of fixtureCreates()) db.exec(stmt);
  db.prepare(
    "INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('p1', ?, 0, 0, '[]')",
  ).run(root.replace(/\\/g, "/"));
  db.prepare(
    "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, cost," +
      " tokens_input, tokens_output, agent, time_created, time_updated, time_compacting)" +
      " VALUES ('ses_stockee', 'p1', 'slug1', ?, 'Sayrhazi FEATURE-001 ali run1', '2.7.0', 0, 0, 0, 'ali', 100, 200, ?)",
  ).run(root.replace(/\\/g, "/"), opts.compacting);
  db.prepare(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)" +
      " VALUES ('m1', 'ses_stockee', 'assistant', 1, 100, 100, ?)",
  ).run(
    JSON.stringify({
      id: "m1",
      type: "assistant",
      agent: "ali",
      model: { id: "big-pickle", providerID: "opencode" },
      content: [],
      tokens: { input: opts.tokensInput, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 100 },
    }),
  );
  db.close();
  return dbPath;
}

test("appels en cours : publier, toucher, retirer", (t) => {
  const root = tempRoot(t);
  const token = publishRunningCall(root, {
    run_id: "20261228-120000-abcd",
    task_id: "FEATURE-001",
    agent: "ali",
    title: "Sayrhazi FEATURE-001 ali 20261228-120000-abcd",
    session_id: "",
    stage: "design",
    report: "frontend.txt",
    model: "opencode/big-pickle",
  });
  let calls = readRunningCalls(root);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, token);
  assert.equal(calls[0].agent, "ali");
  const before = calls[0].heartbeat_at;
  touchRunningCall(root, token);
  calls = readRunningCalls(root);
  assert.ok(calls[0].heartbeat_at >= before);
  clearRunningCall(root, token);
  assert.deepEqual(readRunningCalls(root), []);
});

test("état watcher : aller-retour et tâche différente réinitialisée", (t) => {
  const root = tempRoot(t);
  writeWatcherState(root, {
    task_id: "FEATURE-001",
    sessions: {
      ali: {
        session_id: "ses_1",
        created_at: "2026-12-28T10:00:00+04:00",
        last_usage_pct: "12 %",
        last_checked: "2026-12-28T11:00:00+04:00",
        rotation_pending: true,
        last_time_compacting: 4242,
      },
    },
  });
  const read = readWatcherState(root, "FEATURE-001");
  assert.equal(read.sessions["ali"]?.session_id, "ses_1");
  assert.equal(read.sessions["ali"]?.rotation_pending, true);
  assert.deepEqual(readWatcherState(root, "AUTRE-001").sessions, {});
});

test("sessionMaxUsage : bloc session relu, borné, défaut 85", (t) => {
  const root = tempRoot(t);
  mkdirSync(join(root, ".opencode"), { recursive: true });
  writeFileSync(join(root, ".opencode", "sayrhazi.yaml"), "session:\n  max_usage: 42\n", "utf-8");
  assert.equal(sessionMaxUsage(root), 42);
  writeFileSync(join(root, ".opencode", "sayrhazi.yaml"), "session:\n  max_usage: 999\n", "utf-8");
  assert.equal(sessionMaxUsage(root), 100);
  writeFileSync(join(root, ".opencode", "sayrhazi.yaml"), "project:\n  name: X\n", "utf-8");
  assert.equal(sessionMaxUsage(root), 85);
});

test("decideSession : réutilisation, rotation sur usage, compaction, base absente", (t) => {
  const root = tempRoot(t);
  const dbPath = setupDb(root, { tokensInput: 10, compacting: 111 });
  const seedStored = (extra: Record<string, unknown>) =>
    writeWatcherState(root, {
      task_id: "FEATURE-001",
      sessions: { ali: { session_id: "ses_stockee", ...extra } },
    });

 // Pas de base : rotation conservatrice.
  seedStored({ last_time_compacting: 111 });
  let decision = decideSession(root, "FEATURE-001", "ali", null, REPO);
  assert.equal(decision.rotation, true);
  assert.equal(decision.sessionIdToUse, null);

 // Usage faible, compaction inchangée : réutilisation.
  decision = decideSession(root, "FEATURE-001", "ali", dbPath, REPO);
  assert.equal(decision.rotation, false);
  assert.equal(decision.sessionIdToUse, "ses_stockee");

 // Compaction avancée depuis l'état stocké : rotation.
  seedStored({ last_time_compacting: 999 });
  decision = decideSession(root, "FEATURE-001", "ali", dbPath, REPO);
  assert.equal(decision.rotation, true);

 // rotation_pending déjà posé : rotation.
  seedStored({ last_time_compacting: 111, rotation_pending: true });
  decision = decideSession(root, "FEATURE-001", "ali", dbPath, REPO);
  assert.equal(decision.rotation, true);
});
