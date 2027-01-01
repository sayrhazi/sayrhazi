// Lanceur watcher : commande, modèles, timeouts, exécution réelle bornée.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  agentModel,
  buildCommand,
  buildRunId,
  callTimeout,
  formatDuration,
  runCommand,
  shortModel,
} from "../../runtimes/opencode/watcher/runner.js";

function tempRoot(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-runner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("buildCommand : titre sans session, session réutilisée sinon", () => {
  assert.deepEqual(buildCommand("ali", "PROMPT", "Titre", "opencode/big-pickle"), [
    "opencode", "run", "--agent", "ali", "--title", "Titre",
    "--model", "opencode/big-pickle", "PROMPT",
  ]);
  assert.deepEqual(buildCommand("ali", "PROMPT", "Titre", "", "ses_1"), [
    "opencode", "run", "--agent", "ali", "--session", "ses_1", "PROMPT",
  ]);
});

test("buildRunId : format horodaté et unicité", () => {
  const a = buildRunId(1798530187000);
  const b = buildRunId(1798530187000);
  assert.match(a, /^\d{8}-\d{6}-[0-9a-f]{4}$/);
  assert.notEqual(a, b);
});

test("agentModel et shortModel", (t) => {
  const root = tempRoot(t);
  mkdirSync(join(root, ".opencode", "agent"), { recursive: true });
  writeFileSync(
    join(root, ".opencode", "agent", "ali.md"),
    "---\nmodel: opencode/big-pickle-free\n---\n",
    "utf-8",
  );
  const [full, short] = agentModel(root, "ali");
  assert.equal(full, "opencode/big-pickle-free");
  assert.equal(short, "big-pickle");
  assert.equal(shortModel("opencode/x-free"), "x");
  assert.deepEqual(agentModel(root, "inconnu"), ["", ""]);
});

test("callTimeout : bloc session relu, défaut 7200", (t) => {
  const root = tempRoot(t);
  mkdirSync(join(root, ".opencode"), { recursive: true });
  assert.equal(callTimeout(root), 7200);
  writeFileSync(
    join(root, ".opencode", "sayrhazi.yaml"),
    "session:\n  call_timeout: 600\n  max_usage: 85\n",
    "utf-8",
  );
  assert.equal(callTimeout(root), 600);
});

test("formatDuration", () => {
  assert.equal(formatDuration(5), "5s");
  assert.equal(formatDuration(120), "2m");
  assert.equal(formatDuration(134), "2m14s");
  assert.equal(formatDuration(3723), "1h02m03s");
});

test("runCommand : sortie capturée, code propagé", async (t) => {
  const root = tempRoot(t);
  const script = join(root, "hello.mjs");
  writeFileSync(script, "process.stdout.write('bonjour'); process.exit(3);\n", "utf-8");
  const result = await runCommand([process.execPath, script], root, { timeoutSec: 10 });
  assert.equal(result.stdout, "bonjour");
  assert.equal(result.code, 3);
  assert.equal(result.timedOut, false);
});

test("runCommand : timeout tue le processus", async (t) => {
  const root = tempRoot(t);
  const script = join(root, "sleep.mjs");
  writeFileSync(script, "setTimeout(() => {}, 30000);\n", "utf-8");
  const started = Date.now();
  const result = await runCommand([process.execPath, script], root, { timeoutSec: 1 });
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 8000, `écoulé=${Date.now() - started}ms`);
});
