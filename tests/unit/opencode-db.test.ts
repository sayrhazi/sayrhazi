// Lectures SQLite v2 sur une base synthétique construite depuis les
// CREATE TABLE réels capturés (tests/fixtures/opencode-db-schema-v2.sql).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { getChatHistory } from "../../runtimes/opencode/server/project-data.js";
import {
  findSessions,
  lastAssistantMessage,
  listSessionMessages,
  messageContextTokens,
  sessionHourlyActivity,
  messageModelKey,
  opencodeDbPath,
  sessionModel,
  sessionTimeCompacting,
} from "../../runtimes/opencode/shared/opencode-db.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function createStatements(): string[] {
  const sql = readFileSync(join(root, "tests", "fixtures", "opencode-db-schema-v2.sql"), "utf-8")
    .replace(/\r\n/g, "\n");
  const wanted = ["project", "session_v2", "session_message", "session_part"];
  return sql
    .split(";\n")
    .map((chunk) => chunk.trim())
    .filter((chunk) =>
      wanted.some((t) => chunk.startsWith(`CREATE TABLE \`${t}\``)),
    )
    .map((chunk) => chunk + ";");
}

function setupDb(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "sayrhazi-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "opencode.db");
  const db = new DatabaseSync(dbPath);
  for (const stmt of createStatements()) db.exec(stmt);
  db.prepare(
    "INSERT INTO project (id, worktree, time_created, time_updated, sandboxes)" +
      " VALUES ('proj1', 'C:/tmp/proj', 0, 0, '[]')",
  ).run();
  const insertSession = db.prepare(
    "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, cost," +
      " tokens_input, tokens_output, agent, time_created, time_updated, time_compacting)" +
      " VALUES (?, 'proj1', ?, ?, ?, '2.7.0', 0, 0, 0, ?, ?, ?, ?)",
  );
  const dirValue = "C:/tmp/proj";
  insertSession.run("ses_auto", "slug-auto", dirValue, "Sayrhazi T1 ali run1", "ali", 100, 300, null);
  insertSession.run("ses_manuel", "slug-man", dirValue, "Discussion manuelle", "ali", 50, 200, 4242);
  insertSession.run("ses_bamse", "slug-bam", dirValue, "Backend", "bamse", 10, 100, null);

  const insertMessage = db.prepare(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)" +
      " VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
 // Assistant sans jetons (seq 3, ignoré) puis assistant valide (seq 2),
 // plus ancien sans jetons (seq 1) : le dernier exploitable est seq 2.
  insertMessage.run(
    "msg_vieux", "ses_manuel", "assistant", 1, 10, 10,
    JSON.stringify({ id: "msg_vieux", type: "assistant", agent: "ali", model: { id: "m1", providerID: "p1" }, content: [], time: { created: 10 } }),
  );
  insertMessage.run(
    "msg_ok", "ses_manuel", "assistant", 2, 20, 20,
    JSON.stringify({
      id: "msg_ok",
      type: "assistant",
      agent: "ali",
      model: { id: "big-pickle", providerID: "opencode" },
      content: [],
      tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 7, write: 3 } },
      time: { created: 20, completed: 21 },
    }),
  );
  insertMessage.run(
    "msg_sans_tokens", "ses_manuel", "assistant", 3, 30, 30,
    JSON.stringify({ id: "msg_sans_tokens", type: "assistant", agent: "ali", model: { id: "m2", providerID: "p2" }, content: [], time: { created: 30 } }),
  );
  const insertPart = db.prepare(
    "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data)" +
      " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insertPart.run("msg_ok", "ses_manuel", 0, "reasoning", null, 20, 20, JSON.stringify({ type: "reasoning", text: "hmm" }));
  insertPart.run("msg_ok", "ses_manuel", 1, "text", null, 21, 21, JSON.stringify({ type: "text", text: "salut" }));
  db.close();
  return dbPath;
}

test("opencodeDbPath : présent seulement si le fichier existe", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sayrhazi-home-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(opencodeDbPath(dir), null);
});

test("findSessions : ordre, agent, drapeau auto, séparateurs Windows", (t) => {
  const dbPath = setupDb(t);
  const rows = findSessions(dbPath, "C:\\tmp\\proj", "ali", "Sayrhazi T1 ali");
  assert.deepEqual(rows.map((r) => r.id), ["ses_manuel", "ses_auto"]);
  assert.deepEqual(rows.map((r) => r.auto), [false, true]);
  assert.deepEqual(findSessions(dbPath, "C:/tmp/proj", "bamse").map((r) => r.id), ["ses_bamse"]);
  assert.deepEqual(findSessions(dbPath, "C:/ailleurs", "ali"), []);
  assert.deepEqual(findSessions(join(dirname(dbPath), "absent.db"), "C:/tmp/proj", "ali"), []);
});

