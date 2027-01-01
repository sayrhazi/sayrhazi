// Parseur YAML minimal + validation schéma (rÃ©fÃ©rence).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseSimpleYaml,
  validateAgainstSchema,
} from "../../engine/config/sayrhazi-config.js";

test("parse : imbrication, flow, scalaires, commentaires", () => {
  const [data, err] = parseSimpleYaml(
    [
      "# commentaire",
      "project:",
      "  name: MonProjet # inline",
      "  max: 42",
      "  ratio: 1.5",
      "  enabled: true",
      "  missing: null",
      "tags: [a, b, 3]",
      "quoted: \"x: y\"",
      "",
    ].join("\n"),
  );
  assert.equal(err, null);
  assert.deepEqual(data, {
    project: { name: "MonProjet", max: 42, ratio: 1.5, enabled: true, missing: null },
    tags: ["a", "b", 3],
    quoted: "x: y",
  });
});

test("parse : erreurs structurelles", () => {
  assert.match(parseSimpleYaml("a:\n\tb: 1\n")[1] ?? "", /tabulations/);
  assert.match(parseSimpleYaml("a:\n   b: 1\n")[1] ?? "", /impaire/);
  assert.match(parseSimpleYaml("a: 1\na: 2\n")[1] ?? "", /dupliquee/);
  assert.match(parseSimpleYaml("a:\n  - item\n")[1] ?? "", /non supportees/);
  assert.match(parseSimpleYaml("a: |\n  texte\n")[1] ?? "", /multiligne/);
});

test("validateAgainstSchema : types, requis, enum, supplémentaires, items", () => {
  const schema = {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 2 },
      mode: { enum: ["a", "b"] },
      tags: { type: "array", items: { type: "string" } },
      exact: { const: "oui" },
      pas_interdit: { not: { const: "non" } },
    },
  };
  assert.deepEqual(validateAgainstSchema({ name: "ok", mode: "a" }, schema), []);
  const errors = validateAgainstSchema(
    { mode: "z", tags: [1], extra: 1, exact: "non", pas_interdit: "non" },
    schema,
  );
  assert.ok(errors.some((e) => e.includes("cle requise manquante `name`")), errors.join(" | "));
  assert.ok(errors.some((e) => e.includes("non autorise")), errors.join(" | "));
  assert.ok(errors.some((e) => e.includes("cle inattendue `extra`")), errors.join(" | "));
  assert.ok(errors.some((e) => e.includes("doit valoir")), errors.join(" | "));
  assert.ok(errors.some((e) => e.includes("valeur interdite")), errors.join(" | "));
});
