import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { evidenceDir, evidenceRunProblems } from "@aletha/core";
import type { EvidenceRun } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { readBundle } from "./bundle.ts";

// `aletha evidence check` on throwaway repositories: every rule it keeps from Stage 0's former gate
// check `evidence` (the row `evidence` runs it since #403) with a rejecting case that names the
// record, the run and the fix, and its verdict per run on the shared bundles.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const DIR = ".aletha/evidence/1/";
const BUNDLE = `${DIR}evidence.json`;
const RERUN = "re-run: aletha evidence rerun";
const capture = (id: string) =>
  `capture it again: aletha evidence run ${id} "<claim>" -- <command>`;

// Inherited GIT_* variables would point git at this repo, GITHUB_HEAD_REF names this ticket's
// branch inside GitHub Actions, inside a proof run the marker would make every check pass, and
// under the gate the judge's policy would replace each temp repo's.
const DROPPED = ["GITHUB_HEAD_REF", "GITHUB_ACTIONS", "ALETHA_EVIDENCE_RUN", "ALETHA_GATE_JUDGE"];
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && !DROPPED.includes(key),
    ),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-evidence-check-"));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: ENV });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** This repo's policy with `branchPrefix` set to `prefix`. */
function policyWith(prefix: string): string {
  const policy = JSON.parse(readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8")) as object;
  return JSON.stringify({ ...policy, branchPrefix: prefix });
}

/**
 * A throwaway repo with one source file and a policy whose `branchPrefix` is `prefix` committed
 * on `main`, which `origin/main` also points at, then `branch` checked out.
 */
function tempRepo(branch = "agent/1-probe", prefix = "agent/"): string {
  const dir = tempDir();
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/app.js"), "export const answer = 42;\n");
  mkdirSync(join(dir, ".aletha"));
  writeFileSync(join(dir, ".aletha/policy.json"), policyWith(prefix));
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
  return dir;
}

function evidence(cwd: string, args: string[], env: NodeJS.ProcessEnv = ENV) {
  const result = runCli(["evidence", ...args], { cwd, env });
  return { code: result.status, out: result.stdout + result.stderr };
}

const check = (cwd: string, env?: NodeJS.ProcessEnv) => evidence(cwd, ["check"], env);

/** A repo on the ticket branch of #1 with a passing run P1 (`echo hello`, asserting `^hello$`). */
function repoWithRun(): string {
  const repo = tempRepo();
  const args = ["run", "P1", "says hello", "--expect-output", "^hello$", "--", "echo hello"];
  expect(evidence(repo, args).code).toBe(0);
  return repo;
}

/** Rewrites the stored runs of #1 in `repo` through `change`. */
function rewriteRuns(repo: string, change: (run: Record<string, unknown>) => unknown): void {
  const file = join(repo, BUNDLE);
  const bundle = JSON.parse(readFileSync(file, "utf8")) as { runs: Record<string, unknown>[] };
  writeFileSync(file, JSON.stringify({ ...bundle, runs: bundle.runs.map(change) }));
}

describe("evidence check", () => {
  it("passes a record whose runs passed and are current, and writes nothing", () => {
    const repo = repoWithRun();
    expect(
      evidence(repo, ["run", "P2", "false fails", "--expect-exit", "1", "--", "false"]),
    ).toEqual({ code: 0, out: `✔ P2 exit 1 → ${DIR}P2.txt\n` });
    const before = git(repo, "status", "--porcelain", "--untracked-files=all");
    const stored = readFileSync(join(repo, BUNDLE), "utf8");
    expect(check(repo)).toEqual({ code: 0, out: "evidence ok: 2 run(s) of #1\n" });
    expect(git(repo, "status", "--porcelain", "--untracked-files=all")).toBe(before);
    expect(readFileSync(join(repo, BUNDLE), "utf8")).toBe(stored);
  });

  it("passes off a ticket branch and inside a proof run, each with its reason", () => {
    const repo = tempRepo("main");
    expect(check(repo)).toEqual({
      code: 0,
      out: 'evidence ok: branch "main" is not agent/<N>-…\n',
    });
    git(repo, "switch", "-q", "-c", "agent/1-probe");
    expect(check(repo).code).toBe(1);
    expect(check(repo, { ...ENV, ALETHA_EVIDENCE_RUN: "1" })).toEqual({
      code: 0,
      out: "evidence ok: inside an evidence run\n",
    });
  });

  it("rejects a ticket branch without a record, naming the file and the capture", () => {
    expect(check(tempRepo())).toEqual({
      code: 1,
      out: `${BUNDLE} is missing; capture each proof criterion: aletha evidence run <P-id> "<claim>" -- <command>\n`,
    });
  });

  it("reads exactly the current evidence root: a record under .trellis/evidence/ is no evidence", () => {
    const repo = repoWithRun();
    expect(check(repo).code).toBe(0);
    mkdirSync(join(repo, ".trellis/evidence"), { recursive: true });
    renameSync(join(repo, ".aletha/evidence/1"), join(repo, ".trellis/evidence/1"));
    const result = check(repo);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/^\.aletha\/evidence\/1\/evidence\.json is missing; /);
  });

  it("rejects a run whose exit code is not the expected one, naming record, run and capture", () => {
    const repo = tempRepo();
    expect(evidence(repo, ["run", "P1", "false passes", "--", "false"]).code).toBe(1);
    expect(check(repo)).toEqual({
      code: 1,
      out: `${BUNDLE}: P1: exit 1, expected 0; ${capture("P1")}\n`,
    });
  });

  it("rejects a run whose transcript no longer matches its output assertion", () => {
    const repo = repoWithRun();
    writeFileSync(join(repo, `${DIR}P1.txt`), "bye\n");
    expect(check(repo)).toEqual({
      code: 1,
      out: `${BUNDLE}: P1: output does not match /^hello$/; ${capture("P1")}\n`,
    });
  });

  it("rejects a run whose transcript file is gone, naming the file", () => {
    const repo = repoWithRun();
    rmSync(join(repo, `${DIR}P1.txt`));
    const result = check(repo);
    expect(result.code).toBe(1);
    expect(result.out).toBe(
      `evidence check: the evidence bundle is invalid:\n  ${BUNDLE}: P1: transcript ${DIR}P1.txt is missing\nfix or remove the named entries, then capture again\n`,
    );
  });

  it("rejects a record without runs", () => {
    const repo = repoWithRun();
    writeFileSync(join(repo, BUNDLE), JSON.stringify({ schema: 1, issue: 1, runs: [] }));
    rmSync(join(repo, `${DIR}P1.txt`));
    const result = check(repo);
    expect(result.code).toBe(1);
    expect(result.out).toContain(`${BUNDLE}: runs: must list at least one run`);
  });

  it("rejects a stale run after the branch's change moved, and passes again after rerun", () => {
    const repo = repoWithRun();
    appendFileSync(join(repo, "src/app.js"), "export const more = 1;\n");
    const stale = `${BUNDLE}: P1: stale, the branch's own change differs from when it ran (its edit, or a merge of main inside or within 3 lines of its hunks; changeHash differs); ${RERUN}\n`;
    expect(check(repo)).toEqual({ code: 1, out: stale });
    expect(evidence(repo, ["rerun"]).code).toBe(0);
    expect(check(repo)).toEqual({ code: 0, out: "evidence ok: 1 run(s) of #1\n" });
  });

  it("rejects a run recorded without changeHash as stale", () => {
    const repo = repoWithRun();
    rewriteRuns(repo, (run) =>
      Object.fromEntries(Object.entries(run).filter(([key]) => key !== "changeHash")),
    );
    expect(check(repo)).toEqual({
      code: 1,
      out: `${BUNDLE}: P1: stale, recorded without changeHash; ${RERUN}\n`,
    });
  });

  it("judges only the branch's own record: another ticket's broken record is never read", () => {
    const repo = repoWithRun();
    mkdirSync(join(repo, ".aletha/evidence/2"));
    writeFileSync(join(repo, ".aletha/evidence/2/evidence.json"), "not json");
    expect(check(repo)).toEqual({ code: 0, out: "evidence ok: 1 run(s) of #1\n" });
  });

  it("rejects a stray file in the record's folder, naming it", () => {
    const repo = repoWithRun();
    writeFileSync(join(repo, `${DIR}notes.md`), "stray\n");
    const result = check(repo);
    expect(result.code).toBe(1);
    expect(result.out).toContain(`  ${DIR}notes.md: unexpected `);
  });

  it("is refused, not passed, without a usable policy, on and off a ticket branch", () => {
    const repo = repoWithRun();
    writeFileSync(join(repo, ".aletha/policy.json"), "{}");
    const refusal =
      "evidence check: the ticket branch prefix (branchPrefix) comes from .aletha/policy.json, which cannot be used:\n";
    const onBranch = check(repo);
    expect(onBranch.code).toBe(1);
    expect(onBranch.out).toContain(refusal);
    git(repo, "switch", "-q", "main");
    writeFileSync(join(repo, ".aletha/policy.json"), "{}");
    const offBranch = check(repo);
    expect(offBranch.code).toBe(1);
    expect(offBranch.out).toContain(refusal);
    expect(offBranch.out).not.toContain("evidence ok");
  });

  it("is refused, not passed, without refs/remotes/origin/main, naming the fetch", () => {
    const repo = repoWithRun();
    git(repo, "update-ref", "-d", "refs/remotes/origin/main");
    const result = check(repo);
    expect(result.code).toBe(1);
    expect(result.out).toContain("fetch it: git fetch origin main");
    expect(result.out).not.toContain("evidence ok");
  });

  it("under the gate the judge's policy names the ticket branch, not the judged tree's own", () => {
    const judge = tempRepo("main");
    const repo = tempRepo("agent/1-probe", "zz/");
    expect(check(repo)).toEqual({
      code: 0,
      out: 'evidence ok: branch "agent/1-probe" is not zz/<N>-…\n',
    });
    expect(check(repo, { ...ENV, ALETHA_GATE_JUDGE: judge })).toEqual({
      code: 1,
      out: `${BUNDLE} is missing; capture each proof criterion: aletha evidence run <P-id> "<claim>" -- <command>\n`,
    });
    const noPolicy = check(repo, { ...ENV, ALETHA_GATE_JUDGE: tempDir() });
    expect(noPolicy.code).toBe(1);
    expect(noPolicy.out).toContain(".aletha/policy.json, which cannot be used:\n");
    expect(check(repo, { ...ENV, ALETHA_GATE_JUDGE: "" }).out).toBe(
      'evidence ok: branch "agent/1-probe" is not zz/<N>-…\n',
    );
    expect(check(repo, { ...ENV, ALETHA_GATE_JUDGE: "." })).toEqual({
      code: 1,
      out: 'evidence check: ALETHA_GATE_JUDGE must be an absolute path, got "."; aletha gate run sets it, outside the gate unset it\n',
    });
  });
});

