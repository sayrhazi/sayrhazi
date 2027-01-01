// Client Sayrhazi contre le faux serveur v2 : contrat de bout en bout.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OpenCodeClientError,
  createOpenCodeClient,
} from "../../runtimes/opencode/server/opencode-client.js";
import { createFakeOpencodeV2 } from "./fake-opencode-v2.js";

const PASSWORD = "test-secret";

test("client v2 contre faux serveur : sessions, prompt, permissions, revert", async (t) => {
  const fake = await createFakeOpencodeV2({ password: PASSWORD });
  t.after(() => fake.close());
  const client = createOpenCodeClient({ baseUrl: fake.url, password: PASSWORD });

  const info: any = await client.info();
  assert.match(String(info.version), /^2\.7\.0/);

  const wrong = createOpenCodeClient({ baseUrl: fake.url, password: "mauvais" });
  await assert.rejects(
    () => wrong.info(),
    (err: unknown) => {
      assert.ok(err instanceof OpenCodeClientError);
      const e = err as OpenCodeClientError;
 // Le client généré ne propage pas toujours le statut HTTP :
 // accepter le statut s'il est présent, sinon le corps d'erreur.
      assert.ok(
        e.status === 401 || JSON.stringify(e.body ?? {}).includes("unauthorized"),
        `statut=${e.status} body=${JSON.stringify(e.body)}`,
      );
      return true;
    },
  );

  const agents: any = await client.listAgents();
  const agentIDs = (agents.data as any[]).map((a) => a.id);
  assert.ok(agentIDs.includes("ali"), agentIDs.join(","));
  const ali: any = await client.getAgent("ali");
  assert.equal(ali.model?.providerID, "opencode");

  const created: any = await client.createSession({ agent: "ali", title: "t1" });
  const sessionID = created.id as string;
  assert.ok(sessionID.startsWith("ses_"));

 // Enfant via parentID, puis listChildren.
  const child: any = await client.createSession({ parentID: sessionID, title: "enfant" });
  const children: any[] = await client.listChildren(sessionID);
  assert.deepEqual(children.map((c) => c.id), [child.id]);

  await client.renameSession(sessionID, "nouveau titre");
  const renamed: any = await client.getSession(sessionID);
  assert.equal(renamed.title, "nouveau titre");

  await client.switchModel(sessionID, { providerID: "opencode", id: "big-pickle" });
  await client.switchAgent(sessionID, "ali");

  const messages: any[] = await client.promptAndWait(sessionID, { text: "bonjour" });
  assert.equal(messages.length, 2);
  const assistant: any = messages[1];
  assert.equal(assistant.type, "assistant");
  assert.equal(assistant.content[0].text, "fake reply: bonjour");

  const listed = await client.listMessages(sessionID);
  assert.equal((listed as any).data.length, 2);

  const interrupt = await client.interrupt(sessionID);
  assert.equal(interrupt.interrupted, false);

 // Permission : seed côté fake, réponse via le client.
  const perm = fake.seedPermission(sessionID, "shell");
  const pending = await client.listPendingPermissions();
  const pendingRaw = JSON.stringify(pending);
  assert.ok(pendingRaw.includes(perm.id), pendingRaw.slice(0, 300));
  const perms = await client.listPermissions(sessionID);
  assert.ok(perms.some((p: any) => p.id === perm.id));
  await client.replyPermission(sessionID, perm.id, "once");
  assert.equal(fake.state.permissionReplies[0]?.reply, "once");

 // Formulaire : réponse puis annulation.
  const form = fake.seedForm(sessionID, { choix: { type: "string" } });
  const forms = await client.listForms(sessionID);
  assert.ok(forms.some((f: any) => f.id === form.id));
  await client.replyForm(sessionID, form.id, { choix: "oui" });
  assert.deepEqual(fake.state.formReplies[0]?.answer, { choix: "oui" });
  const form2 = fake.seedForm(sessionID, {});
  await client.cancelForm(sessionID, form2.id, "non");
  assert.equal(fake.state.formCancels[0]?.message, "non");

 // Revert trois temps.
  const staged: any = await client.revertStage(sessionID, (messages[0] as any).id);
  assert.equal(staged.messageID, (messages[0] as any).id);
  await client.revertClear(sessionID);
  assert.equal(fake.state.sessions.get(sessionID)?.stagedRevert, undefined);
  await client.revertStage(sessionID, (messages[0] as any).id);
  await client.revertCommit(sessionID);
  assert.equal(fake.state.sessions.get(sessionID)?.stagedRevert, undefined);

 // Catalogues.
  const models: any = await client.listModels();
  assert.ok(JSON.stringify(models).includes("big-pickle"));
  const providers: any = await client.listProviders();
  assert.ok(JSON.stringify(providers).includes("opencode"));
  const config: any = await client.getConfig();
  assert.ok(JSON.stringify(config).includes("external_directory"));

 // Erreur normalisée sur session inconnue.
  await assert.rejects(
    () => client.getSession("ses_inconnue"),
    (err: unknown) => {
      assert.ok(err instanceof OpenCodeClientError);
      const e = err as OpenCodeClientError;
      assert.ok(
        e.status === 404 || JSON.stringify(e.body ?? {}).includes("not found"),
        `statut=${e.status} body=${JSON.stringify(e.body)}`,
      );
      return true;
    },
  );

  await client.removeSession(sessionID);
  await assert.rejects(() => client.getSession(sessionID));
});
