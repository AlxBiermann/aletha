// `pnpm promote --check --lagging` through the real git and the real rolldown: a small monorepo
// with a promoted bundle on a branch, and what a merge of `main` or the branch itself does to it.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../fixtures/git/scratch.ts";
import { BASE_REF } from "./lib/bundle.mjs";
import { ROOT, run } from "./lib/sh.mjs";
import { MAIN } from "./promote-lagging.mjs";
import { BUNDLE, main } from "./promote.mjs";

const CORE = "packages/core/src/index.ts";
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const manifest = (name) => JSON.stringify({ name, type: "module", exports: "./src/index.ts" });
/** A lockfile in which the CLI depends on `dep` at `version`; `others` are further packages. */
const lock = (version, others = []) =>
  [
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  packages/cli:",
    "    dependencies:",
    "      dep:",
    "        specifier: ^1.0.0",
    `        version: ${version}`,
    "",
    "packages:",
    "",
    ...[`dep@${version}`, ...others].flatMap((name) => [
      `  ${name}:`,
      "    resolution: {integrity: sha512-x}",
      "",
    ]),
    "snapshots:",
    "",
  ].join("\n");
const FILES = {
  ".gitignore": "node_modules\n",
  "package.json": '{ "private": true, "type": "module" }\n',
  "pnpm-lock.yaml": lock("1.0.0"),
  "tsconfig.base.json": '{ "compilerOptions": { "module": "NodeNext" } }\n',
  "packages/cli/package.json": manifest("@aletha/cli"),
  "packages/cli/tsconfig.json": '{ "extends": "../../tsconfig.base.json" }\n',
  "packages/cli/src/bin.ts":
    'import { core } from "@aletha/core";\nimport { dep } from "dep";\nconsole.log(core, dep);\n',
  "packages/core/package.json": manifest("@aletha/core"),
  [CORE]: 'export const core: string = ["old core"].join();\n',
  "packages/eslint-plugin/package.json": manifest("@aletha/eslint-plugin"),
  "packages/eslint-plugin/tsconfig.json": '{ "extends": "../../tsconfig.base.json" }\n',
  "packages/eslint-plugin/src/index.ts": "export const plugin: string = process.version;\n",
};

let root;