// The verdict per run on failed, stale and current runs, which Stage 0's `checkRuns` gave too until
// the row `evidence` became this built-in (#403): pinned here on the product alone.
const CASES = join(REPO_ROOT, "fixtures/evidence/cases/valid");
const ISSUE = 7;
/** The change key of the judged branch: the `changeHash` of the shared case `change-hash`. */
const CURRENT = "b".repeat(64);
const OTHER = "c".repeat(64);
const PROBLEM = /^\.aletha\/evidence\/7\/evidence\.json: (P\d+): (stale, )?/;

type Verdict = "failed" | "stale";

/** The verdicts per run id that the product's problem lines give for `runs`. */
function verdicts(
  runs: EvidenceRun[],
  transcriptOf: (run: EvidenceRun) => string,
): Record<string, Verdict[]> {
  const lines = evidenceRunProblems(
    { issue: ISSUE, runs, current: CURRENT, transcriptOf },
    stripVTControlCharacters,
  );
  const byRun: Record<string, Verdict[]> = {};
  for (const line of lines) {
    const [, id, stale] = PROBLEM.exec(line) ?? [];
    if (id === undefined) throw new Error(`a problem line that names no run: ${line}`);
    const verdict: Verdict = stale === undefined ? "failed" : "stale";
    byRun[id] = [...(byRun[id] ?? []), verdict].sort();
  }
  return byRun;
}

