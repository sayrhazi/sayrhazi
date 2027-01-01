// Port des cas TestSecurityMcp ) sur l'implementation TS,
// avec runner injectable pour les outils externes.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ToolError,
  handleRequest,
  pickDistro,
  redactGitleaks,
  redactTrivy,
  runCommand,
  semgrepConfig,
  toWslPath,
  toolGitleaks,
  toolSemgrep,
  type Runner,
  type SecurityDeps,
} from "../../runtimes/opencode/mcp/security.js";

function tempRoot(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-secmcp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function call(root: string, name: string, args: unknown, deps: SecurityDeps = {}) {
  const r = handleRequest(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    root,
    deps,
  );
  return r as { result: { isError: boolean; content: Array<{ text: string }> } };
}

test("initialize et tools/list", (t) => {
  const root = tempRoot(t);
  const init = handleRequest(
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
    root,
  ) as any;
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal(init.result.serverInfo.name, "sayrhazi-security");

  const list = handleRequest(
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    root,
  ) as any;
  assert.deepEqual(
    list.result.tools.map((tool: any) => tool.name),
    ["versions", "semgrep", "trivy", "gitleaks"],
  );
});

test("versions : outils absents déclarés sans erreur bloquante", (t) => {
  const root = tempRoot(t);
  const deps: SecurityDeps = {
    run: (_cmd) => {
      throw new ToolError("outil absent : x introuvable dans PATH");
    },
    present: () => false,
  };
  const r = call(root, "versions", {}, deps);
  assert.equal(r.result.isError, false);
  const payload = JSON.parse(r.result.content[0].text);
  for (const name of ["semgrep", "trivy", "gitleaks"]) {
    assert.equal(payload[name].present, false, name);
    assert.equal(payload[name].version, "n/d", name);
  }
});

test("repli WSL : chemins et choix de distribution", () => {
  assert.equal(toWslPath("C:\\Users\\X\\p\\app.ts"), "/mnt/c/Users/X/p/app.ts");
  assert.equal(pickDistro("docker-desktop\nUbuntu-24.04\n"), "Ubuntu-24.04");
  assert.equal(pickDistro("docker-desktop\n"), null);
});

test("notification sans réponse et erreurs de protocole", (t) => {
  const root = tempRoot(t);
  assert.equal(
    handleRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, root),
    null,
  );
  const invalid = handleRequest("pas un objet", root) as any;
  assert.equal(invalid.error.code, -32600);
  const unknownTool = handleRequest(
    { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "inconnu", arguments: {} } },
    root,
  ) as any;
  assert.equal(unknownTool.error.code, -32602);
  const unknownMethod = handleRequest(
    { jsonrpc: "2.0", id: 9, method: "resources/list" },
    root,
  ) as any;
  assert.equal(unknownMethod.error.code, -32601);
});

test("chemin hors projet refusé", (t) => {
  const root = tempRoot(t);
  const r = call(root, "trivy", { path: ".." });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /hors projet/);
});

test("configuration Semgrep distante refusée", (t) => {
  const root = tempRoot(t);
  const r = call(root, "semgrep", { config: "p/default" });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /distante/);
});

test("configuration Semgrep par défaut trouvée, racine prioritaire", (t) => {
  const root = tempRoot(t);
  const dest = join(root, ".opencode", "security", "semgrep.yml");
  mkdirSync(join(root, ".opencode", "security"), { recursive: true });
  writeFileSync(dest, "rules: []\n", "utf-8");
  assert.equal(semgrepConfig(root, null), dest);
  const local = join(root, ".semgrep.yml");
  writeFileSync(local, "rules: []\n", "utf-8");
  assert.equal(semgrepConfig(root, null), local);
});

test("outil absent signalé", (t) => {
  const root = tempRoot(t);
  const deps: SecurityDeps = {
    run: () => {
      throw new ToolError("outil absent : trivy introuvable dans PATH");
    },
  };
  const r = call(root, "trivy", { path: "." }, deps);
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /absent/);
});

test("runner réel : binaire inexistant signalé absent", (t) => {
  const root = tempRoot(t);
  assert.throws(
    () => runCommand(["sayrhazi-bin-inexistant-xyz123"], root),
    /absent|introuvable/,
  );
});

test("secrets masqués (gitleaks et trivy)", () => {
  const findings = [
    {
      RuleID: "aws-key",
      Secret: "AKIA-SECRET",
      Match: "AKIA-SECRET",
      File: "a.ts",
      StartLine: 3,
      Entropy: 4.2,
    },
  ];
  const got = redactGitleaks(findings);
  assert.deepEqual(got, [{ RuleID: "aws-key", File: "a.ts", StartLine: 3, Entropy: 4.2 }]);
  assert.ok(!JSON.stringify(got).includes("AKIA-SECRET"));

  const payload = {
    Results: [{ Secrets: [{ RuleID: "aws", Match: "AKIA-SECRET", Title: "AWS key" }] }],
  };
  const redacted = redactTrivy(payload);
  assert.ok(!JSON.stringify(redacted).includes("AKIA-SECRET"));
  const secrets = (redacted.Results as any[])[0].Secrets as any[];
  assert.equal(secrets[0].RuleID, "aws");
});

test("semgrep : commande confinée, config locale imposée", (t) => {
  const root = tempRoot(t);
  writeFileSync(join(root, ".semgrep.yml"), "rules: []\n", "utf-8");
  let seenCmd: string[] = [];
  const run: Runner = (cmd) => {
    seenCmd = cmd;
    return '{"results":[]}';
  };
  const result = toolSemgrep(root, { paths: ["."] }, { run }) as any;
  assert.deepEqual(result, { results: [] });
  assert.equal(seenCmd[0], "semgrep");
  assert.ok(seenCmd.includes(join(root, ".semgrep.yml")));
  assert.ok(seenCmd.includes(root));
});

test("gitleaks : rapport temporaire nettoyé, secret masqué", (t) => {
  const root = tempRoot(t);
  let reportPath = "";
  const run: Runner = (cmd) => {
    const idx = cmd.indexOf("--report-path");
    reportPath = cmd[idx + 1];
    writeFileSync(
      reportPath,
      JSON.stringify([
        { RuleID: "aws-key", Secret: "AKIA-SECRET", File: "a.ts", StartLine: 3 },
      ]),
      "utf-8",
    );
    return "";
  };
  const result = toolGitleaks(root, { path: "." }, { run }) as any;
  assert.deepEqual(result, [{ RuleID: "aws-key", File: "a.ts", StartLine: 3 }]);
  assert.ok(reportPath.length > 0);
  assert.equal(existsSync(reportPath), false);
});
