// CLI Sayrhazi — point d'entrée multi-plateforme.
// Usage :
// sayrhazi [--version] | [install] [chemin] [--project .]
// sayrhazi check|tunda [sayrhazi] [chemin] [--project .]
// sayrhazi update|remove|info [chemin] [--project .] [--yes]
// sayrhazi server [--port PORT] [--root CHEMIN]
// sayrhazi upgrade [--yes]
// sayrhazi skills [--action list|info|enable|disable] [--id X] [chemin]
// sayrhazi mcp security [--root CHEMIN]
//
// Sans commande ou avec un chemin seul : installe dans ce chemin puis contrôle.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { maybeAnnounce } from "../engine/version/version-check.js";
import { runCheckCommand } from "./commands/check.js";
import { runInfo } from "./commands/info.js";
import { runInstall } from "./commands/install.js";
import { runMcp } from "./commands/mcp.js";
import { runRemove } from "./commands/remove.js";
import { runServerCommand } from "./commands/server.js";
import { runSkills } from "./commands/skills.js";
import { runUpdate } from "./commands/update.js";
import { runUpgrade } from "./commands/upgrade.js";

const COMMANDS = new Set([
  "install",
  "check",
  "tunda",
  "update",
  "remove",
  "info",
  "server",
  "upgrade",
  "skills",
  "mcp",
]);

const USAGE = `CLI Sayrhazi
Usage :
    sayrhazi [--version] | [install] [chemin] [--project .]
    sayrhazi check|tunda [sayrhazi] [chemin] [--project .]
    sayrhazi update|remove|info [chemin] [--project .] [--yes]
    sayrhazi server [--port PORT] [--root CHEMIN]
    sayrhazi upgrade [--yes]
    sayrhazi skills [--action list|info|enable|disable] [--id X] [chemin]
    sayrhazi mcp security [--root CHEMIN]
Sans commande ou avec un chemin seul : installe dans ce chemin puis contrôle.`;

