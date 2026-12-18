import { expect, test } from "bun:test";
import { isBuiltin } from "node:module";
import { dirname, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "../src");
const limited = new Set(["shared", "kernel", "pan", "mainview"]);
const tsconfig = JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } });
const typescript = new Bun.Transpiler({ loader: "ts", tsconfig });
const jsx = new Bun.Transpiler({ loader: "tsx", tsconfig });

function layer(file: string) {
  return file === "types.ts" ? "shared" : (file.split("/")[0] ?? "");
}

function forbidden(file: string, path: string) {
  const from = layer(file);
  if (!limited.has(from)) {
    return false;
  }
  if (/^pancb(?:\/|$)/u.test(path)) {
    return true;
  }
  if (
    (from === "shared" || from === "mainview") &&
    (isBuiltin(path) || /^(?:node:|bun(?:[:/]|$))/u.test(path))
  ) {
    return true;
  }
  const target = path.startsWith("src/")
    ? resolve(root, "..", path)
    : resolve(root, dirname(file), path);
  if (!path.startsWith(".") && !path.startsWith("/") && !path.startsWith("src/")) {
    return false;
  }
  const to = layer(relative(root, target).replace(/^types(?:\.js)?$/u, "types.ts"));
  return to !== from && to !== "shared";
}

async function violations(file: string) {
  const source = await Bun.file(resolve(root, file)).text();
  const scanner = file.endsWith("x") ? jsx : typescript;
  const runtime = scanner.scan(source).imports.map((item) => item.path);
  const types = source.matchAll(/\b(?:from\s*|import\s*\(\s*)["'](?<path>[^"']+)["']/gu);
  const imports = new Set([
    ...runtime,
    ...Array.from(types, (match) => match.groups?.["path"] ?? ""),
  ]);
  return [...imports]
    .filter((path) => forbidden(file, path))
    .map((path) => `${file} imports ${path}`);
}

test("browser modules and compute layers respect the shared boundary", async () => {
  const files = Array.from(new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,mjs,cts,cjs}").scanSync(root));
  expect(files).toContain("types.ts");
  const errors = await Promise.all(files.map(violations));
  expect(errors.flat()).toEqual([]);
});
