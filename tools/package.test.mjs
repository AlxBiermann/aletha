import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROOT, run } from "./lib/sh.mjs";
import { BIN, FILES, PACKAGE, main, manifest, writePackage } from "./package.mjs";

const VERSION = JSON.parse(readFileSync(join(ROOT, "packages/cli/package.json"), "utf8")).version;
const SOURCES_BIN = join(ROOT, "packages/cli/src/bin.ts");
const TEMPLATE = join(ROOT, "packages/cli/src/verify-skill/template");
const BUILD_MS = 120_000;

const dirs = [];

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * The environment of an `npm` child: no setting pnpm passed on, no user or global npmrc (an empty
 * file stands in for each; npm refuses one file for both), a cache of its own, no network.
 */
function npmEnv(cache) {
  const own = Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key));
  const config = tempDir("aletha-package-npmrc-");
  for (const name of ["user", "global"]) writeFileSync(join(config, name), "");
  return {
    ...Object.fromEntries(own),
    npm_config_userconfig: join(config, "user"),
    npm_config_globalconfig: join(config, "global"),
    npm_config_cache: cache,
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
  };
}

function npm(args, cwd, cache) {
  const result = run("npm", args, { cwd, env: npmEnv(cache), replaceEnv: true });
  expect(result.code, `npm ${args.join(" ")}\n${result.out}`).toBe(0);
  return result.stdout;
}

/** The files `npm pack` puts into the tarball of the package folder `dir`, sorted. */
function packed(dir) {
  const cache = tempDir("aletha-package-cache-");
  const [report] = JSON.parse(npm(["pack", dir, "--dry-run", "--json"], tempDir("p-"), cache));
  return report.files.map(({ path }) => path).sort();
}

/** Every entry under `dir` but `.git`, sorted: files with their text, links with their target. */
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => ({ entry, path: join(entry.parentPath, entry.name).slice(dir.length + 1) }))
    .filter(({ path }) => path !== ".git" && !path.startsWith(`.git/`))
    .map(({ entry, path }) => {
      if (entry.isSymbolicLink()) return `${path} -> ${readlinkSync(join(dir, path))}`;
      if (entry.isDirectory()) return `${path}/`;
      return `${path}\n${readFileSync(join(dir, path), "utf8")}`;
    })
    .sort();
}

/** A git repository with a bare `package.json`, in which `aletha` (`cli`) runs verify new and init. */
function scaffold(cli) {
  const repo = tempDir("aletha-package-repo-");
  writeFileSync(join(repo, "package.json"), '{ "name": "app", "private": true }\n');
  expect(run("git", ["init", "-q"], { cwd: repo }).code).toBe(0);
  const steps = [
    ["verify", "new", "demo"],
    ["init", "--repo", "owner/app", "--harness", "claude", "--cli", "aletha"],
  ];
  for (const args of steps) {
    const result = run(cli[0], [...cli.slice(1), ...args], { cwd: repo });
    expect(result.code, result.out).toBe(0);
  }
  return snapshot(repo);
}

/**
 * A repo at a temp root that `writePackage` packs: this repo's `node_modules`, template, docs and
 * CLI manifest, and `packages/cli/src/bin.ts` with the source `bin`.
 */
function fakeRepo(bin) {
  const root = tempDir("aletha-package-fake-");
  symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"));
  writeFileSync(join(root, "tsconfig.json"), '{ "compilerOptions": { "module": "NodeNext" } }\n');
  for (const file of ["README.md", "LICENSE", "NOTICE", "packages/cli/package.json"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), readFileSync(join(ROOT, file)));
  }
  mkdirSync(join(root, "packages/cli/src"), { recursive: true });
  writeFileSync(join(root, "packages/cli/src/bin.ts"), bin);
  writeFileSync(join(root, "packages/cli/tsconfig.json"), '{ "extends": "../../tsconfig.json" }\n');
  return root;
}

