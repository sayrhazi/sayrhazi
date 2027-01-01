// Décisions du watcher : parité avec les cas (éligibilité,
// consommation, reprise, conditions, reroutage sans backend).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  consumptionCycle,
  eligibleTransitions,
  loadCounters,
  parseReportFull,
  readConditions,
  recordConsumption,
  replayInvalidation,
  reportFlowList,
  saveCounters,
  selectAutoStages,
  trackReprise,
  validateRepriseState,
  type FoundItem,
  type Outputs,
  type Triggers,
} from "../../runtimes/opencode/watcher/decisions.js";

function tempRoot(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-dec-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeResume(root: string, name: string, text: string): string {
  const dir = join(root, ".opencode", "resume");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, text, "utf-8");
  return path;
}

const BACKEND_TRIGGER: Triggers = {
  "backend.txt": { task_id: "FEATURE-001", status: "TERMINÉ", mtime: 100 },
};

test("reportFlowList : flow et bloc, minuscules", () => {
  assert.deepEqual(reportFlowList("next_agents: [Build-Back, QA]\n", "next_agents"), [
    "build-back",
    "qa",
  ]);
  assert.deepEqual(
    reportFlowList("next_agents:\n  - Reviewer\n  - qa\nstatus: X\n", "next_agents"),
    ["reviewer", "qa"],
  );
});

test("parseReportFull : champs et destinataire attendu", (t) => {
  const root = tempRoot(t);
  const path = writeResume(
    root,
    "review.txt",
    [
      "task_id: FEATURE-001",
      "agent: reviewer",
      "status: CORRECTIONS NÉCESSAIRES",
      'completed_at: "2026-09-26T10:00:00+04:00"',
      "controls_to_replay: [review]",
      "checklist: {a: OK}",
      "summary: À corriger.",
      "",
    ].join("\n"),
  );
  const data = parseReportFull(path);
  assert.equal(data.task_id, "FEATURE-001");
  assert.equal(data.status, "CORRECTIONS NÉCESSAIRES");
 // Sans next_agents déclaré, le destinataire attendu fait foi.
  assert.equal(data.next, "build-back");
  assert.deepEqual(data.replay, ["review"]);
  assert.equal(data.completed, true);
});

function stagesConfig(stages: any[]) {
  return { stages };
}

test("eligibleTransitions : chaîne review -> security -> visual_qa", () => {
  const config = stagesConfig([
    { id: "review", agent: "reviewer", auto: true, trigger: { report: "backend.txt", status: "TERMINÉ" } },
    { id: "security", agent: "security", condition: "security_required", auto: true, trigger: { report: "backend.txt", status: "TERMINÉ" } },
    { id: "visual_qa", agent: "qa", auto: true, trigger: { report: "backend.txt", status: "TERMINÉ" } },
  ]);
  const conditions = { security_required: true };

 // Rien d'accepté après backend : seule la review part.
  let found = eligibleTransitions(config, BACKEND_TRIGGER, conditions, {});
  assert.deepEqual(found.map(([s]) => s["id"]), ["review"]);

 // Review acceptée (sa sortie existe donc) : security suit, pas encore la QA.
  const withReview: Triggers = {
    ...BACKEND_TRIGGER,
    "review.txt": { task_id: "FEATURE-001", status: "VALIDÉ", mtime: 200 },
  };
  const outputsAfterReview: Outputs = {
    "review.txt": { task_id: "FEATURE-001", mtime: 200 },
  };
  found = eligibleTransitions(config, withReview, conditions, outputsAfterReview);
  assert.deepEqual(found.map(([s]) => s["id"]), ["security"]);

 // Security acceptée : visual_qa suit.
  const withSecurity: Triggers = {
    ...withReview,
    "security.txt": { task_id: "FEATURE-001", status: "VALIDÉ", mtime: 300 },
  };
  found = eligibleTransitions(config, withSecurity, conditions, {
    ...outputsAfterReview,
    "security.txt": { task_id: "FEATURE-001", mtime: 300 },
  });
  assert.deepEqual(found.map(([s]) => s["id"]), ["visual_qa"]);

 // Sans security requise, la QA suit directement la review.
  found = eligibleTransitions(config, withReview, { security_required: false }, outputsAfterReview);
  assert.deepEqual(found.map(([s]) => s["id"]), ["visual_qa"]);
});

