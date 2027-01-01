// Serveur MCP `security` de Sayrhazi — scanners locaux en lecture seule.
// mêmes
// bornes (chemins confinés au projet, aucun réseau pendant un scan,
// aucune écriture dans le projet, secrets masqués), même protocole
// MCP stdio (JSON-RPC 2.0 par lignes). Le lanceur de commandes est
// injectable pour les tests ; le repli WSL Windows est conservé.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PROTOCOL_VERSION = "2024-11-05";
export const SERVER_NAME = "sayrhazi-security";
export const SERVER_VERSION = "0.1.0";
export const TIMEOUT_S = 180;
export const MAX_OUTPUT = 400_000;
const REMOTE_SEMGREP_PREFIXES = ["p/", "r/", "http://", "https://"];

/** Erreur d'exécution d'un outil, rendue à l'agent sans lever le serveur. */
export class ToolError extends Error {}

export interface RunOptions {
  okCodes?: number[];
  envExtra?: Record<string, string>;
}

/** Lance une commande et retourne sa sortie standard (texte). */
export type Runner = (cmd: string[], cwd: string, opts?: RunOptions) => string;

export interface SecurityDeps {
  run?: Runner;
  present?: (name: string) => boolean;
  wslDistro?: () => string | null;
}

function realOrResolve(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/** Chemin résolu, confiné à la racine du projet (refus de `..` et d'externe). */
export function inside(root: string, candidate: string): string {
  const rootAbs = realOrResolve(root);
  const joined = isAbsolute(candidate) ? candidate : join(rootAbs, candidate);
  const path = existsSync(joined) ? realOrResolve(joined) : resolve(joined);
  if (path !== rootAbs && !path.startsWith(rootAbs + sep)) {
    throw new ToolError(`chemin hors projet refusé : ${candidate}`);
  }
  return path;
}

export function bounded(text: string): string {
  if (text.length <= MAX_OUTPUT) return text;
  return text.slice(0, MAX_OUTPUT) + `\n… sortie tronquée (${text.length} caractères)`;
}

/* ------------------------------------------------------------------ */
/* Recherche d'exécutable et lancement */
/* ------------------------------------------------------------------ */

export function whichName(name: string): string | null {
  const candidatesFor = (dir: string): string[] => {
    if (process.platform === "win32") {
      const exts = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
        .split(";")
        .filter(Boolean);
      return [join(dir, name), ...exts.map((ext) => join(dir, name + ext.toLowerCase()))];
    }
    return [join(dir, name)];
  };
  const dirs =
    name.includes("/") || name.includes("\\")
      ? [""]
      : (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const candidate of candidatesFor(dir)) {
      try {
        if (!statSync(candidate).isFile()) continue;
        if (process.platform !== "win32") accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        continue;
      }
    }
  }
  return null;
}

const wslCache = new Map<string, string | null>();

export function pickDistro(listing: string | null | undefined): string | null {
  const names = (listing ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\0/g, "").trim())
    .filter(Boolean);
  for (const pref of ["ubuntu", "debian"]) {
    const found = names.find((n) => n.toLowerCase().startsWith(pref));
    if (found) return found;
  }
  return names.find((n) => !n.toLowerCase().includes("docker")) ?? null;
}

const WIN_ABS = /^[A-Za-z]:[\\/]/;

export function wslDistro(): string | null {
  if (wslCache.has("distro")) return wslCache.get("distro") ?? null;
  let distro: string | null = null;
  if (process.platform === "win32") {
    try {
      const proc = spawnSync("wsl.exe", ["--list", "--quiet"], { timeout: 30_000 });
      if (proc.status === 0 && proc.stdout) {
 // La sortie de wsl.exe est en UTF-16LE sans BOM : décodage en octets.
        distro = pickDistro((proc.stdout as Buffer).toString("utf-16le"));
      }
    } catch {
      distro = null;
    }
  }
  wslCache.set("distro", distro);
  return distro;
}

export function toWslPath(path: string): string {
  if (WIN_ABS.test(path)) {
    return "/mnt/" + path[0].toLowerCase() + path.slice(2).replace(/\\/g, "/");
  }
  return path.replace(/\\/g, "/");
}

