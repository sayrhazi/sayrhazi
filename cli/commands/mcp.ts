// CLI mcp — sert les serveurs MCP de Sayrhazi en stdio.
// Le flux stdio est hérité tel quel : aucune écriture parasite.
import { main as securityMain } from "../../runtimes/opencode/mcp/security.js";

export async function runMcp(
  serverName: string,
  rootArg: string,
  errLog: (line: string) => void = (line) => console.error(line),
): Promise<number> {
  if (serverName !== "security") {
    errLog(`ERREUR : serveur MCP inconnu : ${serverName}`);
    return 2;
  }
  return securityMain(["--root", rootArg]);
}
