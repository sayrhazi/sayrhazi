// Registre de skills : validation, résolution, édition de configuration.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  editSkillList,
  loadCatalog,
  resolveSkills,
  setSkillMode,
  validateSkill,
} from "../../engine/skills/registry.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("validateSkill : id, domaine, agents, activation", () => {
  const errors = validateSkill({
    id: "Pas_Valide",
    name: "",
    domain: "inconnu",
    agents: ["inconnu"],
    activation: "auto",
    bonus: 1,
  });
  assert.ok(errors.some((e) => e.includes("invalide")));
  assert.ok(errors.some((e) => e.includes("domaine") || e.includes("domain")));
  assert.ok(errors.some((e) => e.includes("agent")));
  assert.ok(errors.some((e) => e.includes("activation")));
  assert.ok(errors.some((e) => e.includes("inattendu")));
});

test("loadCatalog sur le noyau : skills réelles chargées", () => {
  const [catalog, notes] = loadCatalog(join(REPO, "core", "skills"));
  assert.ok(Object.keys(catalog).length > 0, notes.join(" | "));
  assert.ok("dashboard-ui" in catalog);
  assert.ok(typeof catalog["dashboard-ui"].lines === "number");
});

test("resolveSkills : mode off, disabled absolu, inconnue signalée", () => {
  const catalog = {
    a: { id: "a", domain: "design", agents: ["build-front"], requires: [], conflicts: [] },
    b: { id: "b", domain: "design", agents: ["build-front"], requires: ["a"], conflicts: [] },
  } as any;
  const [off] = resolveSkills(catalog, { mode: "off" }, ["a"], "build-front");
  assert.deepEqual(off, []);

  const [active, notes] = resolveSkills(
    catalog,
    { mode: "manuel", disabled: ["a"] },
    ["b"],
    "build-front",
  );
 // `disabled` est absolu pour la skill désactivée (jamais réintroduite
 // via requires), mais la dépendante reste active avec un conflit signalé.
  assert.deepEqual(active.map((s) => s.id), ["b"]);
  assert.ok(notes.some((n) => n.includes("desactivee")), notes.join(" | "));

  const [unknownActive, unknownNotes] = resolveSkills(
    catalog,
    { mode: "manuel" },
    ["inexistante"],
    "build-front",
  );
  assert.deepEqual(unknownActive, []);
  assert.ok(unknownNotes.some((n) => n.includes("inconnue")), unknownNotes.join(" | "));
});

test("editSkillList et setSkillMode sur le texte de configuration", () => {
  const base = "project:\n  name: X\n";
  const [enabled, err1] = editSkillList(base, "enabled", "dashboard-ui", true);
  assert.equal(err1, null);
  assert.match(enabled, /skills:\n  mode: manuel\n  enabled: \[dashboard-ui\]/);
 // Idempotent : déjà présent -> texte inchangé.
  const [again, err2] = editSkillList(enabled, "enabled", "dashboard-ui", true);
  assert.equal(err2, null);
  assert.equal(again, enabled);

  const [withMode, err3] = setSkillMode(enabled, "manuel");
  assert.equal(err3, null);
  assert.match(withMode, /mode: manuel/);

  const [badId] = editSkillList(base, "enabled", "Pas_Valide", true);
  assert.equal(badId, base);
});