test("findSessions : alias legacy lawibrahim rattaché à nasuya", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sayrhazi-db-alias-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "opencode.db");
  const db = new DatabaseSync(dbPath);
  for (const stmt of createStatements()) db.exec(stmt);
  db.prepare(
    "INSERT INTO project (id, worktree, time_created, time_updated, sandboxes)" +
      " VALUES ('proj1', 'C:/tmp/proj', 0, 0, '[]')",
  ).run();
  db.prepare(
    "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, cost," +
      " tokens_input, tokens_output, agent, time_created, time_updated)" +
      " VALUES ('ses_legacy', 'proj1', 'slug-leg', 'C:/tmp/proj', 'Sayrhazi T1 lawibrahim run0', '2.7.0', 0, 0, 0, 'lawibrahim', 100, 300)",
  ).run();
  db.close();

  const rows = findSessions(dbPath, "C:/tmp/proj", "nasuya", [
    "Sayrhazi T1 nasuya ",
    "Sayrhazi T1 lawibrahim ",
  ]);
  assert.deepEqual(rows.map((r) => r.id), ["ses_legacy"]);
  assert.deepEqual(rows.map((r) => r.auto), [true]);
  assert.deepEqual(findSessions(dbPath, "C:/tmp/proj", "lawibrahim").map((r) => r.id), ["ses_legacy"]);
});

test("listSessionMessages : repli sur l'ancienne table part (conversion v1)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sayrhazi-db-legacy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "opencode.db");
  const db = new DatabaseSync(dbPath);
  for (const stmt of createStatements()) db.exec(stmt);
  db.exec(
    "CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL," +
      " time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)",
  );
  db.prepare(
    "INSERT INTO project (id, worktree, time_created, time_updated, sandboxes)" +
      " VALUES ('proj1', 'C:/tmp/proj', 0, 0, '[]')",
  ).run();
  db.prepare(
    "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, cost," +
      " tokens_input, tokens_output, agent, time_created, time_updated)" +
      " VALUES ('ses_leg', 'proj1', 'slug-leg', 'C:/tmp/proj', 'Legacy', '2.7.0', 0, 0, 0, 'lawibrahim', 100, 300)",
  ).run();
  const insertMessage = db.prepare(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)" +
      " VALUES (?, 'ses_leg', ?, ?, ?, ?, ?)",
  );
  insertMessage.run("m_u", "user", 0, 10, 10, JSON.stringify({ text: "Question" }));
  insertMessage.run(
    "m_a1", "assistant", 1, 20, 20,
    JSON.stringify({ agent: "lawibrahim", content: [], time: { created: 20, completed: 30 }, tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } } }),
  );
  insertMessage.run(
    "m_a2", "assistant", 2, 40, 40,
    JSON.stringify({ agent: "nasuya", content: [], time: { created: 40, completed: 50 }, tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } } }),
  );
  const insertLegacy = db.prepare(
    "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)" +
      " VALUES (?, ?, 'ses_leg', ?, ?, ?)",
  );
  insertLegacy.run("prt_1", "m_a1", 20, 20, JSON.stringify({ type: "text", text: "Réponse agent" }));
  insertLegacy.run("prt_2", "m_a1", 21, 21, JSON.stringify({
    type: "tool", tool: "read", callID: "call_1",
    state: { status: "completed", input: { filePath: "a.md" }, output: "contenu" },
  }));
  insertLegacy.run("prt_3", "m_a2", 40, 40, JSON.stringify({ type: "text", text: "Legacy à ignorer" }));
  db.prepare(
    "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data)" +
      " VALUES ('m_a2', 'ses_leg', 0, 'text', NULL, 40, 40, ?)",
  ).run(JSON.stringify({ type: "text", text: "Natif" }));
  // Session purement legacy (répertoire = racine du test) dont le dernier
  // message converti est un artefact systeme sans métriques.
  const dirSlash = dir.replace(/\\/g, "/");
  db.prepare(
    "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, cost," +
      " tokens_input, tokens_output, agent, time_created, time_updated)" +
      " VALUES ('ses_leg2', 'proj1', 'slug-leg2', ?, 'Legacy 2', '2.7.0', 0, 0, 0, 'lawibrahim', 100, 300)",
  ).run(dirSlash);
  const insertMessage2 = db.prepare(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)" +
      " VALUES (?, 'ses_leg2', ?, ?, ?, ?, ?)",
  );
  insertMessage2.run(
    "m_b1", "assistant", 1, 20, 20,
    JSON.stringify({ agent: "lawibrahim", content: [], time: { created: 20, completed: 30 }, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 7, write: 3 } } }),
  );
  insertMessage2.run(
    "m_b2", "system", 2, 40, 40,
    JSON.stringify({ agent: "system", text: "artefact" }),
  );
  const insertLegacy2 = db.prepare(
    "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)" +
      " VALUES (?, ?, 'ses_leg2', ?, ?, ?)",
  );
  insertLegacy2.run("prt_b1", "m_b1", 20, 20, JSON.stringify({ type: "text", text: "Réponse legacy visible" }));
  insertLegacy2.run("prt_b2", "m_b1", 21, 21, JSON.stringify({
    type: "tool", tool: "read", callID: "call_b",
    state: { status: "completed", input: { filePath: "b.md" }, output: "contenu" },
  }));
  db.close();

  const page = listSessionMessages(dbPath, "ses_leg");
  const a1 = page.messages.find((m) => m.id === "m_a1");
  assert.ok(a1);
  assert.deepEqual(a1.parts.map((p) => p.type), ["text", "tool"]);
  assert.equal(a1.parts[0].data["text"], "Réponse agent");
  assert.equal(a1.parts[1].call_id, "call_1");
  const a2 = page.messages.find((m) => m.id === "m_a2");
  assert.ok(a2);
  assert.deepEqual(a2.parts.map((p) => p.data["text"]), ["Natif"]);

  const lastA = lastAssistantMessage(dbPath, "ses_leg2");
  assert.ok(lastA);
  assert.deepEqual((lastA.parts ?? []).map((p) => p["type"]), ["text", "tool"]);

  const hourly = sessionHourlyActivity(dbPath, "ses_leg2");
  assert.deepEqual(hourly, [{ hour: 0, count: 2 }]);

  const history = getChatHistory(dir, "nasuya", { dbPath });
  const entry = history.find((h) => h.session === "ses_leg2");
  assert.ok(entry, JSON.stringify(history));
  assert.equal(entry.tokens, 135);
  assert.equal(entry.role, "assistant");
  assert.match(entry.text, /Réponse legacy visible/);
});

