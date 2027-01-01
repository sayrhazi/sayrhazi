// Serveur Sayrhazi TS contre faux OpenCode v2 + base v2 synthétique.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createOpenCodeClient } from "../../runtimes/opencode/server/opencode-client.js";
import { createSayrhaziServer, type OpenCodeServerHandle } from "../../runtimes/opencode/server/http.js";
import { createFakeOpencodeV2 } from "./fake-opencode-v2.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function fixtureCreates(): string[] {
  const sql = readFileSync(join(REPO, "tests", "fixtures", "opencode-db-schema-v2.sql"), "utf-8")
    .replace(/\r\n/g, "\n");
  const wanted = ["project", "session_v2", "session_message", "session_part"];
  return sql
    .split(";\n")
    .map((c) => c.trim())
    .filter((c) => wanted.some((t) => c.startsWith(`CREATE TABLE \`${t}\``)))
    .map((c) => c + ";");
}

interface Bench {
  root: string;
  dbPath: string;
  base: string;
  server: OpenCodeServerHandle;
  fake: Awaited<ReturnType<typeof createFakeOpencodeV2>>;
}

async function setup(t: { after(fn: () => void): void }): Promise<Bench> {
  const root = mkdtempSync(join(tmpdir(), "sayrhazi-server-"));
  const fake = await createFakeOpencodeV2({ password: "test-secret" });
  const dbPath = await (async () => {
    const db = new DatabaseSync(join(root, "opencode.db"));
    for (const stmt of fixtureCreates()) db.exec(stmt);
    db.prepare(
      "INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('p1', ?, 0, 0, '[]')",
    ).run(root.replace(/\\/g, "/"));
    const dirSlash = root.replace(/\\/g, "/");
    db.prepare(
      "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, cost," +
        " tokens_input, tokens_output, agent, time_created, time_updated)" +
        " VALUES ('ses_test0000001', 'p1', 'slug1', ?, 'Sayrhazi FEATURE-001 ali run1', '2.7.0', 0.5, 100, 20, 'ali', 1000, 2000)",
    ).run(dirSlash);
    const insMsg = db.prepare(
      "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)" +
        " VALUES (?, 'ses_test0000001', ?, ?, ?, ?, ?)",
    );
    insMsg.run("m1", "user", 1, 1000, 1000, JSON.stringify({ id: "m1", type: "user", text: "Question seedee", time: { created: 1000 } }));
    insMsg.run(
      "m2", "assistant", 2, 1500, 1600,
      JSON.stringify({
        id: "m2", type: "assistant", agent: "ali",
        model: { id: "big-pickle", providerID: "opencode" },
        content: [],
        tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 7, write: 3 } },
        time: { created: 1500, completed: 1600 },
      }),
    );
    const insPart = db.prepare(
      "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data)" +
        " VALUES ('m2', 'ses_test0000001', ?, ?, NULL, ?, ?, ?)",
    );
    insPart.run(0, "text", 1500, 1600, JSON.stringify({ type: "text", text: "Réponse seedée" }));
    db.close();
    return join(root, "opencode.db");
  })();

  const oc = join(root, ".opencode");
  for (const d of ["agent", "resume", "history", "state", "features", "backup", "skills"]) {
    mkdirSync(join(oc, d), { recursive: true });
  }
  for (const name of ["ali", "bamse", "hadji", "hifadhui", "nasuya", "zawadi"]) {
    copyFileSync(
      join(REPO, "runtimes", "opencode", "agents", `${name}.md`),
      join(oc, "agent", `${name}.md`),
    );
  }
  writeFileSync(
    join(oc, "sayrhazi.yaml"),
    "project:\n  name: TestProj\n  type: application\n",
    "utf-8",
  );
  writeFileSync(
    join(oc, "state", "workflow-state.yaml"),
    "workflow:\n  task_id: FEATURE-001\n  status: EN COURS\n",
    "utf-8",
  );
 // Étape conditionnée à faux : le tick du moteur ne lance rien en test.
  writeFileSync(
    join(oc, "workflow.yaml"),
    [
      "workflow:",
      "  mode: supervised",
      "  auto_start: false",
      "  max_parallel_agents: 3",
      "stages:",
      "  - id: review",
      "    agent: reviewer",
      "    condition: security_required",
      "    trigger:",
      "      report: backend.txt",
      "      status: TERMINÉ",
      "    auto: true",
      "",
    ].join("\n"),
    "utf-8",
  );
  writeFileSync(
    join(oc, "resume", "plan.txt"),
    'task_id: FEATURE-001\nagent: architect\nstatus: VALIDÉ\nscope: fullstack\ncontrols: {review: OK, security: Non requis}\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: Plan.\n',
    "utf-8",
  );
  for (const [file, agent] of [["frontend.txt", "build-front"], ["backend.txt", "build-back"]] as const) {
    writeFileSync(
      join(oc, "resume", file),
      `task_id: FEATURE-001\nagent: ${agent}\nstatus: TERMINÉ\ncompleted_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n`,
      "utf-8",
    );
  }

  const client = createOpenCodeClient({ baseUrl: fake.url, password: "test-secret" });
  const server = createSayrhaziServer({
    root,
    client,
    dbPath,
    staticDir: join(REPO, "runtimes", "opencode", "scripts", "static"),
    kernelRootDir: REPO,
  });
  await new Promise<void>((r) => server.server.listen(0, "127.0.0.1", r));
  const port = (server.server.address() as any).port as number;

  t.after(async () => {
    server.server.close();
    await fake.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, dbPath, base: `http://127.0.0.1:${port}`, server, fake };
}

