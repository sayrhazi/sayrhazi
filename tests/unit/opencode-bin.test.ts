// Résolution du binaire OpenCode : sur Windows le shim npm est un .cmd
// que Node refuse de lancer ; on doit trouver le vrai .exe ou retomber
// sur le shell.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveOpencodeSpawn } from "../../runtimes/opencode/server/main.js";

const norm = (p: string) => p.replaceAll("\\", "/");

test("linux : commande opencode directe, sans shell", () => {
  const spec = resolveOpencodeSpawn(4096, {}, "linux", () => false);
  assert.equal(spec.command, "opencode");
  assert.equal(spec.shell, false);
  assert.deepEqual(spec.args, ["serve", "--hostname", "127.0.0.1", "--port", "4096"]);
});

test("windows : binaire opencode.exe trouvé dans le PATH", () => {
  const spec = resolveOpencodeSpawn(4096, { PATH: "C:\\tools\\bin" }, "win32", (p) =>
    norm(p).endsWith("opencode.exe"),
  );
  assert.ok(norm(spec.command).endsWith("C:/tools/bin/opencode.exe"), spec.command);
  assert.equal(spec.shell, false);
});

test("windows : binaire du préfixe npm global (APPDATA)", () => {
  const spec = resolveOpencodeSpawn(
    4096,
    { PATH: "", APPDATA: "C:\\Users\\X\\AppData\\Roaming" },
    "win32",
    (p) => norm(p).includes("npm/node_modules/@opencode/cli/bin/opencode.exe"),
  );
  assert.ok(norm(spec.command).includes("@opencode/cli/bin/opencode.exe"), spec.command);
  assert.equal(spec.shell, false);
});

test("windows : aucun .exe trouvé, repli shell", () => {
  const spec = resolveOpencodeSpawn(4096, { PATH: "", APPDATA: "C:\\nowhere" }, "win32", () => false);
  assert.equal(spec.command, "opencode");
  assert.equal(spec.shell, true);
});

test("windows : surcharge SAYRHAZI_OPENCODE_BIN prioritaire", () => {
  const cmd = resolveOpencodeSpawn(4096, { SAYRHAZI_OPENCODE_BIN: "C:\\bin\\opencode.cmd" }, "win32", () => false);
  assert.equal(cmd.command, "C:\\bin\\opencode.cmd");
  assert.equal(cmd.shell, true);

  const exe = resolveOpencodeSpawn(4096, { SAYRHAZI_OPENCODE_BIN: "C:\\bin\\opencode.exe" }, "win32", () => false);
  assert.equal(exe.shell, false);
});