describe("the package's contents", () => {
  it(
    "holds exactly the bundle, template/, package.json and the docs, and no dependency",
    { timeout: BUILD_MS },
    () => {
      const out = tempDir("aletha-package-out-");
      const result = writePackage(out);
      expect(result).toEqual({ dir: join(out, PACKAGE), version: VERSION });
      const files = packed(result.dir);
      const template = readdirSync(TEMPLATE, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
        .map((entry) => join("template", relative(TEMPLATE, join(entry.parentPath, entry.name))));
      expect(template.length).toBeGreaterThan(5);
      expect(files).toEqual(
        [...template, "LICENSE", "NOTICE", "README.md", BIN, "package.json"].sort(),
      );
      const json = JSON.parse(readFileSync(join(result.dir, "package.json"), "utf8"));
      expect(json).toEqual(manifest(VERSION));
      expect(json).toMatchObject({
        name: "aletha",
        bin: { aletha: "aletha.mjs" },
        type: "module",
        engines: { node: ">=24" },
        license: "Apache-2.0",
        files: ["aletha.mjs", "template", "README.md", "LICENSE", "NOTICE"],
      });
      expect(FILES).toEqual(json.files);
      const keys = Object.keys(json);
      expect(keys.filter((key) => /dependencies$/i.test(key))).toEqual([]);
      expect(readFileSync(join(result.dir, BIN), "utf8").split("\n")[0]).toBe(
        "#!/usr/bin/env node",
      );
      expect(readFileSync(join(result.dir, "LICENSE"))).toEqual(
        readFileSync(join(ROOT, "LICENSE")),
      );
    },
  );

  it(
    "refuses a bundle that loads a module other than a Node builtin, as promote does, and writes nothing",
    { timeout: BUILD_MS },
    () => {
      const root = fakeRepo("export const load = (x: string): Promise<unknown> => import(x);\n");
      const out = tempDir("aletha-package-out-");
      const result = writePackage(out, root);
      expect(result.error).toMatch(
        /^packages\/cli\/src\/bin\.ts: the bundle loads code from outside itself: import\(<expression>\) on line \d+$/,
      );
      expect(existsSync(join(out, PACKAGE))).toBe(false);
    },
  );

  it("refuses an existing package folder and a call without --out", () => {
    const out = tempDir("aletha-package-out-");
    mkdirSync(join(out, PACKAGE));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main(["--out", out])).toBe(1);
    expect(main([])).toBe(1);
    expect(error.mock.calls.map(([line]) => line)).toEqual([
      `package: ${join(out, PACKAGE)} exists; remove it or choose another --out`,
      "package: usage: node tools/package.mjs --out <dir>",
    ]);
    expect(readdirSync(join(out, PACKAGE))).toEqual([]);
  });
});

describe("the installed package", () => {
  it(
    "runs from the tarball installed offline and writes what the sources write",
    { timeout: BUILD_MS },
    () => {
      const out = tempDir("aletha-package-out-");
      const { dir } = writePackage(out);
      const cache = tempDir("aletha-package-cache-");
      const [{ filename }] = JSON.parse(npm(["pack", dir, "--json"], out, cache));
      const project = tempDir("aletha-package-project-");
      writeFileSync(join(project, "package.json"), '{ "name": "probe", "private": true }\n');
      npm(["install", "--offline", "--no-audit", "--no-fund", join(out, filename)], project, cache);
      const installed = join(project, "node_modules/.bin/aletha");
      expect(run(installed, ["--version"])).toMatchObject({ code: 0, stdout: `${VERSION}\n` });
      const fromPackage = scaffold([installed]);
      expect(fromPackage).toContain(".agents/skills/verify-demo/drivers/");
      const generator = readFileSync(join(TEMPLATE, "create-verification-skill/SKILL.md"), "utf8");
      expect(fromPackage).toContain(
        `.agents/skills/create-verification-skill/SKILL.md\n${generator}`,
      );
      expect(fromPackage).toEqual(scaffold([process.execPath, SOURCES_BIN]));
    },
  );
});
