// Port des cas TestPermissions ) + forme native v2 des fiches.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  agentPermissions,
  mcpServers,
  permissionPairs,
  validateMcpPermissions,
} from "../../engine/config/permissions.js";

function setup(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-perm-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agents = join(root, "agent");
  mkdirSync(agents, { recursive: true });
  writeFileSync(
    join(agents, "ali.md"),
    "---\ndescription: x\nmode: primary\npermission:\n  playwright_*: allow\n---\n",
    "utf-8",
  );
  writeFileSync(
    join(agents, "hifadhui.md"),
    "---\ndescription: z\npermission:\n  security_*: allow\n---\n",
    "utf-8",
  );
  writeFileSync(
    join(agents, "bamse.md"),
    "---\ndescription: y\npermission:\n  playwright_*: allow\n---\n",
    "utf-8",
  );
  return root;
}

test("permissions agents (format v1) et validation", (t) => {
  const opencode = setup(t);
  writeFileSync(
    join(opencode, "opencode.json"),
    JSON.stringify({ permission: { "playwright_*": "deny", "security_*": "deny" } }),
    "utf-8",
  );
  assert.deepEqual(agentPermissions(join(opencode, "agent", "ali.md")), {
    "playwright_*": "allow",
  });
  const notes = validateMcpPermissions(opencode);
  assert.equal(notes.length, 1, notes.join(" | "));
  assert.match(notes[0], /bamse\.md/);
});

test("permissions agents (format v2 ordonné)", (t) => {
  const opencode = setup(t);
  writeFileSync(
    join(opencode, "opencode.json"),
    JSON.stringify({
      mcp: { servers: { security: {} } },
      permissions: [
        { action: "playwright_*", resource: "*", effect: "deny" },
        { action: "security_*", resource: "*", effect: "deny" },
      ],
    }),
    "utf-8",
  );
  const notes = validateMcpPermissions(opencode);
  assert.equal(notes.length, 1, notes.join(" | "));
  assert.match(notes[0], /bamse\.md/);
});

test("serveur MCP déclaré sans refus global", (t) => {
  const opencode = setup(t);
  writeFileSync(
    join(opencode, "opencode.json"),
    JSON.stringify({
      mcp: { security: {} },
      permission: { "playwright_*": "deny" },
    }),
    "utf-8",
  );
  const notes = validateMcpPermissions(opencode);
  assert.ok(notes.some((n) => n.includes("security_") && n.includes("refus global")), notes.join(" | "));

  writeFileSync(
    join(opencode, "opencode.json"),
    JSON.stringify({ permission: { "playwright_*": "allow" } }),
    "utf-8",
  );
  assert.ok(
    validateMcpPermissions(opencode).some((n) => n.includes("refus global")),
    "le refus global absent doit être signalé",
  );
});

test("fiche agent au format natif v2", (t) => {
  const opencode = setup(t);
  const aliV2 = join(opencode, "agent", "ali.md");
  writeFileSync(
    aliV2,
    [
      "---",
      "description: x",
      "mode: primary",
      "permissions:",
      "  - action: playwright_*",
      '    resource: "*"',
      "    effect: allow",
      "  - action: subagent",
      '    resource: "*"',
      "    effect: deny",
      "---",
      "",
    ].join("\n"),
    "utf-8",
  );
  assert.deepEqual(agentPermissions(aliV2), {
    "playwright_*": "allow",
    subagent: "deny",
  });
});

test("permissionPairs et mcpServers lisent les deux formats", () => {
  assert.deepEqual(
    permissionPairs({ permission: { "playwright_*": "deny" } }),
    [{ action: "playwright_*", effect: "deny" }],
  );
  assert.deepEqual(
    permissionPairs({
      permissions: [{ action: "security_*", resource: "*", effect: "deny" }],
    }),
    [{ action: "security_*", effect: "deny" }],
  );
  assert.deepEqual(mcpServers({ mcp: { servers: { security: {} } } }), ["security"]);
  assert.deepEqual(mcpServers({ mcp: { security: {} } }), ["security"]);
});