function wslTool(distro: string, name: string): string | null {
  const key = `tool:${name}`;
  if (wslCache.has(key)) return wslCache.get(key) ?? null;
  let found: string | null = null;
  try {
    const proc = spawnSync(
      "wsl.exe",
      ["-d", distro, "--", "bash", "-lc", `command -v ${posixQuote(name)}`],
      { encoding: "utf-8", timeout: 30_000 },
    );
    const lines = (proc.stdout ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (proc.status === 0 && lines.length > 0) found = lines[0];
  } catch {
    found = null;
  }
  wslCache.set(key, found);
  return found;
}

function posixQuote(arg: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}

interface SpawnOutcome {
  stdout: string;
  stderr: string;
  status: number | null;
  errorCode?: string;
}

function spawnText(
  exe: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): SpawnOutcome {
  const proc = spawnSync(exe, args, {
    cwd,
    encoding: "utf-8",
    timeout: TIMEOUT_S * 1000,
    env,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
    status: proc.status,
    errorCode: proc.error ? String((proc.error as NodeJS.ErrnoException).code ?? proc.error) : undefined,
  };
}

/**
 * Lance un scanner : nativement si possible, repli WSL sous Windows
 * quand le binaire lancé est absent ou bloqué (stratégie applicative).
 */
export function runCommand(
  cmd: string[],
  cwd: string,
  opts: RunOptions = {},
  deps: SecurityDeps = {},
): string {
  const okCodes = opts.okCodes ?? [0];
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", ...(opts.envExtra ?? {}) };
  const args = cmd.slice(1);
  const exe = whichName(cmd[0]);
  let launchError: string | null = null;

  const checkOutcome = (out: SpawnOutcome, label: string): string => {
    if (out.status !== null && okCodes.includes(out.status)) return out.stdout;
    if (out.status === null || out.status < 0 || out.status > 1000) {
      launchError = out.status === null ? (out.errorCode ?? "lancement impossible") : `code de lancement ${out.status}`;
      return "";
    }
    const detail = (out.stderr || out.stdout || "").trim().slice(0, 2000);
    throw new ToolError(`${label} a échoué (code ${out.status}) : ${detail}`);
  };

  if (exe) {
    let out: SpawnOutcome;
    try {
      out = spawnText(exe, args, cwd, env);
    } catch (err) {
      out = { stdout: "", stderr: "", status: null, errorCode: String(err) };
    }
    if (out.errorCode === "ETIMEDOUT") {
      throw new ToolError(`délai dépassé (${TIMEOUT_S}s) : ${cmd[0]}`);
    }
    if (out.errorCode && out.status === null) {
      launchError = out.errorCode;
    } else {
      const result = checkOutcome(out, cmd[0]);
      if (launchError === null) return result;
    }
  }

  if (process.platform === "win32") {
    const distro = deps.wslDistro ? deps.wslDistro() : wslDistro();
    const tool = distro ? wslTool(distro, cmd[0]) : null;
    if (tool && distro) {
      const translated = args.map((a) => (WIN_ABS.test(a) ? toWslPath(a) : a));
      const inner = [tool, ...translated].map(posixQuote).join(" ");
      let out: SpawnOutcome;
      try {
        out = spawnText(
          "wsl.exe",
          ["-d", distro, "--cd", toWslPath(cwd), "bash", "-lc", inner],
          cwd,
          env,
        );
      } catch (err) {
        throw new ToolError(`exécution WSL impossible (${cmd[0]}) : ${String(err)}`);
      }
      if (out.errorCode === "ETIMEDOUT") {
        throw new ToolError(`délai dépassé (${TIMEOUT_S}s, WSL) : ${cmd[0]}`);
      }
      const result = checkOutcome(out, `${cmd[0]} (WSL)`);
      if (launchError === null) return result;
    }
  }

  if (!exe) {
    throw new ToolError(`outil absent : ${cmd[0]} introuvable dans PATH`);
  }
  throw new ToolError(`exécution impossible (${cmd[0]}) : ${launchError}`);
}

/* ------------------------------------------------------------------ */
/* Outils */
/* ------------------------------------------------------------------ */

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function semgrepConfig(root: string, config?: string | null): string {
  if (config) {
    if (config === "auto" || REMOTE_SEMGREP_PREFIXES.some((p) => config.startsWith(p))) {
      throw new ToolError(
        "configuration Semgrep distante refusée (aucun accès réseau) : " +
          "fournis un fichier de règles local",
      );
    }
    const path = inside(root, config);
    if (!isFile(path)) {
      throw new ToolError(`règles Semgrep introuvables : ${config}`);
    }
    return path;
  }
  for (const name of [".semgrep.yml", "semgrep.yml", ".opencode/security/semgrep.yml"]) {
    const candidate = join(root, name);
    if (isFile(candidate)) return candidate;
  }
  throw new ToolError(
    "aucune règle Semgrep locale : ajoute .semgrep.yml au projet " +
      "ou passe config=<chemin local>",
  );
}

const GITLEAKS_KEEP = ["RuleID", "Description", "File", "StartLine", "EndLine", "Entropy"];

/** Ne garde que les champs utiles : jamais le secret ni le fragment matché. */
export function redactGitleaks(findings: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (!Array.isArray(findings)) return out;
  for (const finding of findings) {
    if (finding && typeof finding === "object") {
      const rec: Record<string, unknown> = {};
      for (const k of GITLEAKS_KEEP) {
        if (k in (finding as Record<string, unknown>)) {
          rec[k] = (finding as Record<string, unknown>)[k];
        }
      }
      out.push(rec);
    }
  }
  return out;
}

/** Retire le secret en clair des résultats Trivy (scanner `secret`). */
export function redactTrivy(payload: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  const results = copy["Results"];
  if (Array.isArray(results)) {
    for (const result of results) {
      if (!result || typeof result !== "object") continue;
      const secrets = (result as Record<string, unknown>)["Secrets"];
      if (Array.isArray(secrets)) {
        for (const secret of secrets) {
          if (secret && typeof secret === "object") {
            delete (secret as Record<string, unknown>)["Match"];
            delete (secret as Record<string, unknown>)["Code"];
          }
        }
      }
    }
  }
  return copy;
}

type Args = Record<string, unknown>;

function resolveTarget(root: string, value: unknown): string {
  const target = inside(root, typeof value === "string" && value ? value : ".");
  if (!existsSync(target)) {
    throw new ToolError(`chemin introuvable : ${String(value)}`);
  }
  return target;
}

export function toolSemgrep(root: string, args: Args, deps: SecurityDeps = {}): unknown {
  const run = deps.run ?? runCommand;
  const config = semgrepConfig(root, typeof args.config === "string" ? args.config : undefined);
  const pathsArg = args.paths ?? ["."];
  if (!Array.isArray(pathsArg)) {
    throw new ToolError("paths doit être une liste de chemins");
  }
  const targets = pathsArg.map((p) => inside(root, String(p)));
  const out = run(
    [
      "semgrep", "scan", "--json", "--quiet", "--metrics", "off",
      "--disable-version-check", "--config", config, ...targets,
    ],
    root,
    { okCodes: [0, 1], envExtra: { SEMGREP_SEND_METRICS: "off" } },
  );
  return out.trim() ? JSON.parse(out) : {};
}

export function toolTrivy(root: string, args: Args, deps: SecurityDeps = {}): unknown {
  const run = deps.run ?? runCommand;
  const target = resolveTarget(root, args.path);
  const out = run(
    [
      "trivy", "fs", "--format", "json", "--quiet", "--no-progress",
      "--skip-db-update", "--offline-scan",
      "--scanners", "vuln,secret,misconfig", target,
    ],
    root,
    { envExtra: { TRIVY_NO_PROGRESS: "1" } },
  );
  const payload = out.trim() ? JSON.parse(out) : {};
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? redactTrivy(payload as Record<string, unknown>)
    : {};
}

export function toolGitleaks(root: string, args: Args, deps: SecurityDeps = {}): unknown {
  const run = deps.run ?? runCommand;
  const target = resolveTarget(root, args.path);
  const report = join(tmpdir(), `sayrhazi-gitleaks-${process.pid}-${Date.now()}.json`);
  writeFileSync(report, "", "utf-8");
  try {
    run(
      [
        "gitleaks", "detect", "--no-git", "--source", target,
        "--report-format", "json", "--report-path", report,
        "--redact", "--no-banner", "--exit-code", "0",
      ],
      root,
    );
    let findings: unknown = [];
    try {
      findings = JSON.parse(readFileSync(report, "utf-8") || "[]");
    } catch {
      findings = [];
    }
    return redactGitleaks(findings);
  } finally {
    try {
      rmSync(report, { force: true });
    } catch {
 /* rapport temporaire déjà parti */
    }
  }
}

export function toolVersions(root: string, _args: Args, deps: SecurityDeps = {}): unknown {
  const run = deps.run ?? runCommand;
  const present = deps.present ?? ((name: string) => whichName(name) !== null);
  const out: Record<string, unknown> = {};
  for (const name of ["semgrep", "trivy", "gitleaks"]) {
    const cmd = name === "gitleaks" ? [name, "version"] : [name, "--version"];
    let text: string;
    try {
      text = run(cmd, root);
    } catch (err) {
      if (err instanceof ToolError) {
        out[name] = { present: present(name), version: "n/d", error: String(err.message) };
        continue;
      }
      throw err;
    }
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    out[name] = { present: true, version: lines.slice(0, 6).join(" | ").slice(0, 1000) || "n/d" };
  }
  return out;
}

export const TOOLS = [
  {
    name: "versions",
    description:
      "Versions des scanners disponibles et fraîcheur de la base Trivy " +
      "(lecture seule, aucun scan).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "semgrep",
    description: "Analyse statique du dépôt courant avec des règles Semgrep locales.",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Chemins relatifs à analyser (défaut : .)",
        },
        config: {
          type: "string",
          description: "Fichier de règles local (défaut : .semgrep.yml)",
        },
      },
    },
  },
  {
    name: "trivy",
    description:
      "Dépendances, secrets et mauvaise configuration du dépôt courant " +
      "(mode fs, sans image, sans réseau).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Chemin relatif à analyser (défaut : .)" },
      },
    },
  },
  {
    name: "gitleaks",
    description:
      "Recherche de secrets dans l'arbre de travail (sans historique, " +
      "sans vérification réseau, secrets masqués).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Chemin relatif à analyser (défaut : .)" },
      },
    },
  },
] as const;

