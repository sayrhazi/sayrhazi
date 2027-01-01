// CLI skills — catalogue, résolution et activation du projet courant.
//
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  asList,
  configFromText,
  editSkillList,
  loadCatalog,
  planSkills,
  projectTypeFromText,
  setSkillMode,
  suggestedSkills,
  summaryLines,
} from "../../engine/skills/registry.js";
import { skillsDir } from "../../engine/paths.js";

export type SkillsAction = "list" | "info" | "enable" | "disable";

export function runSkills(
  projectArg: string,
  action: string,
  skillId: string | null,
  log: (line: string) => void = (line) => console.log(line),
): number {
  const root = resolve(projectArg);
  const opencode = join(root, ".opencode");
  const [catalog, notes] = loadCatalog(skillsDir(root));
  const cfgPath = join(opencode, "sayrhazi.yaml");
  const cfgText = existsSync(cfgPath) ? readFileSync(cfgPath, "utf-8") : "";
  const planFile = join(opencode, "resume", "plan.txt");
  const planIds = existsSync(planFile)
    ? planSkills(readFileSync(planFile, "utf-8"))
    : [];

  log(`Skills Sayrhazi - projet : ${root}`);
  for (const note of notes) log(`  ${note}`);

  if (action === "list") {
    if (Object.keys(catalog).length === 0) {
      log("  aucune skill dans .opencode/skills/");
    }
    for (const id of Object.keys(catalog).sort()) {
      const s = catalog[id];
      const agents = asList(s["agents"]).join(", ");
      log(
        `  ${id} [${String(s["domain"] ?? "")}] -> ${agents} ` +
          `(${String(s["lines"] ?? 0)}/${String(s["budget_lines"] ?? "-")} lignes)`,
      );
    }
    for (const line of summaryLines(catalog, configFromText(cfgText), planIds)) {
      log(line);
    }
    const ptype = projectTypeFromText(cfgText);
    const suggested = suggestedSkills(ptype, catalog);
    if (suggested.length > 0) {
      log(
        `  suggestion (project.type=${String(ptype)}, jamais chargee automatiquement) : ${suggested.join(", ")}`,
      );
    }
    return 0;
  }

  if (action === "info") {
    if (!skillId || !(skillId in catalog)) {
      log(`  skill inconnue : ${String(skillId)}`);
      return 1;
    }
    const s = catalog[skillId];
    for (const field of ["id", "name", "domain", "description", "activation", "budget_lines"]) {
      if (field in s) log(`  ${field}: ${String(s[field])}`);
    }
    log(`  agents: ${asList(s["agents"]).join(", ")}`);
    log(`  requires: ${asList(s["requires"]).join(", ") || "-"}`);
    log(`  conflicts: ${asList(s["conflicts"]).join(", ") || "-"}`);
    log(`  instructions: ${String(s["instructions"] ?? "")}`);
    return 0;
  }

  if (action !== "enable" && action !== "disable") {
    log(`  action inconnue : ${action} (list|info|enable|disable)`);
    return 1;
  }
  if (!existsSync(cfgPath)) {
    log("  sayrhazi.yaml absent : rien a modifier");
    return 1;
  }
  if (!skillId) {
    log(`  --id requis pour ${action}`);
    return 1;
  }
  const key = action === "enable" ? "enabled" : "disabled";
  let text = cfgText;
  let err: string | null;
  [text, err] = editSkillList(text, key, skillId, true);
  if (err) {
    log(`  ${err}`);
    return 1;
  }
  const other = key === "enabled" ? "disabled" : "enabled";
  [text, err] = editSkillList(text, other, skillId, false);
  if (err) {
    log(`  ${err}`);
    return 1;
  }
  if (action === "enable") {
    [text, err] = setSkillMode(text, "manuel");
    if (err) {
      log(`  ${err}`);
      return 1;
    }
  }
  if (text === cfgText) {
    log(`  ${skillId} deja ${key}`);
    return 0;
  }
  writeFileSync(cfgPath, text, "utf-8");
  log(`  ${skillId} : ${key}`);
  return 0;
}