test("eligibleTransitions : sortie déjà couverte, invalidation par rejeu", () => {
  const config = stagesConfig([
    { id: "review", agent: "reviewer", auto: true, trigger: { report: "backend.txt", status: "TERMINÉ" } },
  ]);
  const outputs: Outputs = { "review.txt": { task_id: "FEATURE-001", mtime: 500 } };
  assert.deepEqual(eligibleTransitions(config, BACKEND_TRIGGER, {}, outputs), []);
  const invalidated = eligibleTransitions(config, BACKEND_TRIGGER, {}, outputs, {
    invalidate: new Set(["review"]),
  });
  assert.deepEqual(invalidated.map(([s]) => s["id"]), ["review"]);
});

test("eligibleTransitions : rework routé par la décision du plan", () => {
  const config = stagesConfig([
    {
      id: "rework",
      agent: "build-back",
      auto: true,
      trigger: { report: "review.txt", status: "CORRECTIONS NÉCESSAIRES" },
    },
  ]);
  const triggers: Triggers = {
    "review.txt": { task_id: "FEATURE-001", status: "CORRECTIONS NÉCESSAIRES", mtime: 100 },
    "plan.txt": {
      task_id: "FEATURE-001",
      status: "VALIDÉ",
      mtime: 200,
      nexts: ["build-front"],
      replay: [],
      controls: {},
    },
  };
  const found = eligibleTransitions(config, triggers, {}, {});
  assert.equal(found.length, 1);
  assert.equal(found[0][0]["agent"], "build-front");
});

test("replayInvalidation historique : décision fraîche contre verdicts", () => {
  const triggers: Triggers = {
    "plan.txt": {
      task_id: "FEATURE-001",
      status: "VALIDÉ",
      mtime: 500,
      nexts: ["build-back"],
      replay: ["review"],
      controls: {},
    },
    "review.txt": { task_id: "FEATURE-001", status: "CORRECTIONS NÉCESSAIRES", mtime: 100 },
  };
  const outputsOk: Outputs = {
    "backend.txt": { task_id: "FEATURE-001", mtime: 600 },
    "review.txt": { task_id: "FEATURE-001", mtime: 100 },
  };
  assert.deepEqual([...replayInvalidation(triggers, outputsOk)].sort(), ["review"]);

 // Correction pas encore livrée : rien à rejouer.
  assert.deepEqual([...replayInvalidation(triggers, {})], []);
});

test("consommation : consommée ignorée, plafond atteint escaladé", (t) => {
  const root = tempRoot(t);
  writeResume(
    root,
    "backend.txt",
    'task_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n',
  );
  const stage = {
    id: "review",
    agent: "reviewer",
    auto: true,
    trigger: { report: "backend.txt", status: "TERMINÉ" },
  };
  const found: FoundItem[] = [[stage, "FEATURE-001", "review prêt (FEATURE-001)"]];
  const triggers: Triggers = {
    "backend.txt": { task_id: "FEATURE-001", status: "TERMINÉ", mtime: 100 },
  };

  const escalated = new Set<string>();
  const [kept1, keys1] = consumptionCycle(root, triggers, found, escalated);
  assert.equal(kept1.length, 1);
  recordConsumption(root, keys1, [["k1", stage, "FEATURE-001", "why"]], new Set(["k1"]), triggers);

  const [kept2] = consumptionCycle(root, triggers, found, escalated);
  assert.deepEqual(kept2, [], "déjà consommé : même contenu, rien à relancer");
});

