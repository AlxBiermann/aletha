import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInstalled } from "@aletha/core";
import { verifier as angular } from "@aletha/verify-angular";
import { verifier as electron } from "@aletha/verify-electron";
import { verifier as next } from "@aletha/verify-next";
import { verifier as spring } from "@aletha/verify-spring";
import { afterEach, describe, expect, it } from "vitest";
import { GENERATOR_FILES, runCli } from "../testing/index.ts";
import { GENERATOR, installSkill } from "./install.ts";

const TEMPLATE = join(import.meta.dirname, "template/create-verification-skill");
const TARGET = ".agents/skills/create-verification-skill";
/** The packages' own texts, not the registry under test. */
const PACKAGES = new Map(
  [angular, electron, next, spring].map(({ id, reference }) => [
    `${TARGET}/references/${id}.md`,
    reference,
  ]),
);
const POM = "<project/>\n";
const MIXED = {
  "angular.json": "{}\n",
  "package.json": `${JSON.stringify({ dependencies: { "@angular/core": "22.3.2", electron: "40.0.0" } })}\n`,
  "package-lock.json": "{}\n",
  "pom.xml": POM,
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function root(files: Readonly<Record<string, string>> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-install-spring-"));
  temps.push(dir);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return dir;
}

function aletha(cwd: string, ...args: string[]): string {
  const { status, output } = runCli(args, { cwd });
  expect(status, output).toBe(0);
  return output;
}

/** The generator's files below `dir`, sorted, each with its bytes. */
function generator(dir: string): [string, Buffer][] {
  return readdirSync(join(dir, TARGET), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => [path.slice(dir.length + 1), readFileSync(path)]);
}

describe("Spring native and mixed installs", () => {
  const expected = GENERATOR_FILES.map((path): [string, Buffer] => {
    const text = PACKAGES.get(path);
    const bytes =
      text === undefined
        ? readFileSync(join(TEMPLATE, path.slice(TARGET.length + 1)))
        : Buffer.from(text, "utf8");
    return [path, bytes];
  });

  it.each([
    ["a native Maven root", { "pom.xml": POM }, "none (no package.json)", "maven (pom.xml)"],
    [
      "a mixed Angular, Electron and Maven root",
      MIXED,
      "electron, angular (dependency electron, dependency @angular/core)",
      "maven (pom.xml)",
    ],
  ])("gives %s every reference by install and init alike", (_, files, stack, tools) => {
    expect(GENERATOR_FILES).toContain(`${TARGET}/references/spring.md`);
    expect(existsSync(join(TEMPLATE, "references/spring.md"))).toBe(false);
    const installed = root(files);
    aletha(installed, "verify", "install");
    expect(generator(installed)).toEqual(expected);

    // The detection names no Spring: it is what the root showed before.
    const fresh = root(files);
    const facts = [`stack: ${stack}\n`, `build tools: ${tools}\n`];
    for (const fact of facts) expect(aletha(fresh, "init", "detect")).toContain(fact);
    const out = aletha(fresh, "init", "--repo", "acme/shop", "--cli", "npx aletha");
    for (const fact of facts) expect(out).toContain(fact);
    expect(generator(fresh)).toEqual(expected);
    const manifest = readInstalled(readFileSync(join(fresh, ".aletha/installed.json"), "utf8"));
    for (const [path, bytes] of expected) {
      const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      expect(manifest.files[path], path).toEqual({ written: hash, rendered: hash });
    }
    aletha(fresh, "update", "--check");
  });
});

describe("Spring install refusals", () => {
  const four = [angular, electron, next, spring];

  it("refuses the whole install for a second Spring entry", () => {
    const dir = root(MIXED);
    expect(installSkill(dir, GENERATOR, { verifiers: [...four, spring] })).toEqual({
      ok: false,
      refusal: "verifier spring is listed twice; nothing written",
    });
    expect(readdirSync(dir).sort()).toEqual(Object.keys(MIXED).sort());
  });

  it("refuses the whole install for a template that holds references/spring.md", () => {
    const template = root();
    cpSync(TEMPLATE, template, { recursive: true });
    mkdirSync(join(template, "references"), { recursive: true });
    writeFileSync(join(template, "references/spring.md"), spring.reference);
    const dir = root(MIXED);
    expect(installSkill(dir, GENERATOR, { template })).toEqual({
      ok: false,
      refusal:
        "verifier spring: references/spring.md is also a file of the generator template; nothing written",
    });
    expect(readdirSync(dir).sort()).toEqual(Object.keys(MIXED).sort());
  });
});