function git(...args) {
  const result = run("git", args, { cwd: root, env: ENV, replaceEnv: true });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.out}`);
  return result.stdout.trim();
}

function write(files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** Writes `files` and commits everything; returns the commit. */
function commit(files = {}) {
  write(files);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "probe");
  return git("rev-parse", "HEAD");
}

/** Installs `dep` at `version`, as `pnpm install` does: a store folder and a link to it. */
function installDep(version) {
  const store = `node_modules/.pnpm/dep@${version}/node_modules/dep`;
  write({
    [`${store}/package.json`]: `{ "name": "dep", "version": "${version}", "type": "module", "main": "index.js" }\n`,
    [`${store}/index.js`]: `export const dep = process.env["DEP_${version}"];\n`,
  });
  const link = join(root, "packages/cli/node_modules/dep");
  rmSync(link, { force: true });
  symlinkSync(join(root, store), link);
}

/** Commits `files` on `main`, as a pull request merged meanwhile, and returns to the branch. */
function mainMoves(files) {
  git("checkout", "-q", "main");
  commit(files);
  git("update-ref", MAIN, "HEAD");
  git("checkout", "-q", "agent/7-promote");
}

/** Runs `promote` with `argv`; returns its exit code and everything it printed. */
function promote(...argv) {
  const lines = [];
  const print = (line) => void lines.push(line);
  const spies = ["log", "error"].map((name) => vi.spyOn(console, name).mockImplementation(print));
  const code = main(argv, root);
  for (const spy of spies) spy.mockRestore();
  return { code, out: lines.join("\n") };
}

const lagging = () => promote("--check", "--lagging");

/** Builds the bundles from the work tree and commits them with everything else. */
function promoteAndCommit() {
  expect(promote()).toEqual({ code: 0, out: expect.any(String) });
  return commit();
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "aletha-lagging-")));
  initScratchGit({ cwd: root, env: ENV, quiet: true, branch: "main" });
  write(FILES);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  for (const name of [".bin/rolldown", "rolldown", "typescript"]) {
    symlinkSync(join(ROOT, "node_modules", name), join(root, "node_modules", name));
  }
  mkdirSync(join(root, "packages/cli/node_modules/@aletha"), { recursive: true });
  symlinkSync("../../../core", join(root, "packages/cli/node_modules/@aletha/core"));
  installDep("1.0.0");
  commit({ "tools/vendor/aletha.mjs": "old\n", "tools/vendor/eslint-plugin.mjs": "old\n" });
  git("update-ref", MAIN, "HEAD");
  git("checkout", "-q", "-b", "agent/7-promote");
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const NEWER = { [CORE]: 'export const core: string = ["new core"].join();\n' };

describe("promote --check --lagging", () => {
  it("accepts the promoted bundle after main's newer sources were merged, the strict check does not", () => {
    const promoted = promoteAndCommit();
    mainMoves({ ...NEWER, "pnpm-lock.yaml": lock("1.0.0", ["unrelated@2.0.0"]) });
    git("merge", "-q", "--no-edit", MAIN);
    const judged = lagging();
    expect(judged.out).toMatch(
      new RegExp(
        `aletha\\.mjs is up to date .*sources of ${promoted}[^]*eslint-plugin\\.mjs is up`,
      ),
    );
    expect(judged.code).toBe(0);
    expect(readFileSync(join(root, BUNDLE), "utf8")).toContain("old core");
    expect(promote("--check").code).toBe(1);
  });

  it("refuses a changed byte", () => {
    promoteAndCommit();
    const edited = readFileSync(join(root, BUNDLE), "utf8").replace("old core", "0ld core");
    const commitOfEdit = commit({ [BUNDLE]: edited });
    const judged = lagging();
    expect(judged.code).toBe(1);
    expect(judged.out).toContain(`${BUNDLE} differs from a fresh build`);
    expect(judged.out).toContain(`sources of ${commitOfEdit}`);
    expect(judged.out).not.toContain("moved");
  });

  it("refuses a bundle built from sources the promote commit does not hold", () => {
    write(NEWER);
    expect(promote().code).toBe(0);
    expect(lagging()).toEqual({
      code: 1,
      out: `promote: uncommitted changes to the bundles or their sources: ${CORE}, ${BUNDLE}, tools/vendor/eslint-plugin.mjs`,
    });
    git("add", "tools/vendor");
    git("commit", "-q", "-m", "the bundles alone");
    const promoted = git("rev-parse", "HEAD");
    commit();
    const judged = lagging();
    expect(judged.code).toBe(1);
    expect(judged.out).toContain(`sources of ${promoted}`);
  });

  it("refuses a later change of the branch to a bundled source, naming its commit", () => {
    promoteAndCommit();
    const later = commit(NEWER);
    const judged = lagging();
    expect(judged.code).toBe(1);
    expect(judged.out).toMatch(new RegExp(`differs from a fresh build .*sources of ${later}`));
  });

  it("accepts a later change of the branch that leaves the bundles' bytes alone", () => {
    promoteAndCommit();
    const later = commit({ "packages/core/src/index.test.ts": "export {};\n" });
    const judged = lagging();
    expect(judged.code).toBe(0);
    expect(judged.out).toContain(`sources of ${later}`);
  });

  it("refuses a source changed inside a merge of main, and one from another branch", () => {
    promoteAndCommit();
    mainMoves({ "docs/note.md": "main moved\n" });
    git("merge", "-q", "--no-commit", MAIN);
    const merge = commit(NEWER);
    expect(lagging()).toMatchObject({ code: 1, out: expect.stringContaining(merge) });

    git("reset", "-q", "--hard", "HEAD~1");
    git("checkout", "-q", "-b", "other");
    commit(NEWER);
    git("checkout", "-q", "agent/7-promote");
    git("merge", "-q", "--no-ff", "--no-edit", "other");
    const foreign = git("rev-parse", "HEAD");
    expect(lagging()).toMatchObject({ code: 1, out: expect.stringContaining(foreign) });
  });

  it("refuses when an inlined dependency moved, naming both versions", () => {
    promoteAndCommit();
    mainMoves({ "pnpm-lock.yaml": lock("1.1.0") });
    git("merge", "-q", "--no-edit", MAIN);
    installDep("1.1.0");
    const judged = lagging();
    expect(judged.code).toBe(1);
    expect(judged.out).toContain("inlined dependencies moved: dep@1.0.0 became dep@1.1.0");
  });

  it("refuses a bundle built with a dependency its own commit's lockfile does not resolve", () => {
    installDep("1.1.0");
    const promoted = promoteAndCommit();
    const refusal = `promote: ${BUNDLE} inlines dep@1.1.0, which pnpm-lock.yaml of ${promoted} does not resolve as HEAD does`;
    commit({ "pnpm-lock.yaml": lock("1.1.0") });
    expect(lagging()).toMatchObject({ code: 1, out: expect.stringContaining(refusal) });
    git("reset", "-q", "--hard", "HEAD~1");
    mainMoves({ "pnpm-lock.yaml": lock("1.1.0") });
    git("merge", "-q", "--no-edit", MAIN);
    expect(lagging()).toMatchObject({ code: 1, out: expect.stringContaining(refusal) });
  });

  it("refuses an inlined package whose lockfile entry changed at the same version", () => {
    promoteAndCommit();
    commit({ "pnpm-lock.yaml": lock("1.0.0").replace("sha512-x", "sha512-y") });
    expect(lagging()).toMatchObject({ code: 1, out: expect.stringContaining("dep@1.0.0, which") });
  });

  it("refuses a version the lockfile holds only for something else", () => {
    write({ "pnpm-lock.yaml": lock("1.0.0", ["dep@1.1.0"]) });
    installDep("1.1.0");
    promoteAndCommit();
    expect(lagging()).toMatchObject({ code: 1, out: expect.stringContaining("dep@1.1.0, which") });
  });

  it("refuses a branch that changes no bundle", () => {
    commit({ "docs/note.md": "no promote\n" });
    expect(lagging()).toEqual({
      code: 1,
      out: "promote: no commit of this branch changes tools/vendor/; --lagging judges a promote branch",
    });
  });

  it("measures the branch against the base every other check uses", () => {
    expect(MAIN).toBe(BASE_REF);
  });
});
