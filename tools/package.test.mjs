import {
  cpSync,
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
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../fixtures/git/scratch.ts";
import { ROOT, run } from "./lib/sh.mjs";
import {
  BIN,
  FILES,
  PACKAGE,
  PLUGIN_FILES,
  PLUGIN_MAIN,
  PLUGIN_PACKAGE,
  main,
  manifest,
  pluginManifest,
  writePackage,
} from "./package.mjs";

const VERSION = JSON.parse(readFileSync(join(ROOT, "packages/cli/package.json"), "utf8")).version;
const SOURCES_BIN = join(ROOT, "packages/cli/src/bin.ts");
const TEMPLATE = join(ROOT, "packages/cli/src/verify-skill/template");
const RULES = join(ROOT, "packages/cli/src/rules/ast-grep");
const RULES_FIXTURE = join(ROOT, "fixtures/rules/python");
const AST_GREP = join(ROOT, "node_modules/.bin/ast-grep");
const NODE_FIXTURES = join(ROOT, "fixtures/eslint-plugin/node");
const NODE_PRESET_CONFIG = "fixtures/eslint-plugin/node-preset.config.mjs";
/** A consumer's flat config, as `node-preset.config.mjs` but with the plugin imported by its name. */
const PLUGIN_CONSUMER = `import tseslint from "typescript-eslint";
import aletha from "eslint-plugin-aletha";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  aletha.configs.node,
];
`;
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
  initScratchGit({ cwd: repo, env: process.env, quiet: true });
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
 * A repo at a temp root that `writePackage` packs: this repo's `node_modules`, template, docs, CLI
 * and plugin manifests, and `packages/cli/src/bin.ts` with the source `bin`.
 */
function fakeRepo(bin) {
  const root = tempDir("aletha-package-fake-");
  symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"));
  writeFileSync(join(root, "tsconfig.json"), '{ "compilerOptions": { "module": "NodeNext" } }\n');
  const manifests = ["packages/cli/package.json", "packages/eslint-plugin/package.json"];
  for (const file of ["README.md", "LICENSE", "NOTICE", ...manifests]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), readFileSync(join(ROOT, file)));
  }
  mkdirSync(join(root, "packages/cli/src"), { recursive: true });
  writeFileSync(join(root, "packages/cli/src/bin.ts"), bin);
  writeFileSync(join(root, "packages/cli/tsconfig.json"), '{ "extends": "../../tsconfig.json" }\n');
  return root;
}

/** Every file under `dir` but dotfiles, as its path in the package below `folder`. */
function packageFiles(dir, folder) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => join(folder, relative(dir, join(entry.parentPath, entry.name))));
}

/** The tarball of the CLI package, installed offline into an empty project: its `aletha` bin. */
function installedBin() {
  const out = tempDir("aletha-package-out-");
  const [dir] = writePackage(out).dirs;
  const cache = tempDir("aletha-package-cache-");
  const [{ filename }] = JSON.parse(npm(["pack", dir, "--json"], out, cache));
  const project = tempDir("aletha-package-project-");
  writeFileSync(join(project, "package.json"), '{ "name": "probe", "private": true }\n');
  npm(["install", "--offline", "--no-audit", "--no-fund", join(out, filename)], project, cache);
  return join(project, "node_modules/.bin/aletha");
}

/**
 * The SARIF log `aletha rules` (`cli`) writes in a copy of the Python rules fixture, each run's
 * results sorted: ast-grep scans files in parallel, so their order varies from run to run.
 */
function rulesLog(cli) {
  const repo = tempDir("aletha-package-rules-");
  cpSync(RULES_FIXTURE, repo, { recursive: true });
  const args = ["rules", "--out", "rules.sarif", "--ast-grep", AST_GREP];
  const result = run(cli[0], [...cli.slice(1), ...args], { cwd: repo });
  expect(result.code, result.out).toBe(0);
  const log = JSON.parse(readFileSync(join(repo, "rules.sarif"), "utf8"));
  for (const sarifRun of log.runs) {
    sarifRun.results = sarifRun.results.map((r) => JSON.stringify(r)).sort();
  }
  return log;
}