const HANDLERS: Record<string, (root: string, args: Args, deps: SecurityDeps) => unknown> = {
  versions: toolVersions,
  semgrep: toolSemgrep,
  trivy: toolTrivy,
  gitleaks: toolGitleaks,
};

/* ------------------------------------------------------------------ */
/* Protocole MCP stdio */
/* ------------------------------------------------------------------ */

type JsonRpcId = string | number | null;

function rpcError(id: JsonRpcId, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function rpcResult(id: JsonRpcId, result: Record<string, unknown>): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

/** Traite un message MCP. Retourne la réponse, ou null pour une notification. */
export function handleRequest(
  message: unknown,
  root: string,
  deps: SecurityDeps = {},
): Record<string, unknown> | null {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return rpcError(null, -32600, "requête invalide");
  }
  const msg = message as Record<string, unknown>;
  if (!("id" in msg)) return null; // notification (initialized, cancelled, ...)
  const msgId = (msg["id"] ?? null) as JsonRpcId;
  const method = msg["method"];

  if (method === "initialize") {
    const params = (msg["params"] ?? {}) as Record<string, unknown>;
    const requested = params["protocolVersion"];
    const version = typeof requested === "string" && requested ? requested : PROTOCOL_VERSION;
    return rpcResult(msgId, {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    });
  }
  if (method === "ping") return rpcResult(msgId, {});
  if (method === "tools/list") return rpcResult(msgId, { tools: TOOLS });

  if (method === "tools/call") {
    const params = (msg["params"] ?? {}) as Record<string, unknown>;
    const name = params["name"];
    const handler = typeof name === "string" ? HANDLERS[name] : undefined;
    if (!handler) return rpcError(msgId, -32602, `outil inconnu : ${String(name)}`);
    const args = params["arguments"] ?? {};
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return rpcError(msgId, -32602, "arguments invalides");
    }
    try {
      const payload = handler(root, args as Args, deps);
      return rpcResult(msgId, {
        content: [
          { type: "text", text: bounded(JSON.stringify(payload, null, 1)) },
        ],
        isError: false,
      });
    } catch (err) {
      if (err instanceof ToolError) {
        return rpcResult(msgId, {
          content: [{ type: "text", text: err.message }],
          isError: true,
        });
      }
      return rpcResult(msgId, {
        content: [{ type: "text", text: `échec : ${err instanceof Error ? err.message : String(err)}` }],
        isError: true,
      });
    }
  }
  return rpcError(msgId, -32601, `méthode inconnue : ${String(method)}`);
}

export async function serveStdio(
  root: string,
  deps: SecurityDeps = {},
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  const rl = createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      output.write(JSON.stringify(rpcError(null, -32700, "JSON invalide")) + "\n");
      continue;
    }
    const response = handleRequest(message, root, deps);
    if (response !== null) {
      output.write(JSON.stringify(response) + "\n");
    }
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { root: { type: "string", default: "." } },
  });
  const root = resolve(String(values.root ?? "."));
  let isDir = false;
  try {
    isDir = statSync(root).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    console.error(`ERREUR : racine introuvable : ${root}`);
    return 2;
  }
  await serveStdio(root);
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exitCode = await main();
}
