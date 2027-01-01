// Bannière Sayrhazi — ASCII pur.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ART = [
  "  ____                   _                 _",
  " / ___|  __ _ _   _ _ __| |__   __ _ ____ (_)",
  " \\___ \\ / _` | | | | '__| |__   __ _ ____ (_)",
  "  ___) | (_| |_| | |  | | | | (_| |/ /__| |",
  " |____/ \\__,_|\\__,_|\\__,_|\\__,_|\\__,_/_____|_|",
  "              |___/  v{version} - {command}",
].join("\n");

const BLUE = "\x1b[38;2;38;156;216m";
const RESET = "\x1b[0m";

export function banner(
  coreRoot: string,
  command: string = "info sayrhazi",
  color: boolean = false,
): string {
  let version = "?";
  const versionPath = join(coreRoot, "VERSION");
  if (existsSync(versionPath)) {
    try {
      version = readFileSync(versionPath, "utf-8").trim();
    } catch {
      version = "?";
    }
  }
  const text = ART.replace("{version}", version).replace("{command}", command);
  return color ? `${BLUE}${text}${RESET}` : text;
}
