import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localPolicy } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const READY = `# Export CSV
## Goal
Export the report.
## Proof criteria
- [ ] **P1** One row per entry.
## Scope
- \`src/export/**\`
## Blocked by
none
## Playbook
feature
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A local tracker kept in the work tree. The hook test covers a separate local folder. */
function setup() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aletha-block-")));
  dirs.push(cwd);
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args],
      {
        cwd,
        env,
        encoding: "utf8",
      },
    ).trim();
  initScratchGit({ cwd, env, branch: "main", quiet: true });
  const state = join(cwd, ".aletha");
  mkdirSync(state);
  const policy = localPolicy({ base: "refs/heads/main" });
  writeFileSync(join(state, "policy.json"), JSON.stringify(policy));
  writeFileSync(join(cwd, "task.md"), READY);
  git("add", "-A");
  git("commit", "-qm", "base");
  const task = (...args: string[]) => runCli(["task", ...args], { cwd, env });
  expect(task("new", "task.md", "--status", "Ready").status).toBe(0);
  const file = join(state, "tasks/1.json");
  const marker = join(state, ".cache/blocked-1");
  return { task, git, state, file, marker };
}

describe("aletha task block", { timeout: 30_000 }, () => {
  it("block keeps the branch and frozen proof through Ready and resume", () => {
    const { task, git, state, file, marker } = setup();
    expect(task("start", "1").status).toBe(0);
    git("commit", "--allow-empty", "-qm", "work");
    const head = git("rev-parse", "HEAD");
    const branch = git("branch", "--show-current");
    const criteria = join(state, "evidence/1/criteria.json");
    const frozen = readFileSync(criteria, "utf8");
    const question = "CSV or TSV?";
    expect(task("block", "#1", question)).toMatchObject({
      status: 0,
      stdout: "blocked: #1; the session can stop\n",
    });
    expect(existsSync(marker)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      status: "Backlog",
      needsHuman: true,
      question,
      branch,
    });
    expect(task("next").stdout).toBe("nothing to do\nwaiting: #1 Export CSV: CSV or TSV?\n");
    expect(task("start", "1").status).toBe(1);
    expect(task("set", "1", "--priority", "P0").status).toBe(0);
    expect(task("set", "1", "--status", "Ready", "--size", "bad").status).toBe(1);
    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(criteria, "utf8")).toBe(frozen);
    git("switch", "-q", "main");
    // The human may reword the task. Only done --criteria-changed can replace the freeze.
    writeFileSync(join(state, "tasks/1.md"), READY.replace("entry", "item"));
    expect(task("set", "1", "--status", "Ready").status).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      status: "Ready",
      needsHuman: false,
      question: null,
      branch,
    });
    const resumed = task("start", "1");
    expect(resumed.status).toBe(0);
    expect(resumed.stdout).toContain(`resumed: #1 on ${branch}\n`);
    expect(git("branch", "--show-current")).toBe(branch);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(criteria, "utf8")).toBe(frozen);
    expect(task("next").stdout).toBe(`continue: #1 Export CSV (${branch})\n`);
  });

  it("block refuses blank and multi-line questions, unknown and Done tasks without writing", () => {
    const { task, state, file } = setup();
    const before = readFileSync(file, "utf8");
    const paths = readdirSync(state, { recursive: true });
    for (const question of [
      "",
      " \t ",
      "a\nb",
      "a\r",
      "a\u2028b",
      "a\u2029b",
      "a\u0085b",
      "\u001b[0m",
    ]) {
      expect(task("block", "1", question)).toMatchObject({
        status: 1,
        stderr:
          "task: the question must be one non-blank line without control characters except tabs\n",
      });
    }
    expect(task("block", "9", "Why?")).toMatchObject({
      status: 1,
      stderr: "task: there is no task #9\n",
    });
    expect(readFileSync(file, "utf8")).toBe(before);
    const done = before.replace('"Ready"', '"Done"');
    writeFileSync(file, done);
    expect(task("block", "1", "Why?")).toMatchObject({ status: 1, stderr: "task: #1 is Done\n" });
    expect(readFileSync(file, "utf8")).toBe(done);
    expect(readdirSync(state, { recursive: true })).toEqual(paths);
  });

  it("block refuses an unwritable marker without leaving a waiting task", () => {
    const { task, state, file } = setup();
    const before = readFileSync(file, "utf8");
    writeFileSync(join(state, ".cache"), "not a directory");
    expect(task("block", "1", "Why?").status).toBe(1);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(before));
    expect(task("next").stdout).toBe("start: #1 Export CSV\n");
  });
});
