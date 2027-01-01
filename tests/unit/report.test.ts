// Port des cas TestReport/TestScope ) sur le parseur TS.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkTransition,
  normalizeRole,
  parseReport,
  validateReport,
  validateTask,
} from "../../engine/reports/report.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const readCore = (rel: string) => readFileSync(join(root, "core", rel), "utf-8");

test("templates valides", () => {
  const task = parseReport(readCore(join("templates", "task.md")));
  assert.deepEqual(validateTask(task), [], JSON.stringify(validateTask(task)));
  const rep = parseReport(readCore(join("templates", "report.md")));
  assert.deepEqual(validateReport(rep), [], JSON.stringify(validateReport(rep)));
});

test("champs requis", () => {
  const rep = parseReport(
    'task_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\ncompleted_at: "2026-09-26T10:00:00+04:00"\n',
  );
  assert.ok(validateReport(rep).some((v) => v.includes("summary")));
});

test("statut par rôle", () => {
  const base = (agent: string, status: string) =>
    parseReport(
      `task_id: FEATURE-001\nagent: ${agent}\nstatus: ${status}\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n`,
    );
  assert.deepEqual(validateReport(base("reviewer", "VALIDÉ")), []);
  assert.ok(validateReport(base("build-back", "VALIDÉ")).some((v) => v.includes("status")));
  assert.ok(validateReport(base("build-back", "À COMPLÉTER")).some((v) => v.includes("status")));
  assert.deepEqual(validateReport(base("qa", "À COMPLÉTER")), []);
  assert.deepEqual(validateReport(base("reviewer", "VALIDÉ_AVEC_RÉSERVES")), []);
});

test("version horodatage refusée", () => {
  const rep = parseReport(
    'task_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\nversion: "2026-09-23T19:30:00+04:00"\nsummary: Fait.\n',
  );
  assert.ok(validateReport(rep).some((v) => v.includes("version")));
});

test("BOM ignoré", () => {
  const rep = parseReport(
    "\uFEFFtask_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\n" +
      'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n',
  );
  assert.equal(rep["task_id"], "FEATURE-001");
  assert.deepEqual(validateReport(rep), []);
});

test("controls en bloc flux et en chaîne sans trace", () => {
  const rep = parseReport(
    "task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\n" +
      "agents_required: [build-front, build-back]\n" +
      "controls_required: [review, integrated]\n" +
      "controls: {review: OK, integrated: OK}\n",
  );
  assert.deepEqual(rep["controls"], { review: "OK", integrated: "OK" });
  assert.deepEqual(validateTask(rep), []);

  const errors = validateTask({
    task_id: "F-1",
    title: "T",
    status: "À IMPLÉMENTER",
    controls_required: ["review"],
    controls: "review: OK",
  });
  assert.ok(errors.some((v) => v.includes("controls")), errors.join(" | "));
});

test("formats de task_id", () => {
  const mk = (tid: string) =>
    parseReport(
      `task_id: ${tid}\nagent: build-back\nstatus: TERMINÉ\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n`,
    );
  for (const tid of ["FEATURE-001", "MPANGO-2026-014"]) {
    assert.deepEqual(validateReport(mk(tid)), [], tid);
  }
  for (const tid of ["AB", "a b"]) {
    assert.ok(validateReport(mk(tid)).some((v) => v.includes("task_id")), tid);
  }
});

test("cohérence des indicateurs", () => {
  const incoherent = parseReport(
    "task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\nagents_required: [build-back, reviewer]\nsecurity_required: true\n",
  );
  assert.ok(validateTask(incoherent).some((v) => v.includes("security")));
  const coherent = parseReport(
    "task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\nagents_required: [build-back, reviewer, security]\nsecurity_required: true\n",
  );
  assert.deepEqual(validateTask(coherent), []);
});

