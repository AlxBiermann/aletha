import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseSarifResults } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const AST_GREP = resolve(import.meta.dirname, "../../../../node_modules/.bin/ast-grep");
/** One comment and one suppression, both counted wherever a file is judged. */
const GENERATED = "<?php\n// Written by the framework.\nsleep(1); // ast-grep-ignore\n";
const FILES = ["var/cache/dev/App_Kernel.php", "config/reference.php", "src/Kernel.php"];
const JUDGED_ANYWAY = ["config/bundles.php", "src/var/Own.php", "var/tool.py"];

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The files with findings after `aletha rules` on a root with this `composer.json`. */
function judged(composer: string | null): string[] {
  const root = mkdtempSync(join(tmpdir(), "aletha-rules-symfony-"));
  temps.push(root);
  const files = [...FILES, ...JUDGED_ANYWAY].map((path): [string, string] => [
    path,
    path.endsWith(".py") ? "# a comment\n" : GENERATED,
  ]);
  if (composer !== null) files.push(["composer.json", composer]);
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const run = runCli(["rules", "--out", "rules.sarif", "--ast-grep", AST_GREP], { cwd: root });
  expect(run.status, run.output).toBe(0);
  const log: unknown = JSON.parse(readFileSync(join(root, "rules.sarif"), "utf8"));
  return [...new Set(parseSarifResults(log).map(({ filePath }) => filePath))].sort();
}

const manifest = (key: string) => JSON.stringify({ [key]: { "symfony/framework-bundle": "^8.2" } });

describe("aletha rules on a Symfony app", () => {
  it("skips the PHP below var/ and config/reference.php, and judges the same code elsewhere", () => {
    expect(judged(manifest("require"))).toEqual([...JUDGED_ANYWAY, "src/Kernel.php"].sort());
  });

  it.each([
    ["no Symfony", "{}"],
    ["the bundle as a conflict only", manifest("conflict")],
    ["no composer.json", null],
    ["a composer.json that is no JSON", '{ "require": { "symfony/framework-bundle"'],
  ])("judges both on a root with %s", (_, composer) => {
    expect(judged(composer)).toEqual([...JUDGED_ANYWAY, ...FILES].sort());
  });
});