/** Racine du noyau : remonte depuis ce fichier jusqu'à trouver VERSION + core/. */
export function findCoreRoot(startDir: string): string {
  let dir = resolve(startDir);
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, "VERSION")) && existsSync(join(dir, "core", "agents"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(startDir);
}

function readLauncherVersion(coreRoot: string): string {
  try {
    return readFileSync(join(coreRoot, "VERSION"), "utf-8").trim();
  } catch {
    return "?";
  }
}

function isProjectPath(token: string): boolean {
  return (
    token === "." ||
    token === ".." ||
    token.startsWith("~") ||
    token.includes("/") ||
    token.includes("\\") ||
    existsSync(resolve(token))
  );
}

interface ParsedArgs {
  version: boolean;
  help: boolean;
  yes: boolean;
  project: string | null;
  root: string | null;
  port: number | null;
  action: string | null;
  id: string | null;
  positionals: string[];
  error: string | null;
}

function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = {
    version: false,
    help: false,
    yes: false,
    project: null,
    root: null,
    port: null,
    action: null,
    id: null,
    positionals: [],
    error: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    const takeValue = (opt: string): string | null => {
      const v = argv[i + 1];
      if (v === undefined) {
        out.error = `option ${opt} : valeur manquante`;
        return null;
      }
      i += 1;
      return v;
    };
    if (tok === "--version") out.version = true;
    else if (tok === "--help" || tok === "-h") out.help = true;
    else if (tok === "--yes") out.yes = true;
    else if (tok === "--project") out.project = takeValue(tok);
    else if (tok === "--root") out.root = takeValue(tok);
    else if (tok === "--action") out.action = takeValue(tok);
    else if (tok === "--id") out.id = takeValue(tok);
    else if (tok === "--port") {
      const v = takeValue(tok);
      out.port = v !== null ? Number.parseInt(v, 10) : null;
    } else if (tok.startsWith("--project=")) out.project = tok.slice("--project=".length);
    else if (tok.startsWith("--root=")) out.root = tok.slice("--root=".length);
    else if (tok.startsWith("--action=")) out.action = tok.slice("--action=".length);
    else if (tok.startsWith("--id=")) out.id = tok.slice("--id=".length);
    else if (tok.startsWith("--port=")) out.port = Number.parseInt(tok.slice("--port=".length), 10);
    else if (tok.startsWith("-")) {
      out.error = `option inconnue : ${tok}`;
    } else {
      out.positionals.push(tok);
    }
    if (out.error) return out;
  }
  return out;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const coreRoot = findCoreRoot(dirname(fileURLToPath(import.meta.url)));
  const args = parseArgs(argv);

  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.error) {
    console.error(USAGE);
    console.error(args.error);
    return 2;
  }
  if (args.version) {
    console.log(readLauncherVersion(coreRoot));
    return 0;
  }

  const [first, second] = args.positionals;
  const bare =
    first === undefined ||
    (!COMMANDS.has(first) && isProjectPath(first));

  let command: string;
  let project: string;
  if (bare) {
    if (second !== undefined) {
      console.error(USAGE);
      console.error("trop d'arguments pour l'installation");
      return 2;
    }
    command = "install";
    project = first ?? args.project ?? ".";
  } else {
    if (!COMMANDS.has(first)) {
      console.error(USAGE);
      console.error("commande inconnue : " + first);
      return 2;
    }
    command = first;
    project = second ?? args.project ?? ".";
  }

 // Annonce non bloquante d'une nouvelle version (cache machine, 24h).
 // `mcp` parle stdio : aucune écriture parasite tolérée dans le protocole.
  if (command !== "upgrade" && command !== "mcp") {
    try {
      await maybeAnnounce(coreRoot);
    } catch {
 /* jamais bloquant */
    }
  }

  switch (command) {
    case "install": {
      const code = runInstall(project, coreRoot);
      if (bare && code === 0) {
        return runCheckCommand(project, coreRoot, "sayrhazi");
      }
      return code;
    }
    case "check":
    case "tunda": {
 // `sayrhazi check sayrhazi` / `sayrhazi tunda sayrhazi` : le second
 // jeton est la sous-commande historique, pas un chemin.
      let sub = "sayrhazi";
      let proj = project;
      if (second !== undefined && !isProjectPath(second)) {
        sub = second;
        proj = args.project ?? ".";
      } else if (second === "sayrhazi") {
        proj = args.project ?? ".";
      }
      return runCheckCommand(proj, coreRoot, sub);
    }
    case "update":
      return runUpdate(project, coreRoot);
    case "remove":
      return runRemove(project, { yes: args.yes });
    case "info":
      return runInfo(project, coreRoot);
    case "upgrade":
      return runUpgrade(coreRoot, { yes: args.yes });
    case "server": {
      const rootArg = args.root ?? (second !== undefined ? second : null) ?? args.project;
      return runServerCommand({
        port: args.port ?? undefined,
        root: rootArg,
      });
    }
    case "skills": {
      const actions = new Set(["list", "info", "enable", "disable"]);
      let action = args.action ?? "list";
      let skillId = args.id;
      let proj = args.project ?? ".";
      const rest = args.positionals.slice(1);
      if (rest.length > 0 && actions.has(rest[0])) {
        action = rest[0];
        if (rest[1] !== undefined && skillId === null && !isProjectPath(rest[1])) {
          skillId = rest[1];
        }
        const maybeProject = rest.find((t) => isProjectPath(t));
        if (maybeProject !== undefined) proj = maybeProject;
      } else if (rest.length > 0) {
        proj = rest[0];
        if (!skillId && action === "info" && rest[1] !== undefined) skillId = rest[1];
      }
      return runSkills(proj, action, skillId);
    }
    case "mcp": {
      const serverName = second ?? "security";
      const rootArg = args.root ?? args.project ?? ".";
      return runMcp(serverName, rootArg);
    }
    default:
      console.error("commande inconnue : " + command);
      return 2;
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exitCode = await main();
}