async function jget(base: string, path: string): Promise<any> {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json().catch(() => null) };
}

test("GET /api/data : rapports + base v2", async (t) => {
  const bench = await setup(t);
  const { status, body } = await jget(bench.base, "/api/data");
  assert.equal(status, 200);
  assert.equal(body.task_id, "FEATURE-001");
  assert.equal(body.scope, "fullstack");
  const ali = body.agents.find((a: any) => a.agent_file === "ali");
  assert.equal(ali.etat, "TERMINÉ");
  assert.equal(ali.color, "#3B82F6");
  assert.equal(ali.sid, "est0000001");
  assert.equal(ali.tokens, "135");
});

test("agents, historique, rapport, statique", async (t) => {
  const bench = await setup(t);
  const agents = await jget(bench.base, "/api/chat/agents");
  assert.equal(agents.body.agents[1].display_name, "Ali");
  assert.equal(agents.body.agents[1].report, "frontend.txt");

  const history = await jget(bench.base, "/api/chat/history/ali");
  assert.equal(history.body.messages.length, 1);
  assert.equal(history.body.messages[0].session, "ses_test0000001");
  assert.equal(history.body.messages[0].tokens, 135);

  const report = await fetch(bench.base + "/report/backend.txt");
  assert.equal(report.status, 200);
  assert.match(await report.text(), /FEATURE-001/);

  const index = await fetch(bench.base + "/");
  assert.equal(index.status, 200);
  assert.match(await index.text(), /<html/i);
});

