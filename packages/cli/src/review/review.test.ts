import { execFileSync } from "node:child_process";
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
import { localPolicy } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { localFolder } from "../local/index.ts";
import { initScratchGit, runCli } from "../testing/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const policy = { ...localPolicy({ base: "refs/heads/trunk" }), branchPrefix: "topic/" };
const branch = `${policy.branchPrefix}7-csv`;
const path = ".aletha/evidence/7/review.json";
const finding = { severity: "blocker", file: "a.js", line: 1, summary: "missing rows" };

function setup(local: boolean) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-review-")));
  dirs.push(dir);
  const root = join(dir, "app");
  const cwd = join(root, "src");
  mkdirSync(cwd, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: dir,
    ALETHA_HOME: join(dir, "local"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  initScratchGit({ cwd: root, env, branch: "trunk", quiet: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env, stdio: "pipe" });
  const state = local ? localFolder(root, { env }) : root;
  const file = join(state, path);
  const shown = local ? file : path;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(join(state, ".aletha/policy.json"), JSON.stringify(policy));
  const source = join(cwd, "a.js");
  writeFileSync(source, "export const rows = 0;\n");
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "change");
  };
  commit();
  git("switch", "-qc", branch);
  const review = (action: string) => runCli(["review", action], { cwd, env });
  const record = () => {
    const result = review("hash");
    expect(result.status, result.output).toBe(0);
    expect(result.stdout).toMatch(/^[a-f0-9]{64}\n$/);
    return {
      schema: 1,
      issue: 7,
      reviewer: "another agent",
      changedHash: result.stdout.trim(),
      verdict: "approve",
      findings: [],
    };
  };
  const refused = (...problems: string[]) => {
    const result = review("check");
    expect(result.status, result.output).toBe(1);
    const lines = result.output.trimEnd().split("\n");
    expect(lines).toHaveLength(problems.length);
    for (const problem of problems)
      expect(
        lines.some((line) => line.includes(shown) && line.includes(problem)),
        result.output,
      ).toBe(true);
  };
  return { root, state, file, shown, source, git, commit, review, record, refused, env };
}

describe.each([true, false])("review (local folder: %s)", (local) => {
  it("review ok off a task branch, even without the base", () => {
    const { git, review } = setup(local);
    git("switch", "-qc", "other");
    git("branch", "-D", "trunk");
    expect(review("check")).toMatchObject({
      status: 0,
      stdout: expect.stringMatching(
        /^review ok: not required \(branch "other" is not topic\//,
      ) as unknown,
    });
    git("switch", "-q", branch);
    for (const action of ["hash", "check"]) {
      const result = review(action);
      expect(result.status).toBe(1);
      expect(result.output).toContain("refs/heads/trunk");
    }
  });

  it("review ok on an empty or Markdown-only change; unkeyed files do not count", () => {
    const { file, root, review, record, commit } = setup(local);
    writeFileSync(file, "invalid");
    mkdirSync(join(root, ".delos/receipts"), { recursive: true });
    writeFileSync(join(root, ".delos/receipts/7.json"), "{}");
    const none = review("hash");
    expect(none.status).toBe(1);
    expect(none.output).toContain("nothing to review");
    const skipped = {
      status: 0,
      stdout: "review ok: not required (no changed file except *.md)\n",
    };
    expect(review("check")).toMatchObject(skipped);
    writeFileSync(join(root, "README.md"), "# CSV\n");
    commit();
    record();
    expect(review("check")).toMatchObject(skipped);
  });

  it("review refuses changes beside the task records; only in-tree tracker metadata is exempt", () => {
    const { root, review, refused } = setup(local);
    const dir = join(root, ".aletha/tasks");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "7.json"), "{}");
    if (local) refused("review-task");
    else expect(review("check").stdout).toContain("not required");
    writeFileSync(join(dir, "helper.js"), "export {};");
    refused("review-task");
  });

  it("review ok with the exact evidence key, a resolved finding and a current verdict", () => {
    const { root, file, env, source, review, record, commit } = setup(local);
    writeFileSync(source, "export const rows = 1;\n");
    commit();
    const result = runCli(["evidence", "run", "P1", "rows", "--", "grep rows src/a.js"], {
      cwd: root,
      env,
    });
    expect(result.status, result.output).toBe(0);
    const data = record();
    expect(JSON.parse(readFileSync(join(dirname(file), "evidence.json"), "utf8"))).toMatchObject({
      runs: [{ changeHash: data.changedHash }],
    });
    writeFileSync(file, JSON.stringify(data));
    expect(review("check")).toMatchObject({
      status: 0,
      stdout: "review ok: approve by another agent, 0 findings, current\n",
    });
    writeFileSync(
      file,
      JSON.stringify({
        ...data,
        verdict: "changes-requested",
        findings: [{ ...finding, resolution: "ticket:#9" }],
      }),
    );
    expect(review("check")).toMatchObject({
      status: 0,
      stdout: "review ok: changes-requested by another agent, 1 finding, current\n",
    });
  });

  it("review refuses missing, malformed, wrong-task and unresolved records, one line per problem", () => {
    const { root, file, record, refused, env } = setup(local);
    writeFileSync(join(root, "new.js"), "x\n");
    env.ALETHA_EVIDENCE_RUN = "1";
    refused("review-task");
    writeFileSync(file, "{");
    refused("invalid JSON");
    const data = record();
    writeFileSync(
      file,
      JSON.stringify({ ...data, issue: 8, findings: [finding, { ...finding, severity: "major" }] }),
    );
    refused(
      "issue: must be 7",
      "blocker finding has no resolution",
      "major finding has no resolution",
    );
    rmSync(file);
    const target = join(root, "other.md");
    writeFileSync(target, JSON.stringify(record()));
    symlinkSync(target, file);
    refused("regular file");
  });

  it("review refuses a previous commit, an uncommitted edit and a deletion", () => {
    const { file, source, commit, record, refused } = setup(local);
    writeFileSync(source, "one\n");
    commit();
    writeFileSync(file, JSON.stringify(record()));
    writeFileSync(source, "two\n");
    refused("changedHash is stale");
    commit();
    refused("review the diff since the reviewed commit and record aletha review hash");
    rmSync(source);
    refused("changedHash is stale");
  });
});

it("review refuses the judged branch's attempt to skip by changing its policy", () => {
  const { root, file, env, refused } = setup(false);
  const judge = join(dirname(root), "judge");
  mkdirSync(join(judge, ".aletha"), { recursive: true });
  writeFileSync(join(judge, ".aletha/policy.json"), JSON.stringify(policy));
  writeFileSync(
    join(root, ".aletha/policy.json"),
    JSON.stringify({ ...policy, base: "refs/heads/missing", branchPrefix: "unrelated/" }),
  );
  env.ALETHA_GATE_JUDGE = judge;
  env.GIT_DIR = join(judge, ".git");
  writeFileSync(join(dirname(file), "P1.txt"), "unkeyed\n");
  refused("review-task");
});
