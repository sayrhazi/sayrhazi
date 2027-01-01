// Sélection de footer (ko/To/Mo) et formatage des durées, parité.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredMessage } from "../../runtimes/opencode/shared/opencode-db.js";
import {
  formatMs,
  transformStoredMessages,
} from "../../runtimes/opencode/server/messages-transform.js";

function stored(
  id: string,
  type: string,
  seq: number,
  data: Record<string, unknown>,
  parts: StoredMessage["parts"] = [],
): StoredMessage {
  return {
    id,
    type,
    seq,
    time_created: Number((data["time"] as any)?.["created"] ?? seq * 1000),
    data,
    parts,
  };
}

function userMsg(id: string, seq: number, created: number, text: string): StoredMessage {
  return stored(id, "user", seq, {
    id,
    type: "user",
    text,
    time: { created },
  });
}

function assistantMsg(
  id: string,
  seq: number,
  created: number,
  completed: number | null,
  text: string,
  extraData: Record<string, unknown> = {},
  parts: StoredMessage["parts"] = [],
): StoredMessage {
  return stored(
    id,
    "assistant",
    seq,
    {
      id,
      type: "assistant",
      agent: "ali",
      model: { id: "big-pickle", providerID: "opencode" },
      content: [],
      time: completed === null ? { created } : { created, completed },
      tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
      ...extraData,
    },
    parts,
  );
}

function textPart(ordinal: number, text: string): StoredMessage["parts"][number] {
  return { ordinal, call_id: null, type: "text", data: { type: "text", text } };
}

test("formatMs : mêmes bornes que la référence historique", () => {
  assert.equal(formatMs(500), "500ms");
  assert.equal(formatMs(2800), "2.8s");
  assert.equal(formatMs(83000), "1m 23s");
  assert.equal(formatMs(3900000), "1h 5m");
  assert.equal(formatMs(176400000), "2d 1h");
  assert.equal(formatMs(-5), "");
  assert.equal(formatMs("x" as any), "");
});

test("footer : seul le plus récent assistant du tour, durée du tour", () => {
  const out = transformStoredMessages([
    userMsg("u1", 1, 1000, "Question"),
    assistantMsg("a1", 2, 2000, 3000, "R1", {}, [textPart(0, "R1")]),
    assistantMsg("a2", 3, 3500, 5000, "R2", {}, [textPart(0, "R2")]),
  ]);
  const a1 = out.find((m) => m["message_id"] === "a1");
  const a2 = out.find((m) => m["message_id"] === "a2");
  assert.ok(a1 && a2);
  assert.notEqual(a1["series_end"], true);
  assert.equal(a1["duration"], "1s");
  assert.equal(a2["series_end"], true);
 // Durée du tour : user(1000) -> dernier completed(5000) = 4.0s.
  assert.equal(a2["duration"], "4.0s");
  assert.equal(a2["parent_id"], "u1");
 // Champs internes retirés avant envoi.
  assert.equal("_start" in a2, false);
  assert.equal("_msg_id" in a2, false);
  assert.equal("raw_parts" in a2, false);
});

test("footer : tok_s = tokens générés du tour / durée du tour", () => {
  const out = transformStoredMessages([
    userMsg("u1", 1, 1000, "Question"),
    assistantMsg("a1", 2, 2000, 6000, "R1", {
      tokens: { input: 0, output: 500, reasoning: 250, cache: { read: 0, write: 0 } },
    }, [textPart(0, "R1")]),
  ]);
  const a1 = out.find((m) => m["message_id"] === "a1");
  assert.ok(a1);
  assert.equal(a1["series_end"], true);
  assert.equal(a1["duration"], "5.0s");
  assert.equal(a1["tok_s"], "150.0 tok/s");
});

