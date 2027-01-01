// Parité du parseur/validateur de workflow avec .
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  parseWorkflow,
  summarizeAgents,
  validateWorkflow,
} from "../../engine/workflow/workflow.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf-8");

test("gabarits valides (référence core et template projet)", () => {
  for (const rel of [
    join("core", "workflow", "workflow.yaml"),
    join("runtimes", "opencode", "templates", "workflow.yaml"),
  ]) {
    const [data, err] = parseWorkflow(read(rel));
    assert.equal(err, null, rel);
    assert.deepEqual(validateWorkflow(data), [], rel);
  }
});

test("erreurs de structure rapportées avec le numéro de ligne", () => {
  assert.match(parseWorkflow("workflow:\n\tmode: supervised\n")[1] ?? "", /tabulations/);
  assert.match(parseWorkflow("workflow:\n   mode: supervised\n")[1] ?? "", /impaire/);
  assert.match(parseWorkflow("workflow:\n  mode: a\n  mode: b\n")[1] ?? "", /dupliquee/);
});

test("validations : en-tête et étapes", () => {
  const [data] = parseWorkflow(
    [
      "workflow:",
      "  mode: libre",
      "  auto_start: true",
      "  max_parallel_agents: 0",
      "stages:",
      "  - id: review",
      "    agent: inconnu",
      "    trigger:",
      "      report: backend.txt",
      "      status: VALIDÉ",
      "    auto: oui",
      "",
    ].join("\n"),
  );
  const errors = validateWorkflow(data);
  assert.ok(errors.some((e) => e.includes("mode doit valoir")), errors.join(" | "));
  assert.ok(errors.some((e) => e.includes("auto_start")), errors.join(" | "));
  assert.ok(errors.some((e) => e.includes("max_parallel_agents")), errors.join(" | "));
  assert.ok(errors.some((e) => e.includes("agent `inconnu`")), errors.join(" | "));
 // backend.txt + VALIDÉ : statut non autorisé pour build-back.
  assert.ok(errors.some((e) => e.includes("non autorisé pour backend.txt")), errors.join(" | "));
});

test("summarizeAgents selon auto et conditions", () => {
  const data = {
    stages: [
      { id: "a", agent: "qa", auto: false },
      { id: "b", agent: "reviewer", auto: true },
      { id: "c", agent: "security", auto: true, condition: "security_required" },
      { id: "d", agent: "qa", auto: true, condition: "visual_qa_required" },
    ],
  };
  assert.deepEqual(summarizeAgents(data, { security_required: true, visual_qa_required: false }), [
    ["a", "qa", "manuel"],
    ["b", "reviewer", "requis"],
    ["c", "security", "requis"],
    ["d", "qa", "inactif (visual_qa_required à false)"],
  ]);
});
