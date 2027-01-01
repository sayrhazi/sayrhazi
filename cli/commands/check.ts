// CLI check/tunda — délègue à engine/check/tunda.ts.
import { runTunda } from "../../engine/check/tunda.js";

export function runCheckCommand(
  projectArg: string,
  coreRoot: string,
  sub: string = "sayrhazi",
  log: (line: string) => void = (line) => console.log(line),
): number {
  const result = runTunda(projectArg, coreRoot, sub);
  for (const line of result.lines) log(line);
  return result.code;
}
