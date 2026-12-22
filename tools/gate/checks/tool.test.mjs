// The former Stage 0 checks `dead-code`, `repo-files`, `secrets` and `actions-pinned` (#394), and
// `agents-md`, `ratchet check` and `review check` (#395), run on their own through tool.mjs, as
// their rows of .aletha/gate.json call them: what each prints and its exit code, which are what
// Stage 0's `--row` printed, and that the script of the judge, never the judged tree's copy,
// judges the tree.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../../fixtures/git/scratch.ts";
import { loadPolicy } from "../../lib/policy.mjs";
import { ROOT, run } from "../../lib/sh.mjs";

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A git work tree holding `files` (path → content), nothing committed. */
function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "aletha-row-script-"));
  temps.push(dir);
  initScratchGit({ cwd: dir, env: ENV, quiet: true });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** `node <this checkout>/tools/gate/checks/<id>.mjs <args…>`, run from the judged tree. */
const script = (id, args, cwd = tmpdir()) =>
  run(process.execPath, [join(ROOT, "tools", "gate", "checks", `${id}.mjs`), ...args], { cwd });

/** The judged tree's own copy of a script that always passes. */
const passing = (id) => ({ [`tools/gate/checks/${id}.mjs`]: "process.exit(0);\n" });
const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const PIN = "pin <owner>/<repo>@<40-hex commit sha> # <tag>";
const DEAD_CODE_DATA = JSON.stringify({ analysed: ["tools/**"], skipped: [], entries: [] });

describe("the former Stage 0 checks as standalone scripts", () => {
  it("a red tree: the check's findings only, exit 1, judged by this script and not the tree's copy", () => {
    const cases = [
      [
        "repo-files",
        { "CLAUDE.md": "x\n" },
        "CLAUDE.md: agent instructions file read instead of AGENTS.md\n",
      ],
      [
        "secrets",
        { "leak.txt": `${TOKEN}\n` },
        "leak.txt:1: GitHub token (ghp_…)\n1 problem(s) in 2 files (matches redacted)\n",
      ],
      [
        "actions-pinned",
        {
          ".github/workflows/x.yml": "jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v7\n",
        },
        `.github/workflows/x.yml:4: actions/checkout@v7 is not pinned to a commit SHA; ${PIN}\n`,
      ],
    ];
    for (const [id, files, findings] of cases) {
      const root = repo({ ...files, ...passing(id) });
      expect(script(id, ["--root", root]), id).toEqual({
        code: 1,
        stdout: findings,
        stderr: "",
        out: findings,
      });
    }
    const root = repo({
      "tools/gate/checks/dead-code.json": DEAD_CODE_DATA,
      ...passing("dead-code"),
    });
    const deadCode = script("dead-code", ["--root", root]);
    expect(deadCode.code).toBe(1);
    expect(deadCode.stdout).toContain(`run \`pnpm install\` in ${root}`);
    expect(deadCode.stdout).not.toMatch(/^(✔|✖|–|fix:|gate:)/m);
  });

  it("a green tree prints nothing and exits 0; a skip prints only its reason", () => {
    const root = repo({ "README.md": "hello\n" });
    for (const id of ["repo-files", "secrets"]) {
      expect(script(id, ["--root", root]), id).toMatchObject({ code: 0, stdout: "", stderr: "" });
    }
    expect(script("actions-pinned", ["--root", root])).toMatchObject({
      code: 0,
      stdout: "no workflow or action.yml files\n",
      stderr: "",
    });
  });

  it("a relative --root is the judged tree under the working directory", () => {
    const root = repo({ "CLAUDE.md": "x\n" });
    expect(script("repo-files", ["--root", "."], root)).toMatchObject({
      code: 1,
      stdout: "CLAUDE.md: agent instructions file read instead of AGENTS.md\n",
    });
  });

  it("a check that throws is red with its error, as Stage 0's runner reported it", () => {
    const root = repo({ "a.txt": "hello\n" });
    const blob = run("git", ["hash-object", "-w", "a.txt"], { cwd: root }).stdout.trim();
    const entry = Buffer.concat([
      Buffer.from(`100644 ${blob}\tbad`),
      Buffer.from([0xff]),
      Buffer.from(".txt\n"),
    ]);
    expect(run("git", ["update-index", "--index-info"], { cwd: root, input: entry }).code).toBe(0);
    for (const id of ["repo-files", "secrets", "actions-pinned"]) {
      const result = script(id, ["--root", root]);
      expect(result.code, id).toBe(1);
      expect(result.stdout, id).toMatch(/^Error: file names that are not valid UTF-8 \(/);
    }
  });

  it("refuses any arguments but --root <dir> with its usage and exit 2", () => {
    const root = repo({});
    for (const id of ["dead-code", "repo-files", "secrets", "actions-pinned", "agents-md"]) {
      const usage = `usage: node tools/gate/checks/${id}.mjs --root <dir>`;
      for (const args of [[], ["--root"], ["--root", root, "--only", "x"], [root]]) {
        expect(script(id, args), `${id} ${args.join(" ")}`).toEqual({
          code: 2,
          stdout: "",
          stderr: `${usage}\n`,
          out: `${usage}\n`,
        });
      }
      const missing = script(id, ["--root", join(root, "missing")]);
      expect(missing.code).toBe(2);
      expect(missing.stderr).toMatch(/^--root .*missing is not a directory; usage: /);
    }
  });
});

/**
 * The process environment without what makes git or the review check look elsewhere than the
 * tree it is given: `GIT_*` (a hook's `GIT_DIR`), `GITHUB_*` (`GITHUB_HEAD_REF` names the branch in
 * Actions) and `ALETHA_*`.
 */
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(GIT_|GITHUB_|ALETHA_)/.test(key)),
);
const at = (path, args, cwd = tmpdir()) =>
  run(process.execPath, [join(ROOT, path), ...args], { cwd, env: ENV, replaceEnv: true });