test("sessionModel : modèle persisté de la session, variante comprise", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sayrhazi-db-model-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "opencode.db");
  const db = new DatabaseSync(dbPath);
  for (const stmt of createStatements()) db.exec(stmt);
  db.prepare(
    "INSERT INTO project (id, worktree, time_created, time_updated, sandboxes)" +
      " VALUES ('proj1', 'C:/tmp/proj', 0, 0, '[]')",
  ).run();
  const insert = db.prepare(
    "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, cost," +
      " tokens_input, tokens_output, agent, model, time_created, time_updated)" +
      " VALUES (?, 'proj1', ?, 'C:/tmp/proj', 'T', '2.7.0', 0, 0, 0, 'nasuya', ?, 100, 200)",
  );
  insert.run("ses_modele", "slug-m", JSON.stringify({ id: "muse-ember-1.1-free", providerID: "opencode", variant: "high" }));
  insert.run("ses_sans_modele", "slug-s", null);
  db.close();

  assert.deepEqual(sessionModel(dbPath, "ses_modele"), {
    providerID: "opencode",
    modelID: "muse-ember-1.1-free",
    variant: "high",
  });
  assert.equal(sessionModel(dbPath, "ses_sans_modele"), null);
  assert.equal(sessionModel(dbPath, "ses_absente"), null);
});

test("sessionTimeCompacting", (t) => {
  const dbPath = setupDb(t);
  assert.equal(sessionTimeCompacting(dbPath, "ses_manuel"), 4242);
  assert.equal(sessionTimeCompacting(dbPath, "ses_auto"), null);
  assert.equal(sessionTimeCompacting(dbPath, "ses_inconnue"), null);
});

test("lastAssistantMessage : dernier exploitable, parts jointes", (t) => {
  const dbPath = setupDb(t);
  const msg = lastAssistantMessage(dbPath, "ses_manuel");
  assert.ok(msg);
  assert.equal(msg["id"], "msg_ok");
  assert.equal(messageContextTokens(msg), 135);
  assert.equal(messageModelKey(msg), "opencode/big-pickle");
  assert.deepEqual(
    (msg["parts"] as Array<Record<string, unknown>>).map((p) => p["type"]),
    ["reasoning", "text"],
  );
  assert.equal(lastAssistantMessage(dbPath, "ses_auto"), null);
  assert.equal(lastAssistantMessage(dbPath, "ses_inconnue"), null);
});

test("messageModelKey : formes v1 et v2", () => {
  assert.equal(
    messageModelKey({ providerID: "p", modelID: "m" }),
    "p/m",
  );
  assert.equal(
    messageModelKey({ model: { providerID: "opencode", id: "big-pickle" } }),
    "opencode/big-pickle",
  );
  assert.equal(messageModelKey({}), "");
});