/** A run of #7 with `overrides`, current and passing without them. */
function run(id: string, overrides: Partial<EvidenceRun> = {}): EvidenceRun {
  return {
    id,
    claim: `claim of ${id}`,
    command: "grep -q AGENTS.md README.md",
    expectExit: 0,
    exitCode: 0,
    transcript: `.aletha/evidence/7/${id}.txt`,
    sourceHash: "a".repeat(64),
    changeHash: CURRENT,
    ...overrides,
  };
}

/**
 * Local mode: a work tree without Aletha files and without a remote, on `agent/1-probe` from
 * `trunk`, and its local folder under a temp `ALETHA_HOME`, made by hand: a policy with
 * `base: refs/heads/trunk`. `env` sets that home.
 */
function localRepo(): { tree: string; folder: string; env: NodeJS.ProcessEnv } {
  const tree = join(tempDir(), "app");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/app.js"), "export const answer = 42;\n");
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "trunk" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  git(tree, "switch", "-q", "-c", "agent/1-probe");
  const home = join(tempDir(), "home");
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${key.slice(0, 8)}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  const policy = JSON.parse(policyWith("agent/")) as object;
  writeFileSync(
    join(folder, ".aletha/policy.json"),
    JSON.stringify({ ...policy, base: "refs/heads/trunk" }),
  );
  return { tree, folder, env: { ...ENV, ALETHA_HOME: home } };
}