const ratchet = (args) => at("tools/gate/checks/ratchet.mjs", args);
const review = (args) => at("tools/review.mjs", args);
const PREFIX = loadPolicy().branchPrefix;

/**
 * A repository whose `main` holds `a.mjs`, `refs/remotes/origin/main` at it, `branch` checked out
 * and `files` written on it, uncommitted.
 */
function gitRepo(branch, files) {
  const dir = repo({ "a.mjs": "1\n" });
  const git = (...args) => {
    const result = run("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: dir,
      env: ENV,
      replaceEnv: true,
    });
    expect(result.code, result.out).toBe(0);
  };
  git("checkout", "-qb", "main");
  git("add", "-A");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  if (branch !== "main") git("checkout", "-qb", branch);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** An `AGENTS.md` whose rule table has one row per enforcer token. */
const agentsMd = (...tokens) =>
  [
    "# Agents",
    "",
    "## Rules and what enforces them",
    "",
    "| Rule | Enforcer |",
    "| --- | --- |",
    ...tokens.map((token, i) => `| rule ${i} | \`${token}\` |`),
    "",
  ].join("\n");
const OWN_CONFIG = JSON.stringify({ checks: [{ id: "own" }] });

describe("agents-md, ratchet check and review check as standalone scripts (#395)", () => {
  it("agents-md: gate: tokens resolve against the judge's and the tree's rows; findings only, exit 1", () => {
    const files = { ".aletha/gate.json": OWN_CONFIG, ...passing("agents-md") };
    const red = repo({ ...files, "AGENTS.md": agentsMd("gate:nope", "gate:own", "gate:review") });
    const result = script("agents-md", ["--root", red]);
    expect(result).toMatchObject({ code: 1, stderr: "" });
    expect(result.stdout).toMatch(
      /^AGENTS\.md:7: unknown gate check "gate:nope"; known: gate:format, .*gate:review, gate:own\n$/,
    );
    const green = repo({ ...files, "AGENTS.md": agentsMd("gate:own", "gate:review") });
    expect(script("agents-md", ["--root", green])).toMatchObject({ code: 0, stdout: "" });
  });

  it("ratchet check: a tree without a baseline is red with the way to get one, exit 1", () => {
    const root = repo(passing("ratchet"));
    const missing =
      ".aletha/baseline.json is missing; create it: node tools/gate/checks/ratchet.mjs update --init\n";
    expect(ratchet(["check", "--root", root])).toEqual({
      code: 1,
      stdout: missing,
      stderr: "",
      out: missing,
    });
  });

  it("review check: a skip prints its reason with exit 0; a missing record is red with exit 1", () => {
    const own = { "tools/review.mjs": "process.exit(0);\n" };
    const main = gitRepo("main", own);
    expect(review(["check", "--root", main])).toMatchObject({
      code: 0,
      stdout: `branch "main" is not ${PREFIX}<N>-…\n`,
      stderr: "",
    });
    const ticket = gitRepo(`${PREFIX}7-probe`, { ...own, "a.mjs": "2\n" });
    expect(review(["check", "--root", ticket])).toMatchObject({
      code: 1,
      stdout:
        ".aletha/evidence/7/review.json is missing; have a second agent review the diff and record it: follow the review-pr skill (.agents/skills/review-pr/SKILL.md)\n",
      stderr: "",
    });
  });

  it("refuse other arguments after the subcommand with its usage and exit 2", () => {
    const root = repo({});
    const cases = [
      [ratchet, "tools/gate/checks/ratchet.mjs check"],
      [review, "tools/review.mjs check"],
    ];
    for (const [call, command] of cases) {
      const usage = `usage: node ${command} --root <dir>\n`;
      for (const args of [["--root"], ["--root", root, "x"], ["--root", ""]]) {
        const result = call(["check", ...args]);
        expect(result, `${command} ${args.join(" ")}`).toMatchObject({ code: 2, stderr: usage });
      }
    }
    expect(ratchet(["check"])).toMatchObject({
      code: 2,
      stderr: "usage: node tools/gate/checks/ratchet.mjs check --root <dir>\n",
    });
  });

  it("leaves the forms agents run by hand as they were: their own usage and exit 1", () => {
    expect(review(["check", "x"])).toMatchObject({
      code: 1,
      stdout: "",
      stderr: "usage: node tools/review.mjs hash|check|brief …|test-delta\n",
    });
    expect(ratchet(["nope"])).toMatchObject({
      code: 1,
      stdout: "",
      stderr: "usage: node tools/gate/checks/ratchet.mjs update [--init]\n",
    });
  });
});
