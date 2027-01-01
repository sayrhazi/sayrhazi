// Point d'entrée du serveur Sayrhazi (`sayrhazi server`).
// Lance le serveur OpenCode v2 en sous-processus avec un mot de passe
// généré pour cette session uniquement (aucun compte, aucune persistance),
// attend sa disponibilité, puis sert le dashboard local.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createOpenCodeClient } from "./opencode-client.js";
import { createSayrhaziServer } from "./http.js";
import { kernelRoot } from "./project-data.js";

function findProjectRoot(start: string): string {
  let dir = resolve(start);
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, ".opencode", "sayrhazi.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(start);
}

export interface OpencodeSpawn {
  command: string;
  args: string[];
  shell: boolean;
}

/**
 * Résout la commande de lancement d'OpenCode. Sur Windows, le shim npm
 * `opencode` n'est qu'un `.cmd` que Node refuse de lancer sans shell
 * (ENOENT/EINVAL) : on cherche le vrai binaire `.exe` (PATH, préfixe npm
 * global, installeur officiel ~/.opencode/bin), avec repli shell.
 */
export function resolveOpencodeSpawn(
  port: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
  exists: (p: string) => boolean = existsSync,
): OpencodeSpawn {
  const args = ["serve", "--hostname", "127.0.0.1", "--port", String(port)];
  const override = env["SAYRHAZI_OPENCODE_BIN"];
  if (override) {
    const shell = platform === "win32" && /\.(cmd|bat)$/i.test(override);
    return { command: override, args, shell };
  }
  if (platform !== "win32") return { command: "opencode", args, shell: false };

  const candidates: string[] = [];
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir) candidates.push(join(dir, "opencode.exe"));
  }
  if (env["APPDATA"]) {
    candidates.push(join(env["APPDATA"], "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
  }
  if (env["USERPROFILE"]) {
    candidates.push(join(env["USERPROFILE"], ".opencode", "bin", "opencode.exe"));
  }
  candidates.push(join(dirname(process.execPath), "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
  for (const candidate of candidates) {
    if (exists(candidate)) return { command: candidate, args, shell: false };
  }
  return { command: "opencode", args, shell: true };
}

function killTree(child: ChildProcess | null): void {
  if (!child || child.pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
      stdio: "ignore",
    });
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
 /* déjà arrêté */
    }
  }
}

async function waitForInfo(
  client: ReturnType<typeof createOpenCodeClient>,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      await client.info();
      return;
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("serveur OpenCode injoignable");
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      port: { type: "string", default: "8363" },
      root: { type: "string", default: "." },
      "opencode-port": { type: "string", default: "4096" },
    },
  });
  const port = Number.parseInt(String(values.port), 10) || 8363;
  const opencodePort = Number.parseInt(String(values["opencode-port"]), 10) || 4096;
  const root = findProjectRoot(String(values.root ?? "."));
  const spawnSpec = resolveOpencodeSpawn(opencodePort);
  const password = randomBytes(24).toString("hex");
  const kernel = kernelRoot();
  const staticDir = join(kernel, "runtimes", "opencode", "scripts", "static");

  const spawnOpts = {
    cwd: root,
    env: { ...process.env, OPENCODE_PASSWORD: password },
    stdio: ["ignore", "ignore", "inherit"] as ["ignore", "ignore", "inherit"],
  };
  const child: ChildProcess = spawnSpec.shell
    ? spawn(`${spawnSpec.command} ${spawnSpec.args.join(" ")}`, { ...spawnOpts, shell: true })
    : spawn(spawnSpec.command, spawnSpec.args, spawnOpts);

  // Échec de lancement (binaire introuvable…) : message clair et arrêt
  // immédiat, plutôt qu'un crash « unhandled error » ou 30 s d'attente.
  let startupError: Error | null = null;
  let rejectStartup: ((err: Error) => void) | null = null;
  const startupFailed = new Promise<never>((_resolvePromise, rejectPromise) => {
    rejectStartup = rejectPromise;
  });
  startupFailed.catch(() => undefined);
  child.on("error", (err) => {
    startupError = err;
    console.error(
      `ERREUR : impossible de lancer OpenCode (${spawnSpec.command}) : ${err.message}\n` +
        "Installez OpenCode v2 : npm install -g @opencode/cli",
    );
    rejectStartup?.(err);
  });

  const client = createOpenCodeClient({
    baseUrl: `http://127.0.0.1:${opencodePort}`,
    password,
  });

  let shuttingDown = false;
  let resolveStop: (() => void) | null = null;
  const stopRequested = new Promise<void>((resolvePromise) => {
    resolveStop = resolvePromise;
  });
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    resolveStop?.();
    killTree(child);
  };
  const onSignal = () => {
    if (shuttingDown) {
      killTree(child);
      process.exit(130);
    }
    shutdown();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  child.on("exit", () => {
    if (!shuttingDown) shutdown();
  });

  const STOPPED = Symbol("stopped");
  try {
    await Promise.race([
      waitForInfo(client),
      startupFailed,
      stopRequested.then(() => {
        throw STOPPED;
      }),
    ]);
  } catch (err) {
    if (err === STOPPED) {
      shutdown();
      return 2;
    }
    if (!startupError) {
      console.error(
        `ERREUR : serveur OpenCode injoignable sur le port ${opencodePort} : ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    shutdown();
    return 2;
  }

  const serverHandle = createSayrhaziServer({ root, client, staticDir, kernelRootDir: kernel });
  const server = serverHandle.server;
  const watcherEngine = serverHandle.watcher;
  await new Promise<void>((resolveListen) =>
    server.listen(port, "127.0.0.1", resolveListen),
  );
  console.log(`Sayrhazi serveur: http://localhost:${port}`);

 // Le watcher ne démarre pas avec le serveur : il est piloté par les
  // boutons Démarrer/Arrêter du dashboard (parité avec l'ancien serveur).
  console.log("Watcher: arrêté (démarrage via le dashboard)");

  await Promise.race([
    stopRequested,
    new Promise<void>((resolveExit) => child.once("exit", () => resolveExit())),
  ]);
  shutdown();
  watcherEngine.stop();
  server.closeAllConnections?.();
  await Promise.race([
    new Promise<void>((resolveClose) => server.close(() => resolveClose())),
    new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 2000)),
  ]);
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(await main());
}
