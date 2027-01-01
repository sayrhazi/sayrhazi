// CLI upgrade — met à jour le noyau Sayrhazi installé via npm (machine).
//
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import {
  fetchLatest,
  isUpToDate,
  latestVersion,
  npmArgv,
} from "../../engine/version/version-check.js";

function installedNpmVersion(fallback: string): string {
  try {
    const argv = npmArgv("root", "-g");
    const result = spawnSync(argv[0], argv.slice(1), {
      encoding: "utf-8",
      timeout: 10_000,
    });
    const root = (result.stdout ?? "").trim();
    if (result.status === 0 && root) {
      const version = readFileSync(join(root, "sayrhazi", "VERSION"), "utf-8").trim();
      if (version) return version;
    }
  } catch {
 /* repli ci-dessous */
  }
  return fallback;
}

export async function runUpgrade(
  coreRoot: string,
  opts: { yes?: boolean; log?: (line: string) => void } = {},
): Promise<number> {
  const log = opts.log ?? ((line: string) => console.log(line));
  let localVersion = "";
  try {
    localVersion = readFileSync(join(coreRoot, "VERSION"), "utf-8").trim();
  } catch {
    localVersion = "";
  }
  const current = installedNpmVersion(localVersion);
  log("Noyau actuel (npm) : " + (current || "(inconnu)"));

  log("Recherche de la derniere version sur npm...");
  const lv = fetchLatest();
  if (!lv) {
    log("Impossible de contacter npm. Verifiez votre connexion.");
    return 2;
  }
  log("Derniere version : " + lv);

  if (isUpToDate(current, lv)) {
    log("Deja a jour (derniere version npm : " + lv + ").");
    return 0;
  }

  if (!opts.yes) {
    let resp = "";
    try {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      resp = (await rl.question("Installer " + lv + " via npm ? [O/N] ")).trim().toLowerCase();
      rl.close();
    } catch {
      resp = "";
    }
    if (!["o", "oui", "y", "yes"].includes(resp)) {
      log("Annule.");
      return 0;
    }
  }

  try {
    const argv = npmArgv("install", "-g", "sayrhazi@latest");
    const proc = spawnSync(argv[0], argv.slice(1), { stdio: "inherit" });
    if (proc.status !== 0) {
      log("Echec de la mise a jour npm (code " + String(proc.status ?? 2) + ").");
      return proc.status ?? 2;
    }
  } catch {
    log("npm introuvable dans le PATH.");
    return 2;
  }

  try {
    await latestVersion(true);
  } catch {
 /* cache best-effort */
  }

  log("");
  log("Noyau mis a jour. Alignez maintenant vos projets :");
  log("  sayrhazi update <projet>");
  return 0;
}
