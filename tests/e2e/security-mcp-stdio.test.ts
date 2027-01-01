// Noir-boîte stdio : le serveur MCP TS répond à initialize /
// tools/list / ping selon le protocole MCP sur stdio.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function findRoot(start: string): string {
  let dir = resolve(start);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "core", "agents"))) return dir;
    dir = dirname(dir);
  }
  return resolve(start);
}

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));

function runServer(
  command: string,
  args: string[],
  root: string,
): Promise<any[]> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child: ChildProcess = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const responses: any[] = [];
    let buffer = "";
    const timer = setTimeout(() => {
      child.kill();
      rejectPromise(new Error(`délai dépassé, réponses: ${responses.length}`));
    }, 20_000);
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf-8");
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          responses.push(JSON.parse(line));
        } catch {
 /* ligne non JSON ignorée */
        }
        if (responses.length >= 3) {
          clearTimeout(timer);
          child.kill();
          resolvePromise(responses);
        }
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    const lines = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "ping" },
    ];
    for (const m of lines) child.stdin!.write(JSON.stringify(m) + "\n");
    void root;
  });
}

test("stdio TS (initialize, tools/list, ping)", async (t) => {
  const project = mkdtempSync(join(tmpdir(), "sayrhazi-mcp-stdio-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));

  const tsResponses = await runServer(
    process.execPath,
    [join(ROOT, "dist", "runtimes", "opencode", "mcp", "security.js"), "--root", project],
    project,
  );

  const summarise = (rs: any[]) => ({
    serverInfo: rs[0].result.serverInfo,
    capabilities: rs[0].result.capabilities,
    protocolVersion: rs[0].result.protocolVersion,
    tools: rs[1].result.tools.map((tool: any) => tool.name),
    ping: rs[2].result,
  });

  const summary = summarise(tsResponses);
  assert.ok(summary.serverInfo?.name, "serverInfo.nom présent");
  assert.deepEqual(summary.tools, ["versions", "semgrep", "trivy", "gitleaks"]);
});
