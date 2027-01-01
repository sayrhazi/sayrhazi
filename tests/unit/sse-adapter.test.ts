// Adaptateur SSE v2 -> kinds internes, rejoué sur les captures réelles
// du banc (tests/fixtures/events-v2/, phase 3) + cas synthétiques.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SseAdapter } from "../../runtimes/opencode/server/sse-adapter.js";

function loadFixture(name: string): any[] {
  const here = dirname(fileURLToPath(import.meta.url));
 // dist/tests/unit -> racine : ../../..
  const root = join(here, "..", "..", "..");
  return JSON.parse(readFileSync(join(root, "tests", "fixtures", "events-v2", name), "utf-8"));
}

function replay(events: any[], sessionID?: string) {
  const adapter = new SseAdapter(sessionID);
  const out: any[] = [];
  for (const ev of events) out.push(...adapter.adapt(ev));
  return { adapter, out };
}

test("capture prompt simple : busy -> message -> deltas -> part -> idle", () => {
  const events = loadFixture("prompt-basic.json");
  const created = events.find((e) => e.type === "session.created");
  const sessionID = created.data.sessionID as string;
  const { out } = replay(events, sessionID);

  const kinds = out.map((e) => e.kind);
  assert.equal(kinds[0], "busy");

  const messageEvents = out.filter((e) => e.kind === "message");
  assert.equal(messageEvents[0].role, "assistant");
  assert.equal(messageEvents[0].completed, null);
  assert.equal(messageEvents[0].agent, "ali");
  const lastMessage = messageEvents[messageEvents.length - 1];
  assert.equal(typeof lastMessage.completed, "number");

  const deltas = out.filter((e) => e.kind === "text_delta" && e.field === "text");
  assert.equal(deltas.map((d) => d.delta).join(""), "ok bench");
  const partID = deltas[0].partID as string;

  const textPart = out.find((e) => e.kind === "part" && e.item?.kind === "text");
  assert.equal(textPart.partID, partID);
  assert.equal(textPart.item.text, "ok bench");
  assert.equal(textPart.item.part_id, partID);

  const reasoningDeltas = out.filter((e) => e.kind === "text_delta" && e.field === "reasoning");
  const reasoningEnded = events.find((e) => e.type === "session.reasoning.ended");
  assert.equal(reasoningDeltas.map((d) => d.delta).join(""), reasoningEnded.data.text);
  const reasoningPart = out.find((e) => e.kind === "part" && e.item?.kind === "reasoning");
  assert.equal(reasoningPart.item.text, reasoningEnded.data.text);

  assert.deepEqual(out[out.length - 1], { kind: "idle", sessionID });
});

test("capture avec outil : item tool pending -> running -> completed", () => {
  const events = loadFixture("prompt-tool.json");
  const created = events.find((e) => e.type === "session.created");
  const { out } = replay(events, created.data.sessionID);

  const toolParts = out.filter((e) => e.kind === "part" && e.item?.kind === "tool");
  assert.ok(toolParts.length >= 3, `parties outil: ${toolParts.length}`);
  const states = toolParts.map((e) => e.item.state);
  assert.equal(states[0], "pending");
  assert.ok(states.includes("running"));
  const last = toolParts[toolParts.length - 1];
  assert.equal(last.item.state, "completed");
  assert.equal(last.item.tool, "read");
 // Deux lectures dans le scénario : AGENTS.md puis sayrhazi.yaml.
  const completedParts = toolParts.filter((e) => e.item.state === "completed");
  assert.ok(
    completedParts.some((e) => String(e.item.file).endsWith("AGENTS.md")),
    completedParts.map((e) => e.item.file).join(", "),
  );
 // Deux appels distincts : un part_id (id d'appel) stable par outil,
 // terminé en completed pour chacun.
  const byPart = new Map<string, any[]>();
  for (const e of toolParts) {
    const list = byPart.get(e.partID) ?? [];
    list.push(e);
    byPart.set(e.partID, list);
  }
  assert.equal(byPart.size, 2);
  for (const list of byPart.values()) {
    assert.equal(list[list.length - 1].item.state, "completed");
    assert.equal(list[0].item.state, "pending");
  }

  const textPart = out.find((e) => e.kind === "part" && e.item?.kind === "text");
  assert.equal(textPart.item.text, "# Règles du projet — Sayrhazi");
});

test("filtre par session : une autre session ne produit rien", () => {
  const events = loadFixture("prompt-basic.json");
  const { out } = replay(events, "ses_autre_session");
  assert.deepEqual(out, []);
});

test("échec d'exécution et retry (formes défensives)", () => {
  const adapter = new SseAdapter("ses_1");
  const failed = adapter.adapt({
    id: "evt_1",
    type: "session.execution.failed",
    data: {
      sessionID: "ses_1",
      error: {
        name: "ProviderError",
        data: { message: "boom", statusCode: 429, isRetryable: true, responseBody: "raw" },
      },
    },
  });
  assert.deepEqual(failed, [
    {
      kind: "error",
      sessionID: "ses_1",
      name: "ProviderError",
      statusCode: 429,
      message: "boom",
      isRetryable: true,
      responseBody: "raw",
    },
  ]);

  const retry = adapter.adapt({
    id: "evt_2",
    type: "session.retry.scheduled",
    created: 1000,
    data: { sessionID: "ses_1", attempt: 2, message: "later", next: 1234 },
  });
  assert.deepEqual(retry, [
    { kind: "retry", sessionID: "ses_1", attempt: 2, message: "later", next: 1234 },
  ]);
});