test("reasoning stocké : durée depuis les temps de la part, done si message complété", () => {
  const out = transformStoredMessages([
    userMsg("u1", 1, 1000, "Question"),
    assistantMsg("a1", 2, 2000, 9000, "R1", {}, [
      { ordinal: 0, call_id: null, type: "reasoning", data: { type: "reasoning", text: "hmm", time: { start: 2000, end: 6500 } } },
      { ordinal: 1, call_id: null, type: "reasoning", data: { type: "reasoning", text: "sans temps" } },
      textPart(2, "R1"),
    ]),
  ]);
  const a1 = out.find((m) => m["message_id"] === "a1");
  assert.ok(a1);
  const reasons = (a1["items"] as Array<Record<string, unknown>>).filter((i) => i["kind"] === "reasoning");
  assert.equal(reasons.length, 2);
  assert.equal(reasons[0]["duration"], "4.5s");
  assert.equal(reasons[0]["done"], true);
  assert.equal(reasons[1]["duration"], "");
  assert.equal(reasons[1]["done"], true);
});

test("footer : parent vu même si le plus récent n'a pas de fin valide", () => {
  const out = transformStoredMessages([
    userMsg("u1", 1, 1000, "Question"),
    assistantMsg("a1", 2, 2000, 3000, "R1", {}, [textPart(0, "R1")]),
 // Plus récent sans completed : il consomme le parent (fidèle au).
    assistantMsg("a2", 3, 3500, null, "R2 en cours", {}, [textPart(0, "R2")]),
  ]);
  for (const m of out) {
    assert.notEqual(m["series_end"], true, String(m["message_id"]));
  }
});

test("outil : erreur objet extraite en texte, question sans dump de paramètres", () => {
  const out = transformStoredMessages([
    userMsg("u1", 1, 1000, "Question"),
    assistantMsg("a1", 2, 2000, 3000, "R1", {}, [
      {
        ordinal: 0, call_id: "c1", type: "tool",
        data: {
          type: "tool", name: "question", callID: "c1",
          state: { status: "running", input: { questions: [{ question: "?", header: "H", options: [{ label: "Oui" }] }] } },
        },
      },
      {
        ordinal: 1, call_id: "c2", type: "tool",
        data: {
          type: "tool", name: "read", callID: "c2",
          state: { status: "error", input: { filePath: "x.md" }, error: { name: "ToolError", data: { message: "fichier absent" } } },
        },
      },
      textPart(2, "R1"),
    ]),
  ]);
  const a1 = out.find((m) => m["message_id"] === "a1");
  assert.ok(a1);
  const tools = (a1["items"] as Array<Record<string, unknown>>).filter((i) => i["kind"] === "tool");
  assert.equal(tools.length, 2);
  assert.equal(tools[0]["tool_content"], "");
  assert.equal(tools[1]["error"], "fichier absent");
});

test("synthétique + bash : reproduction fidèle (exclusion ineffective)", () => {
 // Le candidat synthétique a une part texte synthetic, donc
 // _is_synthetic_user_message (parts vide exigé) est faux : l'assistant
 // enfant n'est pas exclus du footer, exactement comme avant.
  const synthetic = stored(
    "syn1",
    "synthetic",
    2,
    { id: "syn1", type: "synthetic", time: { created: 1500 } },
    [
      {
        ordinal: 0,
        call_id: null,
        type: "text",
        data: {
          type: "text",
          text: "The following tool was executed by the user",
          synthetic: true,
        },
      },
    ],
  );
  const bashPart: StoredMessage["parts"][number] = {
    ordinal: 0,
    call_id: "call-bash",
    type: "tool",
    data: {
      type: "tool",
      name: "bash",
      state: { status: "completed", input: { command: "ls" }, output: "ok" },
    },
  };
  const out = transformStoredMessages([
    userMsg("u1", 1, 1000, "Question"),
    synthetic,
    assistantMsg("a1", 3, 2000, 3000, "", { parentID: "syn1" }, [bashPart]),
  ]);
  const a1 = out.find((m) => m["message_id"] === "a1");
  assert.ok(a1);
  assert.equal(a1["series_end"], true);
});
