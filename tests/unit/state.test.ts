// État + réconciliation : aller-retour fichier et scénarios de reprise.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  defaultState,
  loadState,
  reconcile,
  saveState,
  validateState,
} from "../../engine/state/state.js";

function tempRoot(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-state-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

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
const BACKEND_OK = [
  "task_id: FEATURE-001",
  "agent: build-back",
  "status: TERMINÉ",
  'completed_at: "2026-09-26T10:00:00+04:00"',
  "summary: Fait.",
];

test("aller-retour save/load et validation", (t) => {
  const root = tempRoot(t);
  saveState(root, defaultState("FEATURE-001"));
  const loaded = loadState(root);
  assert.equal(loaded?.["workflow"]?.["task_id"], "FEATURE-001");
  assert.deepEqual(validateState(loaded), []);
  assert.deepEqual(validateState(null), ["workflow: mapping requis"]);
  assert.deepEqual(validateState({ workflow: { status: "INCONNU" } }).length >= 2, true);
});

test("réconciliation sans état ni rapport : rien à réconcilier", (t) => {
  const root = tempRoot(t);
  const [state, notes] = reconcile(root);
  assert.equal(state, null);
  assert.ok(notes.some((n) => n.includes("rien à réconcilier")), notes.join(" | "));
});

test("réconciliation : plan + backend valides terminent planning/implementation", (t) => {
  const root = tempRoot(t);
  writeReport(root, "plan.txt", PLAN);
  writeReport(root, "backend.txt", BACKEND_OK);
  const [state, notes] = reconcile(root);
  assert.ok(state);
  const wf = state!["workflow"];
  assert.equal(wf["task_id"], "FEATURE-001");
  assert.ok(wf["completed_stages"].includes("planning"), JSON.stringify(wf));
  assert.ok(wf["completed_stages"].includes("implementation"), JSON.stringify(wf));
  assert.ok(wf["current_stages"].includes("review"), JSON.stringify(wf));
  assert.ok(!notes.some((n) => n.includes("ignoré")), notes.join(" | "));
});

test("réconciliation : CORRECTIONS relance l'implémentation", (t) => {
  const root = tempRoot(t);
  writeReport(root, "plan.txt", PLAN);
  writeReport(root, "backend.txt", BACKEND_OK);
  writeReport(root, "review.txt", [
    "task_id: FEATURE-001",
    "agent: reviewer",
    "status: CORRECTIONS NÉCESSAIRES",
    'completed_at: "2026-09-26T10:00:00+04:00"',
    "summary: À corriger.",
  ]);
  const [state, notes] = reconcile(root);
  assert.ok(state);
  const wf = state!["workflow"];
  assert.ok(!wf["completed_stages"].includes("implementation"), JSON.stringify(wf));
  assert.ok(
    wf["pending_stages"].includes("implementation") || wf["current_stages"].includes("implementation"),
    JSON.stringify(wf),
  );
  assert.ok(notes.some((n) => n.includes("implementation à reprendre")), notes.join(" | "));
});
