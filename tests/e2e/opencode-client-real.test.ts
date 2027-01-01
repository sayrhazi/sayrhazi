// Test contre un vrai serveur OpenCode v2 — désactivé sauf si
// SAYRHAZI_REAL_V2_URL (et SAYRHAZI_REAL_V2_PASSWORD) sont définies.
// Sert au banc de phase 1 : prouver l'encodage `location` du client
// généré contre le serveur réel, pas seulement contre le faux.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenCodeClient } from "../../runtimes/opencode/server/opencode-client.js";

const url = process.env.SAYRHAZI_REAL_V2_URL;
const password = process.env.SAYRHAZI_REAL_V2_PASSWORD;
const directory = process.env.SAYRHAZI_REAL_V2_DIRECTORY;

test(
  "client v2 contre serveur réel (banc)",
  { skip: !url },
  async () => {
    const client = createOpenCodeClient({
      baseUrl: url as string,
      ...(password ? { password } : {}),
    });
    const info: any = await client.info();
    assert.match(String(info.version), /^2\./);

 // Le registre d'agents de la localisation se charge au premier
 // usage : sonder avec patience au lieu d'exiger au premier appel.
    async function agentsUntilReady(dir?: string): Promise<any[]> {
      for (let i = 0; i < 15; i++) {
        const res: any = await client.listAgents(dir);
        const data = Array.isArray(res) ? res : res.data;
        if (Array.isArray(data) && data.length > 0) return data;
        await new Promise((r) => setTimeout(r, 1000));
      }
      return [];
    }

    const agentsDefault = await agentsUntilReady();
    assert.ok(agentsDefault.length > 0, "agents (localisation par défaut) toujours vides après 15 s");

    if (directory) {
      const located = await agentsUntilReady(directory);
      const ids = located.map((a: any) => a.id);
      assert.ok(ids.includes("ali"), `location explicite: agents=${ids.join(",")}`);
    }
  },
);
