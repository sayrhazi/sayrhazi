// Vérification non bloquante de la dernière version Sayrhazi sur npm.
// (cache machine 24h).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CACHE_TTL_HOURS = 24;
export const TIMEOUT_SECONDS = 3;

export function cacheDir(): string {
  if (process.platform === "win32") {
    const base = process.env["APPDATA"] ?? join(homedir(), "AppData", "Roaming");
    return join(base, "sayrhazi");
  }
  const base = process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config");
  return join(base, "sayrhazi");
}

export function cachePath(): string {
  return join(cacheDir(), "update-check.json");
}

function readCache(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(), "utf-8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(data: Record<string, unknown>): void {
  try {
    mkdirSync(cacheDir(), { recursive: true });
    writeFileSync(cachePath(), JSON.stringify(data), "utf-8");
  } catch {
 /* best-effort */
  }
}

export function parseVersion(v: string): [number, number, number] {
  const parts: number[] = [];
  for (const chunk of (v ?? "").trim().replace(/^v/, "").split(".")) {
    let num = "";
    for (const ch of chunk) {
      if (ch >= "0" && ch <= "9") num += ch;
      else break;
    }
    parts.push(num ? Number.parseInt(num, 10) : 0);
  }
  while (parts.length < 3) parts.push(0);
  return [parts[0], parts[1], parts[2]];
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** Commande npm exécutable selon l'OS (Windows : shim .cmd via cmd /c). */
export function npmArgv(...args: string[]): string[] {
  const npm = whichSync("npm");
  if (!npm) throw new Error("npm introuvable dans le PATH");
  if (process.platform === "win32") return ["cmd", "/c", npm, ...args];
  return [npm, ...args];
}

function whichSync(name: string): string | null {
  const exts =
    process.platform === "win32"
      ? (process.env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];
  for (const dir of (process.env["PATH"] ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext.toLowerCase());
      if (existsSync(candidate)) return candidate;
    }
    if (process.platform !== "win32") {
      const bare = join(dir, name);
      if (existsSync(bare)) return bare;
    }
  }
  return null;
}

export function fetchLatest(): string | null {
  try {
    const argv = npmArgv("view", "sayrhazi", "version");
    const result = spawnSync(argv[0], argv.slice(1), {
      encoding: "utf-8",
      timeout: TIMEOUT_SECONDS * 1000,
    });
    if (result.status === 0) {
      const v = (result.stdout ?? "").trim();
      if (v) return v;
    }
  } catch {
 /* repli registre ci-dessous */
  }
  return null;
}

export async function fetchLatestViaRegistry(): Promise<string | null> {
  try {
    const resp = await fetch("https://registry.npmjs.org/sayrhazi/latest", {
      headers: { accept: "application/json", "user-agent": "sayrhazi" },
      signal: AbortSignal.timeout(TIMEOUT_SECONDS * 1000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Record<string, unknown>;
    const v = data["version"];
    return v ? String(v) : null;
  } catch {
    return null;
  }
}

export function isUpToDate(current: string | null | undefined, latest: string | null | undefined): boolean {
  if (!current || !latest) return false;
  return compareVersions(current, latest) >= 0;
}

export async function latestVersion(force = false): Promise<string | null> {
  const cache = readCache();
  const now = new Date();
  let fresh = false;
  const checkedAt = cache["checked_at"];
  if (typeof checkedAt === "string" && checkedAt && !force) {
    const dt = new Date(checkedAt);
    if (!Number.isNaN(dt.getTime()) && now.getTime() - dt.getTime() < CACHE_TTL_HOURS * 3600_000) {
      fresh = true;
    }
  }
  if (fresh && cache["latest_version"]) return String(cache["latest_version"]);
  let v = fetchLatest();
  if (!v) v = await fetchLatestViaRegistry();
  if (v) {
    writeCache({ checked_at: now.toISOString(), latest_version: v });
    return v;
  }
  return cache["latest_version"] ? String(cache["latest_version"]) : null;
}

export async function maybeAnnounce(
  coreRoot: string,
  installedVersion?: string | null,
  log: (line: string) => void = (line) => console.log(line),
): Promise<void> {
  try {
    let installed = installedVersion ?? null;
    if (installed === null || installed === undefined) {
      try {
        installed = readFileSync(join(coreRoot, "VERSION"), "utf-8").trim();
      } catch {
        return;
      }
    }
    const lv = await latestVersion();
    if (!lv) return;
    if (compareVersions(lv, installed ?? "") > 0) {
      log(
        "Nouvelle version Sayrhazi disponible : " +
          lv +
          " (installee : " +
          (installed || "?") +
          ").",
      );
      log("Mettez a jour le noyau : sayrhazi upgrade");
      log("Puis alignez vos projets : sayrhazi update");
    }
  } catch {
 /* jamais bloquant */
  }
}
