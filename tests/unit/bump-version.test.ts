// Alignement des porteurs de version (miroir de , cible Yarn).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  applyVersion,
  checkAlignment,
  topVersion,
} from "../../engine/version/bump-version.js";

function setup(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-bump-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, "CHANGELOG.md"),
    "## Unreleased\n\n## 1.2.3 - 2026-01-01\n\n- Entrée.\n",
    "utf-8",
  );
  writeFileSync(join(root, "VERSION"), "0.0.1\n", "utf-8");
  writeFileSync(join(root, "package.json"), '{\n  "version": "0.0.1"\n}\n', "utf-8");
  writeFileSync(
    join(root, "yarn.lock"),
    'sayrhazi@0.0.1:\n  version "0.0.1"\n',
    "utf-8",
  );
  writeFileSync(join(root, "pyproject.toml"), '[project]\nversion = "0.0.1"\n', "utf-8");
  mkdirSync(join(root, "runtimes", "opencode", "templates"), { recursive: true });
  writeFileSync(
    join(root, "runtimes", "opencode", "templates", "sayrhazi.yaml"),
    'workflow:\n  version: "0.0.1"\n',
    "utf-8",
  );
  writeFileSync(join(root, "README.md"), "║ v0.0.1 - sayrhazi ║\n", "utf-8");
  return root;
}

test("topVersion ignore Unreleased et tolère le BOM", () => {
  assert.equal(topVersion("## Unreleased\n\n## 1.2.3 - 2026-01-01\n"), "1.2.3");
  assert.equal(topVersion("\uFEFF## 0.1.0\n"), "0.1.0");
});

test("checkAlignment signale les dérives puis applyVersion aligne", (t) => {
  const root = setup(t);
  const drifts = checkAlignment(root);
  assert.ok(drifts.length >= 4, drifts.join(" | "));
  assert.ok(drifts.every((d) => d.includes("au lieu de '1.2.3'")), drifts.join(" | "));

  const changed = applyVersion(root, "1.2.3");
  assert.ok(changed.includes("VERSION"));
  assert.ok(changed.includes("package.json"));
 // yarn.lock (v1) ne contient pas le paquet racine : jamais touché ni contrôlé.
  assert.ok(!changed.includes("yarn.lock"));
  assert.deepEqual(checkAlignment(root), []);
  assert.equal(readFileSync(join(root, "VERSION"), "utf-8"), "1.2.3\n");
  assert.match(readFileSync(join(root, "package.json"), "utf-8"), /"version": "1\.2\.3"/);
  assert.match(readFileSync(join(root, "yarn.lock"), "utf-8"), /version "0\.0\.1"/);
  assert.match(readFileSync(join(root, "README.md"), "utf-8"), /v1\.2\.3 - sayrhazi/);
});

test("applyVersion est idempotent", (t) => {
  const root = setup(t);
  applyVersion(root, "1.2.3");
  assert.deepEqual(applyVersion(root, "1.2.3"), []);
});