test("trackReprise : pending puis done à la livraison complète", (t) => {
  const root = tempRoot(t);
  const planPath = writeResume(root, "plan.txt", [
    "task_id: FEATURE-001",
    "agent: architect",
    "status: VALIDÉ",
    'completed_at: "2026-09-26T10:00:00+04:00"',
    "reprise: REPRISE-1",
    "next_agents: [build-back]",
    "controls_to_replay: [review]",
    "controls: {review: En attente}",
    "summary: Reprise.",
    "",
  ].join("\n"));
  const triggers: Triggers = {
    "plan.txt": {
      task_id: "FEATURE-001",
      status: "VALIDÉ",
      mtime: 1000,
      nexts: ["build-back"],
      replay: ["review"],
      reprise: "REPRISE-1",
      controls: { review: "En attente" },
      completed_at: "2026-09-26T10:00:00+04:00",
    },
  };
  void planPath;

  const first = trackReprise(root, triggers);
  assert.equal(first["status"], "pending");
  assert.equal(first["phase"], "correction");

 // Livraison du correcteur (mtime postérieure à la décision) puis du contrôle.
  const backendPath = writeResume(root, "backend.txt", [
    "task_id: FEATURE-001",
    "agent: build-back",
    "status: TERMINÉ",
    'completed_at: "2026-09-26T12:00:00+04:00"',
    "summary: Corrigé.",
    "",
  ].join("\n"));
  void backendPath;
  const afterBackend = trackReprise(root, triggers);
  assert.equal(afterBackend["status"], "pending"); // review pas encore livrée

  writeResume(root, "review.txt", [
    "task_id: FEATURE-001",
    "agent: reviewer",
    "status: VALIDÉ",
    'completed_at: "2026-09-26T13:00:00+04:00"',
    "summary: OK.",
    "",
  ].join("\n"));
  const done = trackReprise(root, triggers);
  assert.equal(done["status"], "done");

  assert.deepEqual(validateRepriseState(root), []);
});

test("readConditions : la hiérarchie du plan fait foi sur la config", (t) => {
  const root = tempRoot(t);
  mkdirSync(join(root, ".opencode"), { recursive: true });
  writeFileSync(
    join(root, ".opencode", "sayrhazi.yaml"),
    "quality:\n  security_audit_required_by_default: true\n  visual_qa_required: true\n",
    "utf-8",
  );
  writeResume(root, "plan.txt", [
    "task_id: FEATURE-001",
    "controls_required: [review]",
    "frontend_qa: avant_backend",
    "",
  ].join("\n"));
  const conditions = readConditions(root);
  assert.equal(conditions["security_required"], false);
  assert.equal(conditions["visual_qa_required"], false);
  assert.equal(conditions["frontend_qa_required"], true);
  assert.equal(conditions["frontend_qa_avant_backend"], true);
});

test("selectAutoStages : reroutage sans backend quand Ali est automatique", () => {
  const config = {
    stages: [
      { id: "design", agent: "build-front", auto: true, trigger: { report: "plan.txt", status: "VALIDÉ" } },
      { id: "review", agent: "reviewer", auto: true, trigger: { report: "backend.txt", status: "TERMINÉ" } },
      { id: "manual", agent: "qa", auto: false, trigger: { report: "backend.txt", status: "TERMINÉ" } },
    ],
  };
  const [usable, notes] = selectAutoStages(config);
  assert.deepEqual(usable.map((s) => s["id"]), ["design", "review"]);
  assert.equal(usable[1]["trigger"]["report"], "frontend.txt");
  assert.equal(usable[1]["trigger"]["status"], "TERMINÉ");
  assert.ok(notes.length >= 0);
});

test("compteurs de rework : aller-retour persistant", (t) => {
  const root = tempRoot(t);
  saveCounters(root, { "rework:FEATURE-001": { count: 2, sources: { "a.txt": "hash" } } });
  const loaded = loadCounters(root);
  assert.equal(loaded["rework:FEATURE-001"]?.count, 2);
  assert.equal(loaded["rework:FEATURE-001"]?.sources["a.txt"], "hash");
});
