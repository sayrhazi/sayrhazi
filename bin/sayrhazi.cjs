#!/usr/bin/env node
// Lanceur `sayrhazi` : exécute la CLI TypeScript compilée (dist/cli/main.js).
// Noyau résolu relativement au paquet (auto-localisé, pas de SAYRHAZI_HOME).
"use strict";

const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "dist", "cli", "main.js");
if (!fs.existsSync(entry)) {
  console.error(
    "sayrhazi : noyau TypeScript non compilé (dist/cli/main.js absent). " +
      "Lancez `yarn install && yarn build` dans le dépôt Sayrhazi.",
  );
  process.exit(2);
}

const child = spawn(process.execPath, [entry, ...process.argv.slice(2)], {
  stdio: "inherit",
});
child.on("error", (err) => {
  console.error("sayrhazi : échec de lancement (" + String(err) + ").");
  process.exit(2);
});
child.on("exit", (code) => {
  process.exit(code === null || code === undefined ? 1 : code);
});

// L'enfant gère lui-même le premier Ctrl+C de la console (arrêt propre).
// Ne pas tuer l'enfant ici, sinon l'arrêt propre est court-circuité.
// Mais si l'enfant ne sort pas (6 s, ou second Ctrl+C), on force l'arbre.
function forceKillTree() {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
  } else {
    child.kill("SIGKILL");
  }
}
let forceTimer = null;
process.on("SIGINT", () => {
  if (forceTimer) {
    forceKillTree();
    return;
  }
  forceTimer = setTimeout(forceKillTree, 6000);
  forceTimer.unref?.();
});
process.on("SIGTERM", () => child.kill("SIGTERM"));
