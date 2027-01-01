// Contrat du faux serveur v2 : sessions, prompt, interruption,
// permissions, formulaires, revert — formes alignées sur la capture 2.7.0.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeOpencodeV2, type FakeHandle } from "./fake-opencode-v2.js";

const PASSWORD = "test-secret";

async function req(
  fake: FakeHandle,
  path: string,
  init: { method?: string; body?: unknown; auth?: boolean } = {},
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.auth !== false) {
    headers.authorization =
      "Basic " + Buffer.from(`opencode:${PASSWORD}`).toString("base64");
  }
  const res = await fetch(fake.url + path, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

test("auth requise (Basic opencode:<secret>)", async (t) => {
  const fake = await createFakeOpencodeV2({ password: PASSWORD });
  t.after(() => fake.close());
  const denied = await req(fake, "/api/info", { auth: false });
  assert.equal(denied.status, 401);
  const ok = await req(fake, "/api/info");
  assert.equal(ok.status, 200);
  assert.match(String(ok.json.version), /^2\.7\.0/);
});

test("cycle session complet contre le faux serveur", async (t) => {
  const fake = await createFakeOpencodeV2({ password: PASSWORD });
  t.after(() => fake.close());

  const created = await req(fake, "/api/session", {
    method: "POST",
    body: { agent: "ali", title: "t1" },
  });
  assert.equal(created.status, 200);
  const sessionID = created.json.data.id as string;
  assert.ok(sessionID.startsWith("ses_"));

 // Prompt : texte requis, réponse asynchrone puis relecture.
  const bad = await req(fake, `/api/session/${sessionID}/prompt`, { method: "POST", body: {} });
  assert.equal(bad.status, 400);
  const prompted = await req(fake, `/api/session/${sessionID}/prompt`, {
    method: "POST",
    body: { text: "bonjour" },
  });
  assert.equal(prompted.status, 200);
  const waited = await req(fake, `/api/experimental/session/${sessionID}/wait`, { method: "POST" });
  assert.equal(waited.status, 204);
  const messages = await req(fake, `/api/session/${sessionID}/message`);
  assert.equal(messages.status, 200);
  assert.equal(messages.json.data.length, 2);
  assert.equal(messages.json.data[1].content[0].text, "fake reply: bonjour");

 // Interruption après coup : rien à interrompre.
  const interrupted = await req(fake, `/api/session/${sessionID}/interrupt`, { method: "POST" });
  assert.equal(interrupted.status, 200);
  assert.equal(interrupted.json.data.interrupted, false);

 // Permission : corps = chaîne enum, pas un objet.
  const perm = fake.seedPermission(sessionID, "shell");
  const badReply = await req(fake, `/api/session/${sessionID}/permission/${perm.id}/reply`, {
    method: "POST",
    body: { reply: "once" },
  });
  assert.equal(badReply.status, 400);
  const goodReply = await req(fake, `/api/session/${sessionID}/permission/${perm.id}/reply`, {
    method: "POST",
    body: { decision: "once" },
  });
  assert.equal(goodReply.status, 204);
  assert.equal(fake.state.permissionReplies[0]?.reply, "once");

 // Formulaire : réponse {answer}, annulation par DELETE.
  const form = fake.seedForm(sessionID, { choix: { type: "string" } });
  const answered = await req(fake, `/api/session/${sessionID}/form/${form.id}/reply`, {
    method: "POST",
    body: { answer: { choix: "oui" } },
  });
  assert.equal(answered.status, 204);
  const form2 = fake.seedForm(sessionID, {});
  const cancelled = await req(fake, `/api/session/${sessionID}/form/${form2.id}?message=non`, {
    method: "DELETE",
  });
  assert.equal(cancelled.status, 204);
  assert.equal(fake.state.formCancels[0]?.message, "non");

 // Revert en trois temps.
  const staged = await req(fake, `/api/session/${sessionID}/revert/stage`, {
    method: "POST",
    body: { messageID: messages.json.data[0].id },
  });
  assert.equal(staged.status, 200);
  assert.equal(fake.state.sessions.get(sessionID)?.stagedRevert?.messageID, messages.json.data[0].id);
  const committed = await req(fake, `/api/session/${sessionID}/revert/commit`, { method: "POST" });
  assert.equal(committed.status, 204);
  assert.equal(fake.state.sessions.get(sessionID)?.stagedRevert, undefined);

 // Renommage (204) puis suppression.
  const renamed = await req(fake, `/api/session/${sessionID}`, {
    method: "PATCH",
    body: { title: "nouveau titre" },
  });
  assert.equal(renamed.status, 204);
  const after = await req(fake, `/api/session/${sessionID}`);
  assert.equal(after.json.data.title, "nouveau titre");
  const deleted = await req(fake, `/api/session/${sessionID}`, { method: "DELETE" });
  assert.equal(deleted.status, 204);
  const gone = await req(fake, `/api/session/${sessionID}`);
  assert.equal(gone.status, 404);
});

test("catalogues factices : agents, modèles, config, MCP", async (t) => {
  const fake = await createFakeOpencodeV2({ password: PASSWORD });
  t.after(() => fake.close());
  const agents = await req(fake, "/api/agent");
  assert.ok(agents.json.data.some((a: any) => a.id === "ali"));
  const models = await req(fake, "/api/model");
  assert.ok(JSON.stringify(models.json).includes("big-pickle"));
  const config = await req(fake, "/api/config");
  assert.ok(JSON.stringify(config.json).includes("external_directory"));
  const mcp = await req(fake, "/api/mcp");
  assert.equal(mcp.json.data.length, 2);
});
