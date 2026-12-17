// The properties of .github/workflows/release.yml that make a tag publish safely
// (docs/architecture/release.md), read from the file itself: the workflow runs only for a pushed
// tag, so this test is how a change to it is judged before. It reads lines, not YAML, like
// metrics-workflow.test.mjs: `gate:actions-pinned` keeps every workflow inside a line grammar.
// Then the refusal step's script, tools/ci/release-version.mjs, on its own and in a git
// repository with an `origin`.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { workflowProblems } from "../gate/checks/actions-pinned.mjs";
import { ROOT } from "../lib/sh.mjs";
import { npmProblem, tagProblem } from "./release-version.mjs";

const PATH = ".github/workflows/release.yml";
const TEXT = readFileSync(join(ROOT, PATH), "utf8");
const LINES = TEXT.split("\n");
const PUBLISH = "npm publish --provenance --access public";

const indentOf = (line) => /^ */.exec(line)[0].length;
const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");
/** `line` without a trailing ` # comment` (values here hold no ` #`). */
const code = (line) => line.replace(/ +#.*$/, "");

/** The code lines under the line `header` (exact), up to the next code line indented no deeper. */
function block(lines, header) {
  const start = lines.indexOf(header);
  if (start === -1) throw new Error(`${PATH}: no line ${JSON.stringify(header)}`);
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (isCode(line) && indentOf(line) <= indentOf(header)) break;
    if (isCode(line)) body.push(code(line));
  }
  return body;
}

/** Each step of the job as its lines, the `- ` of the first one replaced by two spaces. */
function steps() {
  const all = [];
  for (const line of block(LINES, "    steps:")) {
    if (line.startsWith("      - ")) all.push([`        ${line.slice(8)}`]);
    else all.at(-1).push(line);
  }
  return all;
}

/** The value of the key `key` at the step's own level, or null. */
function field(step, key) {
  const line = step.find((l) => l.startsWith(`        ${key}: `));
  return line === undefined ? null : line.slice(`        ${key}: `.length);
}

/** The mapping under the step's key `with` as an object of strings. */
function withOf(step) {
  const lines = block(step, "        with:").filter((l) => indentOf(l) === 10);
  return Object.fromEntries(
    lines.map((l) =>
      l
        .trim()
        .split(/: (.*)/s)
        .slice(0, 2),
    ),
  );
}

const named = (name) => steps().find((s) => field(s, "name") === name);
const using = (action) => steps().find((s) => field(s, "uses")?.startsWith(`${action}@`));