test("cycle chat complet via le serveur (session, prompt, stream, abort, revert)", async (t) => {
  const bench = await setup(t);

  const createdRes = await fetch(bench.base + "/api/chat/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "ali" }),
  });
  const created: any = await createdRes.json();
  assert.equal(created.ok, true);
  const sessionID = created.session_id as string;
  assert.ok(sessionID.startsWith("ses_"));

 // Flux SSE ouvert avant le prompt.
  const abort = new AbortController();
  t.after(() => abort.abort());
  const streamRes = await fetch(
    `${bench.base}/api/chat/stream?session_id=${encodeURIComponent(sessionID)}`,
    { signal: abort.signal },
  );
  assert.equal(streamRes.status, 200);
  const reader = streamRes.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const adapted: any[] = [];
  const consume = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          for (const line of block.split("\n")) {
            if (line.startsWith("data:")) adapted.push(JSON.parse(line.slice(5).trim()));
          }
        }
        if (adapted.some((e) => e.kind === "idle")) break;
      }
    } catch {
 /* abort */
    }
  })();

  await new Promise((r) => setTimeout(r, 150));
  const prompted = await fetch(bench.base + `/api/chat/session/${sessionID}/prompt_async`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "ali", message: "streamtest" }),
  });
  assert.equal(((await prompted.json()) as any).ok, true);
  await Promise.race([
    consume,
    new Promise((_r, rej) => setTimeout(() => rej(new Error("timeout stream Sayrhazi")), 10_000)),
  ]);
  abort.abort();

  const kinds = adapted.map((e) => e.kind);
  assert.ok(kinds.includes("busy"), kinds.join(","));
  assert.equal(kinds[kinds.length - 1], "idle");
  const deltas = adapted.filter((e) => e.kind === "text_delta" && e.field === "text");
  assert.equal(deltas.map((d) => d.delta).join(""), "fake reply: streamtest");

 // Messages relus (repli API du faux serveur pour cette session).
  const messages = await jget(bench.base, `/api/chat/session/${sessionID}/messages`);
  assert.equal(messages.body.ok, true);
  assert.ok(
    messages.body.messages.some((m: any) => m.text.includes("fake reply: streamtest")),
    JSON.stringify(messages.body.messages).slice(0, 400),
  );

  const aborted = await fetch(bench.base + `/api/chat/session/${sessionID}/abort`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(((await aborted.json()) as any).ok, true);

 // Revert : aperçu (stage+clear) puis stage+commit.
  const preview = await fetch(bench.base + `/api/chat/session/${sessionID}/revert/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messageID: "msg_1" }),
  });
  assert.equal(((await preview.json()) as any).ok, true);
  assert.equal(bench.fake.state.sessions.get(sessionID)?.stagedRevert, undefined);
  const reverted = await fetch(bench.base + `/api/chat/session/${sessionID}/revert`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messageID: "msg_1" }),
  });
  assert.equal(((await reverted.json()) as any).ok, true);

 // Fournisseurs et modèle courant (fiche).
  const providers = await jget(bench.base, "/api/chat/providers");
  assert.equal(providers.body.ok, true);
  assert.ok(JSON.stringify(providers.body).includes("big-pickle"));
  const current = await jget(bench.base, "/api/chat/current-model?agent=ali");
  assert.equal(current.body.ok, true);
  assert.equal(current.body.model.providerID, "opencode");
  assert.equal(current.body.model.modelID, "big-pickle");

  const mini = (providers.body.providers as any[])
    .flatMap((p: any) => p.models)
    .find((m: any) => m.id === "minimax-m2");
  assert.ok(mini, JSON.stringify(providers.body).slice(0, 400));
  assert.deepEqual(mini.variants, ["low"]);
  assert.equal(mini.capabilities.reasoning, true);
  assert.equal(mini.capabilities.input.image, true);
  assert.deepEqual(mini.modalities.input, ["text", "image"]);

  // Modèle persisté de la session prioritaire sur la fiche.
  const dbw = new DatabaseSync(bench.dbPath);
  dbw.prepare("UPDATE session_v2 SET model = ? WHERE id = 'ses_test0000001'")
    .run(JSON.stringify({ id: "muse-ember-1.1-free", providerID: "opencode", variant: "high" }));
  dbw.close();
  const currentSession = await jget(
    bench.base,
    "/api/chat/current-model?agent=ali&session=ses_test0000001",
  );
  assert.equal(currentSession.body.ok, true, JSON.stringify(currentSession.body));
  assert.equal(currentSession.body.source, "session");
  assert.equal(currentSession.body.model.modelID, "muse-ember-1.1-free");
  assert.equal(currentSession.body.model.variant, "high");

  const removed = await fetch(bench.base + `/api/chat/session/${sessionID}`, { method: "DELETE" });
  assert.equal(((await removed.json()) as any).ok, true);
});

test("worker : start, status, stop", async (t) => {
  const bench = await setup(t);
  const started = await fetch(bench.base + "/api/worker/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const startedBody: any = await started.json();
  assert.equal(startedBody.ok, true);
  assert.equal(startedBody.started, true);

  const status = await jget(bench.base, "/api/worker/status");
  assert.equal(status.body.running, true);

  const logs = await jget(bench.base, "/api/watcher-logs");
  assert.equal(logs.status, 200);
  assert.ok(Array.isArray(logs.body.logs), JSON.stringify(logs.body).slice(0, 200));

  const now = Date.now();
  const entry = (id: string, pid: number, started_at: number) => ({
    id, run_id: id, task_id: "FEATURE-001", agent: "ali", title: "t", pid,
    started_at, heartbeat_at: started_at, session_id: "", stage: "review",
    report: "review.txt", model: "opencode/big-pickle",
  });
  writeFileSync(
    join(bench.root, ".opencode", "state", "running-calls.json"),
    JSON.stringify({
      calls: [
        entry("vivant", process.pid, now),
        entry("mort", 999999, now),
        entry("ancien", process.pid, now - 8 * 3600 * 1000),
      ],
    }),
    "utf-8",
  );
  const callsResp = await jget(bench.base, "/api/chat/watcher-calls");
  assert.equal(callsResp.status, 200);
  assert.ok(Array.isArray(callsResp.body.calls), JSON.stringify(callsResp.body).slice(0, 200));
  assert.deepEqual(callsResp.body.calls.map((c: any) => c.id), ["vivant"]);

  const stopped = await fetch(bench.base + "/api/worker/stop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(((await stopped.json()) as any).ok, true);

  const after = await jget(bench.base, "/api/worker/status");
  assert.equal(after.body.running, false);
});

test("activité : stats quotidiennes, hourly, totaux de tokens", async (t) => {
  const bench = await setup(t);

  const stats = await jget(bench.base, "/api/chat/activity-stats");
  assert.equal(stats.status, 200);
  assert.equal(stats.body.ok, true);
  assert.equal(stats.body.sessions, 1);
  assert.equal(stats.body.messages, 1);
  assert.equal(stats.body.daily.length, 1);
  assert.equal(stats.body.daily[0].agent, "ali");
  assert.equal(stats.body.daily[0].count, 1);
  assert.match(stats.body.daily[0].day, /^\d{4}-\d{2}-\d{2}$/);

  const hourly = await jget(bench.base, "/api/chat/hourly?session=ses_test0000001");
  assert.equal(hourly.body.ok, true);
  assert.deepEqual(hourly.body.hourly, [{ hour: 0, count: 1 }]);

  const tokens = await jget(bench.base, "/api/chat/session-tokens?session=ses_test0000001");
  assert.equal(tokens.body.ok, true);
  assert.deepEqual(tokens.body.tokens, {
    input: 100,
    output: 20,
    reasoning: 5,
    cache_read: 7,
    cache_write: 3,
  });
});