test("transition points 3/4/5/7", () => {
  const rep = parseReport(
    'task_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n',
  );
  assert.deepEqual(
    checkTransition(rep, {
      expectedAgent: "build-back",
      expectedTaskId: "FEATURE-001",
      outputText: "review FEATURE-001 ok",
    }),
    [],
  );
  assert.ok(
    checkTransition(rep, { expectedAgent: "build-back", expectedTaskId: "FEATURE-002" }).length > 0,
  );
  assert.ok(
    checkTransition(rep, { expectedAgent: "reviewer", expectedTaskId: "FEATURE-001" }).length > 0,
  );
  const stale = parseReport(
    'task_id: FEATURE-001\nagent: build-back\nstatus: EN COURS\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: WIP.\n',
  );
  assert.ok(
    checkTransition(stale, {
      expectedAgent: "build-back",
      expectedTaskId: "FEATURE-001",
      allowedStatuses: ["TERMINÉ"],
    }).length > 0,
  );
  assert.ok(
    checkTransition(rep, {
      expectedAgent: "build-back",
      expectedTaskId: "FEATURE-001",
      outputText: "review sans identifiant",
    }).length > 0,
  );
});

test("identité canonique et alias", () => {
  assert.equal(normalizeRole("frontend"), "build-front");
  assert.equal(normalizeRole("backend"), "build-back");
  assert.equal(normalizeRole("designer"), "build-front");
  const bodies = [
    "agent: build-front\nstatus: TERMINÉ\nverdict: CONFORME\n",
    "agent: frontend\nstatus: TERMINÉ\n",
    "agent: backend\nstatus: TERMINÉ\n",
    "agent: build-front\nstatus: VALIDÉ\n",
  ];
  for (const body of bodies) {
    const rep = parseReport(
      "task_id: FEATURE-001\n" +
        body +
        'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n',
    );
    assert.deepEqual(validateReport(rep), [], body);
  }
});

test("verdict d'Ali borné", () => {
  const base =
    'task_id: FEATURE-001\nagent: build-front\nstatus: TERMINÉ\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n';
  assert.deepEqual(validateReport(parseReport(base + "verdict: PROPOSÉ\n")), []);
  assert.ok(
    validateReport(parseReport(base + "verdict: VALIDÉ\n")).some((v) => v.includes("verdict")),
  );
  const notAli = parseReport(
    base.replace("build-front", "build-back") + "verdict: CONFORME\n",
  );
  assert.ok(validateReport(notAli).some((v) => v.includes("verdict")));
});

test("scope : rôles exigés par portée", () => {
  const task = (extra: string) =>
    parseReport(
      'task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n' +
        extra,
    );
  assert.deepEqual(validateTask(task("scope: frontend\nagents_required: [build-front]\n")), []);
  assert.deepEqual(validateTask(task("scope: backend\nagents_required: [build-back]\n")), []);
  assert.deepEqual(
    validateTask(task("scope: fullstack\nagents_required: [build-front, build-back]\n")),
    [],
  );
  assert.ok(validateTask(task("scope: frontend\nagents_required: [build-back]\n")).length > 0);
  assert.ok(validateTask(task("scope: bidon\nagents_required: [build-back]\n")).length > 0);
 // Scope absent : pas d'erreur de portée.
  assert.deepEqual(validateTask(task("agents_required: [build-back]\n")), []);
});

test("contrôles requis : en attente et non requis refusés, OK accepté", () => {
  const mk = (controls: string) =>
    parseReport(
      "task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\n" +
        "agents_required: [build-back]\ncontrols_required: [review]\n" +
        `controls: {${controls}}\n`,
    );
  assert.ok(validateTask(mk("review: En attente")).some((v) => v.includes("review")));
  assert.ok(validateTask(mk("review: Non requis")).some((v) => v.includes("review")));
  assert.deepEqual(validateTask(mk("review: OK")), []);
 // Contrôle requis inconnu (miroir du cas `performance`).
  const inconnu = validateTask({
    task_id: "F-1",
    title: "T",
    status: "À IMPLÉMENTER",
    completed_at: "2026-09-26T10:00:00+04:00",
    summary: "Fait.",
    controls_required: ["performance"],
  });
  assert.ok(inconnu.some((v) => v.includes("inconnu")), inconnu.join(" | "));
});
