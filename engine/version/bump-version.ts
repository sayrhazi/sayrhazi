// Bump version Sayrhazi — aligne tous les porteurs de version.
// Port TypeScript fidèle de , adapté à Yarn :
// cibles VERSION, package.json, template sayrhazi.yaml, bannière
// README.md (+ pyproject.toml/package-lock.json s'ils existent encore
// pendant la transition ; yarn.lock ne contient pas le paquet racine).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const VERSION_RE = /^## (\d+\.\d+\.\d+)(?:\s+-.*)?$/m;

export function topVersion(changelog: string): string | null {
  const m = changelog.replace(/^\uFEFF/, "").match(VERSION_RE);
  return m ? m[1] : null;
}

function replaceOnce(text: string, pattern: RegExp, repl: string, path: string): string {
  if (!pattern.test(text)) throw new Error(`motif introuvable une fois dans ${path}`);
  return text.replace(pattern, repl);
}

function grab(path: string, pattern: RegExp): string | null {
  try {
    const m = readFileSync(path, "utf-8").match(pattern);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "string") return `'${value}'`;
  return String(value);
}

/** Écrit `version` dans tous les porteurs. Retourne les fichiers modifiés. */
export function applyVersion(rootDir: string, version: string): string[] {
  const changed: string[] = [];
  const writeIfChanged = (path: string, next: string, current: string) => {
    if (next !== current) {
      writeFileSync(path, next, "utf-8");
      changed.push(relative(rootDir, path).split("\\").join("/"));
    }
  };

 // VERSION
  {
    const p = join(rootDir, "VERSION");
    writeIfChanged(p, version + "\n", readFileSync(p, "utf-8"));
  }
 // pyproject.toml (encore présent pendant la transition, retiré à la bascule)
  {
    const p = join(rootDir, "pyproject.toml");
    if (existsSync(p)) {
      const text = readFileSync(p, "utf-8");
      writeIfChanged(
        p,
        replaceOnce(text, /^version\s*=\s*"\d+\.\d+\.\d+"$/m, `version = "${version}"`, "pyproject.toml"),
        text,
      );
    }
  }
 // package.json
  {
    const p = join(rootDir, "package.json");
    const text = readFileSync(p, "utf-8");
    writeIfChanged(
      p,
      replaceOnce(text, /"version":\s*"\d+\.\d+\.\d+"/, `"version": "${version}"`, "package.json"),
      text,
    );
  }
 // package-lock.json (encore présent pendant la transition)
  {
    const p = join(rootDir, "package-lock.json");
    if (existsSync(p)) {
      const text = readFileSync(p, "utf-8");
      writeIfChanged(
        p,
        replaceOnce(text, /^\s*"version"\s*:\s*"\d+\.\d+\.\d+"/m, `  "version": "${version}"`, "package-lock.json"),
        text,
      );
    }
  }
 // yarn.lock : aucune entrée pour le paquet racine (v1) — rien à aligner.
 // Template sayrhazi.yaml
  {
    const p = join(rootDir, "runtimes", "opencode", "templates", "sayrhazi.yaml");
    const text = readFileSync(p, "utf-8");
    const next = replaceOnce(
      text,
      /^(\s*version:\s*)"\d+\.\d+\.\d+"/m,
      `$1"${version}"`,
      "sayrhazi.yaml",
    );
    writeIfChanged(p, next, text);
  }
 // Bannière README.md (largeur de boîte conservée)
  {
    const p = join(rootDir, "README.md");
    const original = readFileSync(p, "utf-8");
    const lines = original.split(/(?<=\n)/);
    let replaced = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = line.match(/v\d+\.\d+\.\d+ - sayrhazi/);
      if (!m || m.index === undefined) continue;
      const newline = line.endsWith("\n") ? "\n" : "";
      const body = line.replace(/\n$/, "");
      let newBody =
        body.slice(0, m.index) + `v${version} - sayrhazi` + body.slice(m.index + m[0].length);
      if (newBody.length !== body.length && newBody.endsWith("║")) {
        const pad = body.length - newBody.length;
        newBody = newBody.slice(0, -1) + (" ".repeat(Math.max(0, pad)) + "║");
      }
      lines[i] = newBody + newline;
      replaced = true;
      break;
    }
    if (!replaced) throw new Error("bannière version introuvable dans README.md");
    writeIfChanged(p, lines.join(""), original);
  }
  return changed;
}

/** Retourne les dérives `fichier: trouvé au lieu de attendu` (vide si aligné). */
export function checkAlignment(rootDir: string): string[] {
  const changelog = readFileSync(join(rootDir, "CHANGELOG.md"), "utf-8");
  const version = topVersion(changelog);
  if (!version) return ["CHANGELOG.md: aucune section `## X.Y.Z` en tête"];
  const checks: Array<[string, string | null]> = [
    ["VERSION", readFileSync(join(rootDir, "VERSION"), "utf-8").trim()],
    ["package.json", grab(join(rootDir, "package.json"), /"version":\s*"(\d+\.\d+\.\d+)"/)],
    [
      "sayrhazi.yaml",
      grab(
        join(rootDir, "runtimes", "opencode", "templates", "sayrhazi.yaml"),
        /^\s*version:\s*"(\d+\.\d+\.\d+)"/m,
      ),
    ],
    ["README.md", grab(join(rootDir, "README.md"), /v(\d+\.\d+\.\d+) - sayrhazi/)],
  ];
  if (existsSync(join(rootDir, "pyproject.toml"))) {
    checks.push([
      "pyproject.toml",
      grab(join(rootDir, "pyproject.toml"), /^version\s*=\s*"(\d+\.\d+\.\d+)"/m),
    ]);
  }
  if (existsSync(join(rootDir, "package-lock.json"))) {
    checks.push([
      "package-lock.json",
      grab(join(rootDir, "package-lock.json"), /^\s*"version"\s*:\s*"(\d+\.\d+\.\d+)"/m),
    ]);
  }
  const drifts: string[] = [];
  for (const [name, found] of checks) {
    if (found !== version) {
      drifts.push(`${name}: ${pyRepr(found)} au lieu de ${pyRepr(version)}`);
    }
  }
  return drifts;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      check: { type: "boolean", default: false },
      root: { type: "string", default: "." },
    },
  });
  const rootDir = resolveRoot(String(values.root ?? "."));

  if (values.check) {
    const drifts = checkAlignment(rootDir);
    for (const drift of drifts) console.log("DÉRIVE : " + drift);
    if (drifts.length > 0) {
      console.log(`${drifts.length} fichier(s) désaligné(s).`);
      return 1;
    }
    console.log("versions alignées.");
    return 0;
  }

  let version: string | null = null;
  try {
    version = topVersion(readFileSync(join(rootDir, "CHANGELOG.md"), "utf-8"));
  } catch {
    version = null;
  }
  if (!version) {
    console.log("ERREUR : aucune section `## X.Y.Z` en tête de CHANGELOG.md.");
    return 2;
  }
  try {
    const changed = applyVersion(rootDir, version);
    if (changed.length > 0) {
      console.log(`version ${version} appliquée à : ` + changed.join(", "));
    } else {
      console.log(`version ${version} déjà alignée partout.`);
    }
  } catch (err) {
    console.log(`ERREUR : ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  return 0;
}

function resolveRoot(arg: string): string {
  return resolve(arg);
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exitCode = main();
}
