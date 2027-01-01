// Flux SSE de bout en bout : faux serveur -> lignes SSE -> adaptateur.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenCodeClient } from "../../runtimes/opencode/server/opencode-client.js";
import { SseAdapter } from "../../runtimes/opencode/server/sse-adapter.js";
import { createFakeOpencodeV2 } from "./fake-opencode-v2.js";

const PASSWORD = "test-secret";

test("SSE fake -> adaptateur : busy, deltas, part finale, idle", async (t) => {
  const fake = await createFakeOpencodeV2({ password: PASSWORD });
  t.after(() => fake.close());
  const client = createOpenCodeClient({ baseUrl: fake.url, password: PASSWORD });

  const created: any = await client.createSession({ agent: "ali", title: "stream" });
  const sessionID = created.id as string;
  const adapter = new SseAdapter(sessionID);
  const adapted: any[] = [];

  const abort = new AbortController();
  t.after(() => abort.abort());
  const auth = "Basic " + Buffer.from(`opencode:${PASSWORD}`).toString("base64");
  const res = await fetch(`${fake.url}/api/event`, {
    headers: { authorization: auth },
    signal: abort.signal,
  });
  assert.equal(res.status, 200);
  assert.ok(res.body);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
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
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            adapted.push(...adapter.adapt(JSON.parse(payload)));
          }
        }
        if (adapted.some((e) => e.kind === "idle")) break;
      }
    } catch {
 /* abort en fin de test */
    }
  })();

 // Laisser la connexion SSE s'établir avant le prompt.
  await new Promise((r) => setTimeout(r, 200));
  await client.prompt(sessionID, { text: "salut" });
  await Promise.race([
    consume,
    new Promise((_r, rej) => setTimeout(() => rej(new Error("timeout flux SSE")), 10_000)),
  ]);
  abort.abort();

  const kinds = adapted.map((e) => e.kind);
  assert.equal(kinds[0], "busy");
  assert.equal(kinds[kinds.length - 1], "idle");
  const deltas = adapted.filter((e) => e.kind === "text_delta");
  assert.equal(deltas.map((d) => d.delta).join(""), "fake reply: salut");
  const textPart = adapted.find((e) => e.kind === "part" && e.item?.kind === "text");
  assert.equal(textPart.item.text, "fake reply: salut");
});
