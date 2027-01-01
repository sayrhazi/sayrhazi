// CLI server — lance le serveur unifié Sayrhazi (dashboard local).
// Le serveur et ses assets vivent dans le noyau installé ; seul le
// projet cible est désigné par --root (défaut : remontée depuis cwd).
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { main as serverMain } from "../../runtimes/opencode/server/main.js";

export function findProjectRoot(start: string): string | null {
  let dir = resolve(start);
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, ".opencode", "sayrhazi.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export async function runServerCommand(
  opts: {
    port?: number;
    root?: string | null;
    cwd?: string;
    log?: (line: string) => void;
    errLog?: (line: string) => void;
  } = {},
): Promise<number> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const errLog = opts.errLog ?? ((line: string) => console.error(line));
  const cwd = opts.cwd ?? process.cwd();
  const root = opts.root ? resolve(opts.root) : findProjectRoot(cwd);
  if (root === null) {
    errLog("ERREUR : aucun projet Sayrhazi installe (.opencode/sayrhazi.yaml introuvable).");
    errLog("       Lancez d'abord 'sayrhazi <projet>' puis 'sayrhazi update'.");
    errLog("       Utilisez --root <chemin> pour specifier la racine manuellement.");
    return 2;
  }
  if (!existsSync(join(root, ".opencode", "sayrhazi.yaml"))) {
    errLog(`ERREUR : ${join(root, ".opencode", "sayrhazi.yaml")} absent.`);
    errLog("       Lancez d'abord 'sayrhazi <projet>' puis 'sayrhazi update'.");
    return 2;
  }
  void log;
  const code = await serverMain([
    "--port",
    String(opts.port ?? 8363),
    "--root",
    root,
  ]);
  process.exit(code);
}