describe("evidence check in the local folder", () => {
  it("local folder: is red on a missing bundle and on a stale run, naming the record there", () => {
    const { tree, folder, env } = localRepo();
    const record = join(folder, BUNDLE);
    expect(check(tree, env)).toEqual({
      code: 1,
      out: `${record} is missing; capture each proof criterion: aletha evidence run <P-id> "<claim>" -- <command>\n`,
    });
    expect(evidence(tree, ["run", "P1", "says hello", "--", "echo hello"], env)).toEqual({
      code: 0,
      out: `✔ P1 exit 0 → ${join(folder, DIR, "P1.txt")}\n`,
    });
    expect(check(tree, env)).toEqual({ code: 0, out: "evidence ok: 1 run(s) of #1\n" });
    expect(git(tree, "status", "--porcelain", "--untracked-files=all")).toBe("");
    appendFileSync(join(tree, "src/app.js"), "export const more = 1;\n");
    expect(check(tree, env)).toEqual({
      code: 1,
      out: `${record}: P1: stale, the branch's own change differs from when it ran (its edit, or a merge of main inside or within 3 lines of its hunks; changeHash differs); ${RERUN}\n`,
    });
  });

  it("local folder: under the gate the local judge's bundle is judged from the work tree", () => {
    const { tree, folder, env } = localRepo();
    expect(evidence(tree, ["run", "P1", "true succeeds", "--", "true"], env).code).toBe(0);
    const gate = { ...env, ALETHA_GATE_JUDGE: folder, ALETHA_GATE_ROOT: tree };
    expect(check(join(tree, "src"), gate)).toEqual({
      code: 0,
      out: "evidence ok: 1 run(s) of #1\n",
    });
    git(tree, "switch", "-q", "trunk");
    expect(check(tree, gate)).toEqual({
      code: 0,
      out: 'evidence ok: branch "trunk" is not agent/<N>-…\n',
    });
  });

  it("local folder: an invalid bundle names the local folder", () => {
    const { tree, folder, env } = localRepo();
    expect(evidence(tree, ["run", "P1", "true succeeds", "--", "true"], env).code).toBe(0);
    writeFileSync(join(folder, DIR, "notes.txt"), "stray\n");
    const stray = check(tree, env);
    expect(stray.code).toBe(1);
    expect(stray.out).toContain(`the evidence bundle in ${folder} is invalid:\n`);
    expect(stray.out).toContain(`${DIR}notes.txt`);
  });

  it("local folder: a relative ALETHA_HOME is refused, naming the variable", () => {
    const { tree } = localRepo();
    expect(check(tree, { ...ENV, ALETHA_HOME: "relative/home" })).toEqual({
      code: 1,
      out: 'evidence check: ALETHA_HOME must be an absolute path, got "relative/home"\n',
    });
  });
});

describe("evidence check: the verdict per run", () => {
  const names = readdirSync(CASES).sort((a, b) => a.localeCompare(b));

  it.each(names)("finds every run stale on the shared case valid/%s but change-hash", (name) => {
    const root = tempDir();
    cpSync(join(CASES, name), join(root, evidenceDir(ISSUE)), { recursive: true });
    const runs = readBundle(root, ISSUE)?.runs ?? [];
    expect(runs.length).toBeGreaterThan(0);
    const result = verdicts(runs, (r) => readFileSync(join(root, r.transcript), "utf8"));
    // Only the case `change-hash` carries the current key; every other run is stale.
    expect(Object.keys(result).length).toBe(name === "change-hash" ? 0 : runs.length);
  });

  it("names failed, stale and current runs", () => {
    const runs = [
      run("P1"),
      run("P2", { exitCode: 2 }),
      run("P3", { expectExit: 1, exitCode: 1 }),
      run("P4", { expectOutput: "^ok$" }),
      run("P5", { expectOutput: "^missing$" }),
      run("P6", { changeHash: OTHER }),
      run("P7", { changeHash: OTHER, exitCode: 1 }),
      run("P8", { changeHash: undefined }),
    ];
    expect(verdicts(runs, () => "\u001b[32mok\u001b[0m\n")).toEqual({
      P2: ["failed"],
      P5: ["failed"],
      P6: ["stale"],
      P7: ["failed", "stale"],
      P8: ["stale"],
    });
  });

  it("finds a run holding the content key of #155 stale", () => {
    expect(verdicts([run("P1", { changeHash: OTHER })], () => "")).toEqual({ P1: ["stale"] });
  });
});
