// Socle Sayrhazi : parseur YAML minimal + validation JSON-Schema.
// Port TypeScript fidèle de .
// Couvre le sous-ensemble utilisé par sayrhazi.yaml : mappings imbriqués
// (2 espaces), scalaires, listes flow `[a, b]`, commentaires, chaînes quotées.
import { readFileSync } from "node:fs";
import { join } from "node:path";

function stripComment(line: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === "#" && out.length > 0 && (out[out.length - 1] === " " || out[out.length - 1] === "\t")) {
      break;
    } else {
      out += ch;
    }
  }
  return out.trimEnd();
}

function scalar(raw: string): unknown {
  const s = raw.trim();
  if (s.length >= 2 && s[0] === s[s.length - 1] && (s[0] === "'" || s[0] === '"')) {
    return s.slice(1, -1);
  }
  const low = s.toLowerCase();
  if (low === "null" || low === "~") return null;
  if (low === "true") return true;
  if (low === "false") return false;
  if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10);
  if (/^-?\d+\.\d+$/.test(s)) return Number.parseFloat(s);
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    return inner ? inner.split(",").map((p) => scalar(p)) : [];
  }
  return s;
}

export type SimpleYamlData = Record<string, unknown>;

export function parseSimpleYaml(text: string): [SimpleYamlData | null, string | null] {
  const root: SimpleYamlData = {};
  const stack: Array<[number, SimpleYamlData]> = [[-1, root]];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const lineno = n + 1;
    const raw = lines[n];
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const line = stripComment(raw);
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    if (raw.slice(0, indent).includes("\t")) {
      return [null, `ligne ${lineno} : tabulations interdites (espaces uniquement)`];
    }
    if (indent % 2) {
      return [null, `ligne ${lineno} : indentation impaire (${indent} espaces)`];
    }
    const content = line.trim();
    if (!content.includes(":") && !content.startsWith("- ")) {
      return [null, `ligne ${lineno} : attendu \`cle: valeur\` (listes \`- \` non supportees)`];
    }
    if (content.startsWith("- ")) {
      return [null, `ligne ${lineno} : listes \`- \` non supportees (utiliser \`[a, b]\`)`];
    }
    const colon = content.indexOf(":");
    const key = content.slice(0, colon).trim();
    if (!key || key.includes(" ")) {
      return [null, `ligne ${lineno} : cle invalide \`${key}\``];
    }
    const value = content.slice(colon + 1).trim();
    if (value.startsWith("|") || value.startsWith(">")) {
      return [null, `ligne ${lineno} : blocs multiligne non supportes`];
    }
    while (stack.length > 0 && indent <= stack[stack.length - 1][0]) stack.pop();
    const parent = stack[stack.length - 1][1];
    if (key in parent) {
      return [null, `ligne ${lineno} : cle dupliquee \`${key}\``];
    }
    if (value === "") {
      const child: SimpleYamlData = {};
      parent[key] = child;
      stack.push([indent, child]);
    } else {
      parent[key] = scalar(value);
    }
  }
  return [root, null];
}

function typeOk(value: unknown, want: string): boolean {
  switch (want) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number";
    case "array":
      return Array.isArray(value);
    case "object":
      return !!value && typeof value === "object" && !Array.isArray(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "string") return `'${value}'`;
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return `{${entries.map(([k, v]) => `'${k}': ${pyRepr(v)}`).join(", ")}}`;
  }
  return String(value);
}

export function validateAgainstSchema(
  data: unknown,
  schema: Record<string, unknown>,
  path = "$",
): string[] {
  const errors: string[] = [];
  const want = schema["type"];
  if (want !== undefined && want !== null) {
    const wants = Array.isArray(want) ? (want as string[]) : [want as string];
    if (!wants.some((w) => typeOk(data, w))) {
      return [`${path} : type attendu ${pyRepr(wants)}, valeur ${pyRepr(data)}`];
    }
  }
  if ("const" in schema && data !== schema["const"]) {
    errors.push(`${path} : doit valoir ${pyRepr(schema["const"])}`);
  }
  if ("enum" in schema && !(schema["enum"] as unknown[]).includes(data)) {
    errors.push(`${path} : ${pyRepr(data)} non autorise (attendu : ${pyRepr(schema["enum"])})`);
  }
  if (
    "minLength" in schema &&
    typeof data === "string" &&
    data.length < Number(schema["minLength"])
  ) {
    errors.push(`${path} : trop court (min ${String(schema["minLength"])})`);
  }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>;
    for (const key of (schema["required"] as string[] | undefined) ?? []) {
      if (!(key in rec)) errors.push(`${path} : cle requise manquante \`${key}\``);
    }
    const props = (schema["properties"] ?? {}) as Record<string, Record<string, unknown>>;
    for (const [key, value] of Object.entries(rec)) {
      if (key in props) {
        errors.push(...validateAgainstSchema(value, props[key], `${path}.${key}`));
      } else if (schema["additionalProperties"] === false) {
        errors.push(`${path} : cle inattendue \`${key}\``);
      }
    }
  }
  if (Array.isArray(data) && "items" in schema) {
    data.forEach((value, i) => {
      errors.push(
        ...validateAgainstSchema(
          value,
          schema["items"] as Record<string, unknown>,
          `${path}[${i}]`,
        ),
      );
    });
  }
  const notRule = schema["not"];
  if (
    notRule &&
    typeof notRule === "object" &&
    "const" in (notRule as Record<string, unknown>) &&
    data === (notRule as Record<string, unknown>)["const"]
  ) {
    errors.push(`${path} : valeur interdite ${pyRepr(data)}`);
  }
  return errors;
}

export function loadSchema(
  coreRoot: string,
): [Record<string, unknown> | null, string | null] {
  const path = join(coreRoot, "core", "schemas", "config.schema.json");
  try {
    return [JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>, null];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [null, `schema illisible : ${String(err)}`];
    }
    return [null, `schema JSON invalide : ${err instanceof Error ? err.message : String(err)}`];
  }
}
