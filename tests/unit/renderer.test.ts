// Parité octet par octet avec le renderer (format v1 par défaut)
// et forme native v2 du renderer TS.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  findRoot,
  renderAgent,
  trioDirs,
} from "../../engine/agents/renderer.js";

const root = findRoot(dirname(fileURLToPath(import.meta.url)));

test("parité v2 : les six fiches générées sont inchangées", () => {
  const trios = trioDirs(join(root, "core", "agents"));
  assert.equal(trios.length, 6);
  for (const trio of trios) {
    const name = trio.split(/[\\/]/).filter(Boolean).pop() as string;
    const expected = readFileSync(
      join(root, "runtimes", "opencode", "agents", `${name}.md`),
      "utf-8",
    ).replace(/\r\n/g, "\n");
    assert.equal(renderAgent(trio).replace(/\r\n/g, "\n"), expected, name);
  }
});

test("format v2 : permissions natives et actions renommées", () => {
  const ali = renderAgent(join(root, "core", "agents", "ali"), "v2");
  assert.match(ali, /^permissions:$/m);
  assert.match(ali, /- action: playwright_\*/);
  assert.match(ali, /- action: subagent/);
  assert.match(ali, /effect: deny/);
  assert.doesNotMatch(ali, /^permission:$/m);
  assert.doesNotMatch(ali, /task: deny/);

 // Le format v1 reste disponible pour la parité historique.
  const aliV1 = renderAgent(join(root, "core", "agents", "ali"), "v1");
  assert.match(aliV1, /^permission:$/m);
  assert.match(aliV1, /^\s{2}task: deny$/m);
});
