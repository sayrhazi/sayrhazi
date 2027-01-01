// CLI compilée de bout en bout : install, tunda, update, info, skills, remove, mcp.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CLI = join(REPO, "dist", "cli", "main.js");

interface RunOut {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], home: string): RunOut {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf-8",
    timeout: 60_000,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function setupProject(t: { after(fn: () => void): void }) {
  const base = mkdtempSync(join(tmpdir(), "sayrhazi-cli-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "projet");
  const home = join(base, "home");
  mkdirSync(project, { recursive: true });
  mkdirSync(home, { recursive: true });
  return { base, project, home };
}

test("install complet, préservation du modèle custom, tunda, update", (t) => {
  const { project, home } = setupProject(t);

  const installed = runCli(["install", project], home);
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  assert.match(installed.stdout, /Sayrhazi installe dans/);
  for (const rel of [
    join(".opencode", "sayrhazi.yaml"),
    join(".opencode", "workflow.yaml"),
    join(".opencode", "opencode.json"),
    join(".opencode", "models.yaml"),
    join(".opencode", "agent", "ali.md"),
    "AGENTS.md",
    join(".opencode", "skills", "design", "dashboard-ui", "skill.yaml"),
  ]) {
    assert.ok(existsSync(join(project, rel)), rel);
  }
  assert.ok(existsSync(join(home, ".opencode", "agent", "ali.md")), "sync home");

 // Modèle personnalisé dans la fiche du projet : jamais écrasé.
  const aliPath = join(project, ".opencode", "agent", "ali.md");
  const aliText = readFileSync(aliPath, "utf-8").replace(
    /^model:.*$/m,
    "model: custom/model-x",
  );
  writeFileSync(aliPath, aliText, "utf-8");

  const tundaBad = runCli(["tunda", "--project", project], home);
  assert.equal(tundaBad.status, 1, tundaBad.stdout);
  assert.match(tundaBad.stdout, /A_COMPLETER/);

  for (const rel of [join(".opencode", "sayrhazi.yaml"), "AGENTS.md"]) {
    const p = join(project, rel);
    writeFileSync(p, readFileSync(p, "utf-8").replaceAll("A_COMPLETER", "X"), "utf-8");
  }
  const tundaOk = runCli(["tunda", "--project", project], home);
  assert.equal(tundaOk.status, 0, tundaOk.stdout);
  assert.match(tundaOk.stdout, /VALIDE/);

  const updated = runCli(["update", "--project", project], home);
  assert.equal(updated.status, 0, updated.stdout + updated.stderr);
  assert.match(updated.stdout, /Sayrhazi mis a jour/);
  assert.match(readFileSync(aliPath, "utf-8"), /^model: custom\/model-x$/m);
});

test("sans commande : installe puis contrôle", (t) => {
  const { project, home } = setupProject(t);
  const res = runCli([project], home);
 // Installation OK puis tunda échoue sur les A_COMPLETER du gabarit.
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stdout, /Sayrhazi installe dans/);
  assert.match(res.stdout, /Tunda sayrhazi/);
});

test("info, skills, remove (simulation puis réel)", (t) => {
  const { project, home } = setupProject(t);
  assert.equal(runCli(["install", project], home).status, 0);

  const info = runCli(["info", "--project", project], home);
  assert.equal(info.status, 0, info.stdout + info.stderr);
  assert.match(info.stdout, /noyau : 1\.0\.0/);

  const skills = runCli(["skills", "--project", project], home);
  assert.equal(skills.status, 0, skills.stdout + skills.stderr);
  assert.match(skills.stdout, /dashboard-ui/);

  const skillInfo = runCli(["skills", "--action", "info", "--id", "dashboard-ui", "--project", project], home);
  assert.equal(skillInfo.status, 0, skillInfo.stdout);
  assert.match(skillInfo.stdout, /id: dashboard-ui/);

  const skillUnknown = runCli(["skills", "--action", "info", "--id", "inconnu-xyz", "--project", project], home);
  assert.equal(skillUnknown.status, 1);

  // remove : simulation d'abord (rien n'est supprimé).
  const dummy = join(project, ".opencode", "static", "ancien.js");
  mkdirSync(join(project, ".opencode", "static"), { recursive: true });
  writeFileSync(dummy, "// ancien runtime\n", "utf-8");
  const sim = runCli(["remove", "--project", project], home);
  assert.equal(sim.status, 0, sim.stdout + sim.stderr);
  assert.ok(existsSync(dummy), "simulation : le fichier doit subsister");

  const done = runCli(["remove", "--project", project, "--yes"], home);
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(existsSync(dummy), false);
 // La configuration du projet n'est jamais touchée par remove.
  assert.ok(existsSync(join(project, ".opencode", "sayrhazi.yaml")));
});

test("mcp security via la CLI (stdio)", async (t) => {
  const { project, home } = setupProject(t);
  const responses: any[] = [];
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [CLI, "mcp", "security", "--root", project], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    let buffer = "";
    const timer = setTimeout(() => {
      child.kill();
      rejectPromise(new Error("délai dépassé (mcp cli)"));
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
 /* ignore */
        }
        if (responses.length >= 2) {
          clearTimeout(timer);
          child.kill();
          resolvePromise();
        }
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.stdin!.write(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n",
    );
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    void t;
  });
  assert.equal(responses[0].result.serverInfo.name, "sayrhazi-security");
  assert.deepEqual(
    responses[1].result.tools.map((tool: any) => tool.name),
    ["versions", "semgrep", "trivy", "gitleaks"],
  );
});