/** `uses:` line → `{ action: "<sha> # <tag>" }` for every action of the workflow file `file`. */
function pins(file) {
  const text = readFileSync(join(ROOT, ".github", "workflows", file), "utf8");
  const found = text.matchAll(/^ *(?:- )?uses: ([\w./-]+)@([0-9a-f]{40} # v[\d.]+)$/gm);
  return Object.fromEntries([...found].map((m) => [m[1], m[2]]));
}

describe(PATH, () => {
  it("release: runs only for a pushed v* tag, one run at a time", () => {
    const top = LINES.filter((l) => /^[a-z-]+:/.test(l)).map((l) => l.split(":")[0]);
    expect(top).toEqual(["name", "on", "permissions", "concurrency", "jobs"]);
    expect(block(LINES, "on:")).toEqual(["  push:", '    tags: ["v*"]']);
    expect(TEXT).not.toMatch(/pull_request|branches|schedule|workflow_dispatch|workflow_run/);
    expect(block(LINES, "concurrency:")).toEqual([
      "  group: release",
      "  cancel-in-progress: false",
    ]);
  });

  it("release: grants contents: read and id-token: write and nothing else, and holds no npm token", () => {
    expect(block(LINES, "permissions:").sort()).toEqual(["  contents: read", "  id-token: write"]);
    expect(LINES.filter((l) => /^ *permissions:/.test(l))).toEqual(["permissions:"]);
    expect(TEXT.match(/: *write\b/g)).toHaveLength(1);
    expect(TEXT).not.toMatch(/write-all|read-all|secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN|_authToken/);
    expect(TEXT).not.toMatch(/github\.token|\$\{\{/);
  });

  it("release: pins every action to the commit gate.yml uses, with its version", () => {
    expect(workflowProblems(PATH, TEXT)).toEqual([]);
    const own = pins("release.yml");
    expect(Object.keys(own).sort()).toEqual([
      "actions/checkout",
      "actions/setup-node",
      "pnpm/action-setup",
    ]);
    expect(LINES.filter((l) => /uses:/.test(l))).toHaveLength(3);
    const gate = pins("gate.yml");
    for (const [action, pin] of Object.entries(own)) expect(pin, action).toBe(gate[action]);
  });

  it("release: checks out the tag with history and no credentials, Node from .nvmrc, no cache", () => {
    expect(withOf(using("actions/checkout"))).toEqual({
      "fetch-depth": "0",
      "persist-credentials": "false",
    });
    expect(using("pnpm/action-setup")).toHaveLength(1);
    expect(withOf(using("actions/setup-node"))).toEqual({
      "node-version-file": ".nvmrc",
      "registry-url": "https://registry.npmjs.org",
      "package-manager-cache": "false",
    });
    expect(TEXT).not.toMatch(/actions\/cache|^ *cache: /m);
    expect(field(named("Install"), "run")).toBe("pnpm install --frozen-lockfile --ignore-scripts");
  });

  it("release: refuses the tag before building, runs the pack tests, then publishes both packages", () => {
    const runs = steps().map((s) => [field(s, "working-directory"), field(s, "run")]);
    expect(runs.slice(-5)).toEqual([
      [null, "node tools/ci/release-version.mjs"],
      [null, "node tools/package.mjs --out dist/npm"],
      [null, "pnpm exec vitest run --config vitest.config.ts tools/package.test.mjs"],
      ["dist/npm/aletha", PUBLISH],
      ["dist/npm/eslint-plugin-aletha", PUBLISH],
    ]);
    expect(TEXT.match(/npm publish/g)).toHaveLength(2);
    expect(steps().filter((s) => field(s, "if") !== null || s.includes("        run: |"))).toEqual(
      [],
    );
  });
});

describe("tools/ci/release-version.mjs", () => {
  it("release: tagProblem passes v<version> and names both versions for another", () => {
    expect(tagProblem("v0.1.0", "0.1.0")).toBeNull();
    expect(tagProblem("v0.2.0", "0.1.0")).toBe(
      "the tag v0.2.0 names version 0.2.0, but packages/cli/package.json has version 0.1.0; tag v0.1.0, or bump the version first",
    );
    for (const tag of ["0.1.0", "v0.1", "v0.1.0-rc.1", "vx", "main", "", undefined]) {
      expect(tagProblem(tag, "0.1.0"), String(tag)).toMatch(
        /is not a tag v<major>\.<minor>\.<patch>; push a tag such as v0\.1\.0$/,
      );
    }
  });

  it("release: npmProblem passes npm 11.5.1 and newer and refuses older or unreadable ones", () => {
    for (const version of ["11.5.1", "11.5.2", "11.6.2", "11.14.1", "12.0.0"]) {
      expect(npmProblem(version), version).toBeNull();
    }
    for (const version of ["11.5.0", "11.4.2", "10.9.3", "9.99.99", "", "npm"]) {
      expect(npmProblem(version), version).toBe(
        `npm ${version} cannot publish with Trusted Publishing, which needs npm 11.5.1 or newer`,
      );
    }
  });
});

describe("tools/ci/release-version.mjs in a repository", () => {
  const temps = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("release: exits 1 naming both versions for another tag, 0 on main, 1 off main or with an old npm", () => {
    const repo = repository(temps);
    expect(refusal(repo, "v0.1.0", "11.6.2")).toEqual({
      code: 0,
      out: "release: v0.1.0 is version 0.1.0 of packages/cli/package.json, on origin/main; npm 11.6.2\n",
    });
    const other = refusal(repo, "v0.2.0", "11.6.2");
    expect(other.code).toBe(1);
    expect(other.out).toMatch(
      /^::error::release: the tag v0\.2\.0 names version 0\.2\.0, .* 0\.1\.0;/,
    );
    const old = refusal(repo, "v0.1.0", "11.4.2");
    expect(old.code).toBe(1);
    expect(old.out).toMatch(/^::error::release: npm 11\.4\.2 cannot publish/);
    git(repo.work, "checkout", "-q", "-b", "side");
    git(repo.work, "commit", "-q", "--allow-empty", "-m", "off main");
    const head = git(repo.work, "rev-parse", "HEAD").trim();
    expect(refusal(repo, "v0.1.0", "11.6.2")).toEqual({
      code: 1,
      out: `::error::release: the tagged commit ${head} is not on origin/main; tag a commit of main\n`,
    });
  });
});

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

function git(cwd, ...args) {
  const result = spawnSync("git", args, {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    encoding: "utf8",
  });
  expect(result.status, `git ${args.join(" ")}\n${result.stderr}`).toBe(0);
  return result.stdout;
}

/**
 * A clone `work` of version 0.1.0 whose `origin` (a bare repository) holds its main, never fetched
 * into `work`, and a folder `bin` for the fake `npm`.
 */
function repository(temps) {
  const temp = mkdtempSync(join(tmpdir(), "aletha-release-"));
  temps.push(temp);
  const [origin, work, bin] = ["origin.git", "work", "bin"].map((name) => join(temp, name));
  for (const dir of [origin, work, bin]) mkdirSync(dir);
  const options = { env: { ...process.env, ...GIT_ENV }, quiet: true, branch: "main" };
  initScratchGit({ ...options, cwd: origin, bare: true });
  initScratchGit({ ...options, cwd: work });
  mkdirSync(join(work, "packages", "cli"), { recursive: true });
  writeFileSync(join(work, "packages", "cli", "package.json"), '{ "version": "0.1.0" }\n');
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "0.1.0");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "-q", "origin", "main");
  writeFileSync(join(bin, "npm"), '#!/bin/sh\necho "$FAKE_NPM_VERSION"\n');
  chmodSync(join(bin, "npm"), 0o755);
  return { work, bin };
}

/** Runs the refusal step in `repo.work` for the pushed tag `tag`, with `npm --version` printing `npm`. */
function refusal(repo, tag, npm) {
  const script = join(ROOT, "tools", "ci", "release-version.mjs");
  const result = spawnSync(process.execPath, [script, "--root", repo.work], {
    env: {
      ...GIT_ENV,
      PATH: [repo.bin, dirname(process.execPath), process.env.PATH ?? ""].join(delimiter),
      GITHUB_REF_NAME: tag,
      FAKE_NPM_VERSION: npm,
    },
    encoding: "utf8",
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}
