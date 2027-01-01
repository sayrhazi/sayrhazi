#!/usr/bin/env node
// Vérification post-install (jamais bloquante) : Node.js, OpenCode v2, yarn.
// Guide l'utilisateur, n'installe rien à sa place.
"use strict";

const { execSync } = require("child_process");

function check(cmd, minMsg) {
  try {
    const out = execSync(cmd, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n")[0];
    console.log(`[ok] ${minMsg} : ${out}`);
    return out;
  } catch {
    return null;
  }
}

let ok = true;
console.log("sayrhazi : vérification de l'environnement...");

const nodeMajor = Number((process.version.match(/^v(\d+)/) || [])[1]);
if (Number.isFinite(nodeMajor) && nodeMajor >= 24) {
  console.log(`[ok] Node.js (>= 24 requis) : ${process.version}`);
} else {
  console.log(`[manquant] Node.js >= 24 requis (actuel : ${process.version}) - https://nodejs.org`);
  ok = false;
}

const opencodeVersion = check("opencode --version", "OpenCode");
if (opencodeVersion === null) {
  console.log("[manquant] OpenCode v2 - npm install -g @opencode/cli (dernière version 2.x.x)");
  ok = false;
} else if (!/^v?2\./.test((opencodeVersion.match(/v?\d+\.\d+\.\d+/) || [opencodeVersion])[0])) {
  console.log(`[manquant] OpenCode v2 requis (actuel : ${opencodeVersion}) - npm install -g @opencode/cli`);
  ok = false;
}

if (!check("yarn --version", "yarn")) {
  console.log("[optionnel] yarn - npm install -g yarn (requis seulement si vos projets l'utilisent)");
}
if (!check("git --version", "Git")) {
  console.log("[optionnel] Git - conseillé pour la lecture frugale (repli horodatages sinon)");
}
console.log(ok ? "sayrhazi : prêt." : "sayrhazi : installé, complétez les prérequis ci-dessus.");
console.log("Commandes (sans profil à sourcer) : sayrhazi, sayrhazi check, sayrhazi tunda,");
console.log("sayrhazi info, sayrhazi update, sayrhazi remove, sayrhazi --version.");