describe("the package's contents", () => {
  it(
    "holds exactly the bundle, the terminal holder, template/, ast-grep/, package.json and the docs, and no dependency",
    { timeout: BUILD_MS },
    () => {
      const out = tempDir("aletha-package-out-");
      const result = writePackage(out);
      const dir = join(out, PACKAGE);
      expect(result).toEqual({ dirs: [dir, join(out, PLUGIN_PACKAGE)], version: VERSION });
      const files = packed(dir);
      const template = packageFiles(TEMPLATE, "template");
      expect(template.length).toBeGreaterThan(5);
      const rules = packageFiles(RULES, "ast-grep");
      expect(rules).toContain("ast-grep/sgconfig.yml");
      expect(rules).toContain("ast-grep/rules/python/no-comments.yml");
      expect(files).toEqual(
        [
          ...[...template, ...rules, "LICENSE", "NOTICE", "README.md"],
          ...[BIN, "tty-holder.mjs", "package.json"],
        ].sort(),
      );
      const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      expect(json).toEqual(manifest(VERSION));
      expect(json).toMatchObject({
        name: "aletha",
        bin: { aletha: "aletha.mjs" },
        type: "module",
        engines: { node: ">=24" },
        license: "Apache-2.0",
        files: [
          ...["aletha.mjs", "tty-holder.mjs", "template", "ast-grep"],
          ...["README.md", "LICENSE", "NOTICE"],
        ],
      });
      expect(FILES).toEqual(json.files);
      const keys = Object.keys(json);
      expect(keys.filter((key) => /dependencies$/i.test(key))).toEqual([]);
      expect(readFileSync(join(dir, BIN), "utf8").split("\n")[0]).toBe("#!/usr/bin/env node");
      expect(readFileSync(join(dir, "LICENSE"))).toEqual(readFileSync(join(ROOT, "LICENSE")));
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
      expect(existsSync(join(out, PLUGIN_PACKAGE))).toBe(false);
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
      const installed = installedBin();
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

  it(
    "runs the rules from the installed package and writes the log the sources write",
    { timeout: BUILD_MS },
    () => {
      const fromPackage = rulesLog([installedBin()]);
      expect(fromPackage.runs[0].results.join("\n")).toContain('"ruleId":"python/no-comments"');
      expect(fromPackage).toEqual(rulesLog([process.execPath, SOURCES_BIN]));
    },
  );
});

/** `<file> <line>:<column> <rule> <message>` per message of an ESLint JSON report, sorted. */
function eslintMessages(stdout) {
  return JSON.parse(stdout)
    .flatMap(({ filePath, messages }) =>
      messages.map((m) => `${basename(filePath)} ${m.line}:${m.column} ${m.ruleId} ${m.message}`),
    )
    .sort();
}

/** ESLint's messages on `files` with `config`, run by the ESLint at `eslint` in `cwd`; exit 1 expected. */
function lint(eslint, config, files, cwd) {
  const args = [join(eslint, "bin/eslint.js"), "--config", config, "--format", "json", ...files];
  const result = run(process.execPath, args, { cwd });
  expect(result.code, result.out).toBe(1);
  return eslintMessages(result.stdout);
}

describe("the plugin package", () => {
  it(
    "holds exactly index.mjs, package.json and the docs, with eslint as its only peer",
    { timeout: BUILD_MS },
    async () => {
      const out = tempDir("aletha-package-out-");
      const [, dir] = writePackage(out).dirs;
      expect(dir).toBe(join(out, "eslint-plugin-aletha"));
      expect(packed(dir)).toEqual(["LICENSE", "NOTICE", "README.md", "index.mjs", "package.json"]);
      const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      expect(json).toEqual(pluginManifest(VERSION));
      expect(json).toMatchObject({
        name: "eslint-plugin-aletha",
        version: VERSION,
        type: "module",
        exports: "./index.mjs",
        peerDependencies: { eslint: ">=10" },
        engines: { node: ">=24" },
        license: "Apache-2.0",
        repository: { type: "git", url: "git+https://github.com/AlxBiermann/aletha.git" },
        files: ["index.mjs", "README.md", "LICENSE", "NOTICE"],
      });
      expect(PLUGIN_FILES).toEqual(json.files);
      expect(Object.keys(json).filter((key) => /dependencies$/i.test(key))).toEqual([
        "peerDependencies",
      ]);
      expect(readFileSync(join(dir, PLUGIN_MAIN), "utf8").split("\n")[0]).toBe(
        "// Generated by `pnpm promote` from packages/eslint-plugin; do not edit. Verify: `pnpm promote --check`.",
      );
      // ESLint keys its cache on `meta.name@meta.version`: the bundle must report what npm installs.
      const { default: plugin } = await import(pathToFileURL(join(dir, PLUGIN_MAIN)).href);
      expect(plugin.meta).toEqual({ name: json.name, version: json.version });
    },
  );

  it("refuses an existing plugin folder and writes neither package", () => {
    const out = tempDir("aletha-package-out-");
    mkdirSync(join(out, PLUGIN_PACKAGE));
    expect(writePackage(out)).toEqual({
      error: `${join(out, PLUGIN_PACKAGE)} exists; remove it or choose another --out`,
    });
    expect(readdirSync(out)).toEqual([PLUGIN_PACKAGE]);
    expect(readdirSync(join(out, PLUGIN_PACKAGE))).toEqual([]);
  });

  it("refuses a plugin workspace version other than the CLI's, which its meta would report, and writes nothing", () => {
    const root = fakeRepo("export const ok = 1;\n");
    const workspace = join(root, "packages/eslint-plugin/package.json");
    const json = JSON.parse(readFileSync(workspace, "utf8"));
    writeFileSync(workspace, JSON.stringify({ ...json, version: "9.9.9" }));
    const out = tempDir("aletha-package-out-");
    expect(writePackage(out, root)).toEqual({
      error: `packages/eslint-plugin/package.json: version 9.9.9 is not the CLI's ${VERSION}; set it to ${VERSION}`,
    });
    expect(readdirSync(out)).toEqual([]);
  });

  it(
    "installed from the tarball next to eslint, reports on the node fixtures what the sources report",
    { timeout: BUILD_MS },
    () => {
      const out = tempDir("aletha-package-out-");
      const [, dir] = writePackage(out).dirs;
      const cache = tempDir("aletha-package-cache-");
      const [{ filename }] = JSON.parse(npm(["pack", dir, "--json"], out, cache));
      const project = tempDir("aletha-package-project-");
      writeFileSync(join(project, "package.json"), '{ "name": "probe", "private": true }\n');
      // The peer `eslint` and the TypeScript parser are this repo's own, linked in: no download.
      const install = ["install", "--offline", "--no-audit", "--no-fund", "--legacy-peer-deps"];
      npm([...install, join(out, filename)], project, cache);
      for (const name of ["eslint", "typescript-eslint"]) {
        symlinkSync(join(ROOT, "node_modules", name), join(project, "node_modules", name));
      }
      writeFileSync(join(project, "eslint.config.mjs"), PLUGIN_CONSUMER);
      const fixtures = readdirSync(NODE_FIXTURES).sort();
      for (const file of fixtures)
        writeFileSync(join(project, file), readFileSync(join(NODE_FIXTURES, file)));
      const installed = lint(
        join(project, "node_modules/eslint"),
        "eslint.config.mjs",
        fixtures,
        project,
      );
      const sources = lint(
        join(ROOT, "node_modules/eslint"),
        NODE_PRESET_CONFIG,
        fixtures.map((file) => join(NODE_FIXTURES, file)),
        ROOT,
      );
      expect(installed).toEqual(sources);
      const rules = new Set(installed.map((line) => line.split(" ")[2]));
      expect([...rules].sort()).toEqual([
        "aletha/no-comments",
        "aletha/no-imperative-timers",
        "aletha/no-swallowed-catch",
      ]);
    },
  );
});