test("reasoning ended : done et durée depuis started", () => {
  const adapter = new SseAdapter("ses_1");
  adapter.adapt({
    id: "evt_r1",
    type: "session.reasoning.started",
    created: 10000,
    data: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_r", ordinal: 0 },
  });
  const out = adapter.adapt({
    id: "evt_r2",
    type: "session.reasoning.ended",
    created: 14500,
    data: { sessionID: "ses_1", messageID: "msg_1", partID: "prt_r", ordinal: 0, text: "hmm" },
  });
  assert.equal(out.length, 1);
  const item = out[0]["item"] as Record<string, unknown>;
  assert.equal(item["kind"], "reasoning");
  assert.equal(item["done"], true);
  assert.equal(item["duration"], "4.5s");
});

test("form.created imbriqué : questions normalisées depuis fields", () => {
  const adapter = new SseAdapter("ses_1");
  const out = adapter.adapt({
    id: "evt_f1",
    type: "form.created",
    data: {
      form: {
        id: "frm_1",
        sessionID: "ses_1",
        title: "Questions",
        fields: [
          {
            key: "q0", title: "Couleur", description: "Quelle couleur ?", type: "string", custom: true,
            options: [
              { value: "Rouge", label: "Rouge", description: "chaude" },
              { value: "bleu", label: "Bleu" },
            ],
          },
          { key: "q1", title: "Choix", description: "Plusieurs ?", type: "multiselect", options: [{ value: "a", label: "A" }] },
          { key: "q2", title: "Caché", type: "string", hidden: true },
        ],
      },
    },
  });
  assert.equal(out.length, 1);
  assert.equal(out[0]["kind"], "form_created");
  assert.equal(out[0]["formID"], "frm_1");
  assert.equal(out[0]["sessionID"], "ses_1");
  const qs = out[0]["questions"] as Array<Record<string, unknown>>;
  assert.equal(qs.length, 2);
  assert.equal(qs[0]["key"], "q0");
  assert.equal(qs[0]["header"], "Couleur");
  assert.equal(qs[0]["question"], "Quelle couleur ?");
  assert.equal(qs[0]["multiple"], false);
  assert.equal(qs[0]["custom"], true);
  assert.deepEqual((qs[0]["options"] as unknown[])[0], { label: "Rouge", description: "chaude", value: "Rouge" });
  assert.equal(qs[1]["multiple"], true);

  const other = adapter.adapt({
    id: "evt_f2",
    type: "form.created",
    data: { form: { id: "frm_2", sessionID: "ses_autre", fields: [] } },
  });
  assert.deepEqual(other, []);
});

test("permission.asked : resources tableau -> resource premier élément", () => {
  const adapter = new SseAdapter("ses_1");
  const out = adapter.adapt({
    id: "evt_p1",
    type: "permission.asked",
    data: { id: "per_1", sessionID: "ses_1", action: "question", resources: ["*"] },
  });
  assert.equal(out.length, 1);
  assert.equal(out[0]["kind"], "permission_asked");
  assert.equal(out[0]["resource"], "*");
  assert.equal(out[0]["action"], "question");
});

test("execution.interrupted : idle marqué interrompu", () => {
  const adapter = new SseAdapter("ses_1");
  const out = adapter.adapt({
    id: "evt_i1",
    type: "session.execution.interrupted",
    data: { sessionID: "ses_1", messageID: "msg_1" },
  });
  assert.deepEqual(out, [{ kind: "idle", sessionID: "ses_1", interrupted: true }]);
  const ok = adapter.adapt({
    id: "evt_i2",
    type: "session.execution.succeeded",
    data: { sessionID: "ses_1", messageID: "msg_1" },
  });
  assert.deepEqual(ok, [{ kind: "idle", sessionID: "ses_1" }]);
});

test("entrées malformées ignorées sans lever", () => {
  const adapter = new SseAdapter();
  assert.deepEqual(adapter.adapt(null), []);
  assert.deepEqual(adapter.adapt("texte"), []);
  assert.deepEqual(adapter.adapt({ type: 42 }), []);
  assert.deepEqual(adapter.adapt({ type: "inconnu.event", data: {} }), []);
});

test("adaptLifecycle : formes héritées pour les flux globaux", () => {
  const adapter = new SseAdapter();
  const created = adapter.adaptLifecycle({
    type: "session.created",
    data: { sessionID: "ses_9", title: "t", agent: "ali" },
  });
  assert.deepEqual(created, {
    type: "session.created",
    properties: { sessionID: "ses_9", info: { id: "ses_9", title: "t", agent: "ali" } },
  });

  const renamed = adapter.adaptLifecycle({
    type: "session.renamed",
    data: { sessionID: "ses_9", title: "nouveau" },
  });
  assert.equal(renamed?.type, "session.updated");
  assert.equal((renamed?.properties["info"] as any).title, "nouveau");

  const idle = adapter.adaptLifecycle({
    type: "session.execution.succeeded",
    data: { sessionID: "ses_9" },
  });
  assert.deepEqual(idle, { type: "session.idle", properties: { sessionID: "ses_9" } });

  assert.equal(adapter.adaptLifecycle({ type: "session.text.delta", data: {} }), null);
});
