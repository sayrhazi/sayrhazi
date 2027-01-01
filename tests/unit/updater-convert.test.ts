// Conversion permission v1 -> permissions natives dans l'updater (phase 6).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { migrateOpencodeJson } from "../../engine/install/updater.js";

const TEMPLATE = {
  mcp: {
    servers: {
      security: { type: "local", command: ["sayrhazi", "mcp", "security"] },
    },
  },
};

test("conversion v1 -> natif, défauts ajoutés, backup, idempotent", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sayrhazi-upd-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "opencode.json");
  writeFileSync(
    path,
    JSON.stringify({
      permission: {
        bash: { "git push *": "ask" },
        "playwright_*": "deny",
        custom: "allow",
      },
      mcp: { playwright: { type: "local", command: ["npx", "-y", "x"], enabled: true } },
    }),
    "utf-8",
  );

  const added = migrateOpencodeJson(path, dir, TEMPLATE);
  assert.ok(added.some((a) => a.includes("converties")), added.join(" | "));

  const out = JSON.parse(readFileSync(path, "utf-8"));
  assert.equal("permission" in out, false);
  assert.ok(Array.isArray(out.permissions));
  const byAction = (a: string) => out.permissions.filter((r: any) => r.action === a);
  assert.deepEqual(byAction("shell"), [
    { action: "shell", resource: "git push *", effect: "ask" },
  ]);
  assert.deepEqual(byAction("playwright_*"), [
    { action: "playwright_*", resource: "*", effect: "deny" },
  ]);
  assert.deepEqual(byAction("custom"), [
    { action: "custom", resource: "*", effect: "allow" },
  ]);
  assert.deepEqual(byAction("external_directory"), [
    { action: "external_directory", resource: "*", effect: "ask" },
  ]);
  assert.ok(byAction("security_*").some((r: any) => r.effect === "deny"));
  assert.equal(out.mcp.servers.security.command[0], "sayrhazi");
  assert.equal("enabled" in out.mcp.servers.playwright, false);

  const backups = readdirSync(dir).filter((f) => f.startsWith("opencode-json-backup-"));
  assert.equal(backups.length, 1);
  assert.ok(existsSync(join(dir, backups[0])));

 // Idempotent : une seconde passe ne change rien.
  assert.deepEqual(migrateOpencodeJson(path, dir, TEMPLATE), []);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith("opencode-json-backup-")).length, 1);
});
