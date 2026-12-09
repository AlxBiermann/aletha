import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EVIDENCE_ROOT } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../testing/index.ts";
import { readChanges } from "./changes.ts";
import { readBundleAt } from "./git.ts";

const HEADER =
  "merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens,tokens_by_model,cost_usd,stop_red_rounds,test_red_runs,handoff";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir (symlinks resolved). */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-metrics-")));
  temps.push(dir);
  return dir;
}

/**
 * Environment for git and the CLI: no inherited `GIT_*`, no user or system git config, a fixed
 * identity, and no repository discovery above the temp dirs.
 */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: dirname(realpathSync(tmpdir())),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

/** Runs git in `cwd` at `date` (author and committer); returns trimmed stdout. */
function git(cwd: string, args: readonly string[], date = "2026-11-01T10:00:00Z", input?: string) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    input,
    env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function tempRepo(): string {
  const dir = tempDir();
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "gc.auto", "0"]);
  git(dir, ["config", "maintenance.auto", "false"]);
  return dir;
}

/** Writes `files` in `dir`, commits them all at `date`, returns the SHA. */
function commit(dir: string, message: string, date: string, files: Record<string, string> = {}) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", message], date);
  return git(dir, ["rev-parse", "HEAD"]);
}

/** The files of a bundle for `issue` with one run; `extra` adds files to its folder. */
function bundle(issue: number, run: Record<string, unknown> = {}, extra: string[] = []) {
  const dir = `.aletha/evidence/${String(issue)}/`;
  const json = {
    schema: 1,
    issue,
    runs: [
      {
        id: "P1",
        claim: "it works",
        command: "true",
        expectExit: 0,
        exitCode: 0,
        transcript: `${dir}P1.txt`,
        sourceHash: "b".repeat(64),
        ...run,
      },
    ],
  };
  return {
    [`${dir}evidence.json`]: `${JSON.stringify(json, null, 2)}\n`,
    [`${dir}P1.txt`]: "$ true\n",
    ...Object.fromEntries(extra.map((name) => [`${dir}${name}`, "x\n"])),
  };
}

function metrics(cwd: string, args: readonly string[] = []) {
  const result = runCli(["metrics", "changes", ...args], { cwd, env: ENV });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Root, a change with a passing bundle, one with an invalid bundle, its revert, the re-land. */
function squashHistory(dir: string) {
  commit(dir, "root", "2026-10-31T23:00:00+02:00");
  const a = commit(dir, "feat: a (#1)", "2026-11-01T09:00:00+01:00", bundle(1));
  const b = commit(dir, 'feat: b, with "quotes" (#2)', "2026-11-02T09:00:00Z", {
    ...bundle(2, {}, ["notes.md"]),
  });
  git(dir, ["revert", "--no-edit", b], "2026-11-03T09:00:00Z");
  const revert = git(dir, ["rev-parse", "HEAD"]);
  git(dir, ["revert", "--no-edit", revert], "2026-11-04T09:00:00Z");
  const reland = git(dir, ["rev-parse", "HEAD"]);
  return { a, b, revert, reland };
}

/** One usage file line: session `session`, one model with `input` tokens plus 110 more. */
function usage(session: string, input: number, cost: number | null, model = "opus") {
  return `${JSON.stringify({
    schema: 1,
    session,
    harness: "omp",
    at: "2026-11-01T08:00:00.000Z",
    models: [{ model, input, output: 10, cacheRead: 100, cacheWrite: 0, cost }],
  })}\n`;
}

/** One rounds file line: a stop with `verdict`, or with `verdict` null a red run before a push. */
function round(verdict: "green" | "red" | "handoff" | null, red: string[] = []) {
  const at = "2026-11-01T08:00:00Z";
  const line =
    verdict === null
      ? { schema: 1, at, source: "pre-push", red }
      : { schema: 1, at, source: "stop", session: "s1", verdict, red };
  return `${JSON.stringify(line)}\n`;
}

describe("aletha metrics changes", () => {
  it("prints a squash history as CSV, re-landing a reverted revert", () => {
    const dir = tempRepo();
    const { a, b, revert, reland } = squashHistory(dir);
    const { code, stdout, stderr } = metrics(dir, ["--format", "csv"]);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toBe(
      [
        HEADER,
        `2026-11-01T08:00:00Z,${a},1,change,yes,1,no,,,,,,,,,,,,,`,
        `2026-11-02T09:00:00Z,${b},2,change,invalid,,no,,,,,,,,,,,,,`,
        `2026-11-03T09:00:00Z,${revert},,revert,no,,no,${reland},,,,,,,,,,,,`,
        `2026-11-04T09:00:00Z,${reland},,revert,invalid,,no,,,,,,,,,,,,,`,
        "",
      ].join("\n"),
    );
  });

  it("fills tokens, tokens_by_model and cost_usd from the usage files of passing bundles", () => {
    const dir = tempRepo();
    const file = ".aletha/evidence/1/usage.jsonl";
    commit(dir, "root", "2026-10-31T23:00:00Z");
    const a = commit(dir, "feat: a (#1)", "2026-11-01T09:00:00Z", {
      ...bundle(1),
      [file]: usage("s1", 1, 0.5) + usage("s2", 2, 0.25) + usage("s1", 3, 0.75),
    });
    const b = commit(dir, "feat: b (#2)", "2026-11-02T09:00:00Z", {
      ...bundle(2, {}, ["notes.md"]),
      ".aletha/evidence/2/usage.jsonl": usage("s3", 5, 1),
    });
    const c = commit(dir, "feat: c (#3)", "2026-11-03T09:00:00Z", bundle(3));
    const csv = metrics(dir, ["--format", "csv"]).stdout.split("\n");
    expect(csv.slice(1, 4)).toEqual([
      `2026-11-01T09:00:00Z,${a},1,change,yes,1,no,,,,,,,,225,opus=225,1.0000,,,`,
      `2026-11-02T09:00:00Z,${b},2,change,invalid,,no,,,,,,,,,,,,,`,
      `2026-11-03T09:00:00Z,${c},3,change,yes,3,no,,,,,,,,,,,,,`,
    ]);
    const text = metrics(dir).stdout.split("\n");
    expect(text[0]).toMatch(/ reverted_by=- tokens=225$/);
    expect(text[1]).toMatch(/ reverted_by=-$/);
    expect(text[4]).toBe("tokens: 1 of 3 changes, 225 tokens, 1.0000 USD");
  });

  it("sums tokens over the passing bundles of one commit; a session without cost; an invalid file", () => {
    const dir = tempRepo();
    commit(dir, "root", "2026-10-31T23:00:00Z");
    const a = commit(dir, "feat: a and b (#1)", "2026-11-01T09:00:00Z", {
      ...bundle(1),
      ".aletha/evidence/1/usage.jsonl": usage("s1", 1, 0.1),
      ...bundle(2),
      ".aletha/evidence/2/usage.jsonl": usage("s2", 2, 0.2, "sonnet"),
    });
    const b = commit(dir, "feat: c (#3)", "2026-11-02T09:00:00Z", {
      ...bundle(3),
      ".aletha/evidence/3/usage.jsonl": usage("s3", 3, null),
    });
    const c = commit(dir, "feat: d (#4)", "2026-11-03T09:00:00Z", {
      ...bundle(4),
      ".aletha/evidence/4/usage.jsonl": "not json\n",
    });
    expect(metrics(dir, ["--format", "csv"]).stdout.split("\n").slice(1, 4)).toEqual([
      `2026-11-01T09:00:00Z,${a},1,change,yes,1 2,no,,,,,,,,223,opus=111;sonnet=112,0.3000,,,`,
      `2026-11-02T09:00:00Z,${b},3,change,yes,3,no,,,,,,,,113,opus=113,,,,`,
      `2026-11-03T09:00:00Z,${c},4,change,yes,4,no,,,,,,,,,,,,,`,
    ]);
    expect(metrics(dir).stdout.split("\n")[4]).toBe(
      "tokens: 2 of 3 changes, 336 tokens, cost not measured (a session without one)",
    );
  });

  it("fills stop_red_rounds, test_red_runs and handoff from the rounds files of passing bundles", () => {
    const dir = tempRepo();
    const rounds = (n: number) => `.aletha/evidence/${String(n)}/rounds.jsonl`;
    commit(dir, "root", "2026-10-31T23:00:00Z");
    const a = commit(dir, "feat: a (#1)", "2026-11-01T09:00:00Z", {
      ...bundle(1),
      [rounds(1)]: round("red", ["lint", "test"]) + round("handoff", ["lint"]) + round("green"),
      ...bundle(2),
      [rounds(2)]: round(null, ["test"]) + round("red", ["typecheck"]),
    });
    const b = commit(dir, "feat: b (#3)", "2026-11-02T09:00:00Z", {
      ...bundle(3, { exitCode: 1 }),
      [rounds(3)]: round("red", ["test"]),
    });
    const c = commit(dir, "feat: c (#4)", "2026-11-03T09:00:00Z", {
      ...bundle(4),
      [rounds(4)]: `${round("red", ["test"])}not json\n`,
    });
    const d = commit(dir, "feat: d (#5)", "2026-11-04T09:00:00Z", {
      ...bundle(5),
      [rounds(5)]: round("green"),
    });
    const csv = metrics(dir, ["--format", "csv"]).stdout.split("\n");
    expect(csv.slice(1, 5)).toEqual([
      `2026-11-01T09:00:00Z,${a},1,change,yes,1 2,no,,,,,,,,,,,3,2,1`,
      `2026-11-02T09:00:00Z,${b},3,change,invalid,,no,,,,,,,,,,,,,`,
      `2026-11-03T09:00:00Z,${c},4,change,yes,4,no,,,,,,,,,,,,,`,
      `2026-11-04T09:00:00Z,${d},5,change,yes,5,no,,,,,,,,,,,0,0,0`,
    ]);
    const text = metrics(dir).stdout.split("\n");
    expect(text[0]).toMatch(/ reverted_by=- red_rounds=3 test_red=2$/);
    expect(text[1]).toMatch(/ reverted_by=-$/);
    expect(text[2]).toMatch(/ reverted_by=-$/);
    expect(text[3]).toMatch(/ reverted_by=- red_rounds=0 test_red=0$/);
    expect(text[6]).toBe(
      "rounds: 2 of 4 changes, 3 red stop rounds, 2 red test runs, 1 hand-overs",
    );
  });

  it("counts every round again when a later commit modifies the same bundle", () => {
    const dir = tempRepo();
    const file = ".aletha/evidence/1/rounds.jsonl";
    commit(dir, "root", "2026-10-31T23:00:00Z");
    commit(dir, "feat: a (#1)", "2026-11-01T09:00:00Z", {
      ...bundle(1),
      [file]: round("red", ["test"]),
    });
    commit(dir, "fix: a again (#2)", "2026-11-02T09:00:00Z", {
      ...bundle(1, { sourceHash: "c".repeat(64) }),
      [file]: round("red", ["test"]) + round("handoff", ["lint"]),
    });
    const csv = metrics(dir, ["--format", "csv"]).stdout.split("\n");
    expect(csv.slice(1, 3).map((line) => line.split(",").slice(-3).join(","))).toEqual([
      "1,1,0",
      "2,1,1",
    ]);
  });

  it("reads no usage or rounds file above 16 MiB, and one of exactly 16 MiB", () => {
    const dir = tempRepo();
    const limit = 16 * 1024 * 1024;
    commit(dir, "root", "2026-10-31T23:00:00Z");
    const over = commit(dir, "feat: a (#1)", "2026-11-01T09:00:00Z", {
      ...bundle(1),
      ".aletha/evidence/1/usage.jsonl": "u".repeat(limit + 1),
      ".aletha/evidence/1/rounds.jsonl": "r".repeat(limit + 1),
    });
    const exact = commit(dir, "feat: b (#2)", "2026-11-02T09:00:00Z", {
      ...bundle(2),
      ".aletha/evidence/2/usage.jsonl": "u".repeat(limit),
      ".aletha/evidence/2/rounds.jsonl": "r".repeat(limit),
    });
    const tooLarge = readBundleAt(over, ".aletha/evidence/1/", dir);
    expect([tooLarge?.usage?.(), tooLarge?.rounds?.()]).toEqual([null, null]);
    const atLimit = readBundleAt(exact, ".aletha/evidence/2/", dir);
    expect([atLimit?.usage?.()?.length, atLimit?.rounds?.()?.length]).toEqual([limit, limit]);
    expect(metrics(dir, ["--format", "csv"]).stdout.split("\n")[1]).toMatch(/,1,no,(,){12}$/);
  });

  it("reads a merge-commit history along the first parent, with the PR's whole diff", () => {
    const dir = tempRepo();
    commit(dir, "root", "2026-11-01T09:00:00Z");
    git(dir, ["switch", "-q", "-c", "feature"]);
    commit(dir, "wip: d", "2026-11-02T09:00:00Z", bundle(4));
    commit(dir, "wip: d more", "2026-11-02T10:00:00Z", { "d.txt": "d\n" });
    git(dir, ["switch", "-q", "main"]);
    commit(dir, "chore: e", "2026-11-02T11:00:00Z", { "e.txt": "e\n" });
    git(
      dir,
      ["merge", "-q", "--no-ff", "-m", "Merge pull request #4 from acme/d", "feature"],
      "2026-11-03T09:00:00Z",
    );
    const merge = git(dir, ["rev-parse", "HEAD"]);
    const { code, stdout } = metrics(dir);
    expect(code).toBe(0);
    expect(stdout.split("\n").slice(0, 3)).toEqual([
      expect.stringMatching(/^2026-11-02T11:00:00Z [0-9a-f]{7} - change evidence=no /),
      `2026-11-03T09:00:00Z ${merge.slice(0, 7)} #4 change evidence=yes media=no reverted_by=-`,
      "2 changes, 1 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
    ]);
  });

  it("reads --ref and refuses an unknown one", () => {
    const dir = tempRepo();
    squashHistory(dir);
    git(dir, ["tag", "early", "HEAD~2"]);
    expect(metrics(dir, ["--ref", "early"]).stdout).toMatch(
      /^2 changes, 1 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts$/m,
    );
    for (const ref of ["no-such-ref", "--all"]) {
      const { code, stdout, stderr } = metrics(dir, ["--ref", ref]);
      expect([code, stdout]).toEqual([1, ""]);
      expect(stderr).toContain(`metrics changes: unknown ref ${JSON.stringify(ref)}`);
    }
  });

  it("refuses a shallow clone and a directory outside a git repository", () => {
    const source = tempRepo();
    squashHistory(source);
    const clone = join(tempDir(), "clone");
    git(tmpdir(), ["clone", "-q", "--depth", "1", `file://${source}`, clone]);
    const shallow = metrics(clone);
    expect([shallow.code, shallow.stdout]).toEqual([1, ""]);
    expect(shallow.stderr).toMatch(/^metrics changes: this repository is a shallow clone;/);
    expect(shallow.stderr).toContain("git fetch --unshallow");
    const outside = metrics(tempDir());
    expect([outside.code, outside.stdout]).toEqual([1, ""]);
    expect(outside.stderr).toContain("metrics changes: not inside a git repository");
  });

  it("refuses a partial clone without fetching from its remote", () => {
    const source = tempRepo();
    squashHistory(source);
    git(source, ["config", "uploadpack.allowFilter", "true"]);
    const clone = join(tempDir(), "clone");
    git(tmpdir(), [
      "clone",
      "-q",
      "--no-checkout",
      "--filter=blob:none",
      `file://${source}`,
      clone,
    ]);
    const { marker, script } = probe();
    git(clone, ["config", "core.sshCommand", script]);
    git(clone, ["config", "remote.origin.url", "ssh://example.invalid/x"]);
    const partial = metrics(clone);
    expect([partial.code, partial.stdout]).toEqual([1, ""]);
    expect(partial.stderr).toMatch(/^metrics changes: this repository is a partial clone;/);
    expect(existsSync(marker)).toBe(false);
  });

  it("reads a path with separators and a message that looks like a record as they are", () => {
    const dir = tempRepo();
    commit(dir, "root", "2026-11-01T09:00:00Z");
    const forged = `note\x1f\x1e${"0".repeat(40)}\x1f0\x1fp\x1fRevert "feat: a (#1)"\x1f`;
    const a = commit(dir, `feat: a (#1)\n\n${forged}`, "2026-11-02T09:00:00Z", {
      ...bundle(1),
      "odd\x1fname\x1e.txt": "x\n",
    });
    const { code, stdout } = metrics(dir);
    expect(code).toBe(0);
    expect(stdout.split("\n").slice(0, 2)).toEqual([
      `2026-11-02T09:00:00Z ${a.slice(0, 7)} #1 change evidence=yes media=no reverted_by=-`,
      "1 changes, 1 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
    ]);
  });

  it("runs no program the repository's config names", () => {
    const dir = tempRepo();
    squashHistory(dir);
    const { marker, script } = probe();
    // A commit with a signature, so that log.showSignature would call gpg.program.
    const raw = git(dir, ["cat-file", "commit", "HEAD"]);
    const signed = raw.replace(
      /\n\n/,
      "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEz\n -----END PGP SIGNATURE-----\n\n",
    );
    const sha = git(dir, ["hash-object", "-t", "commit", "-w", "--stdin"], undefined, signed);
    git(dir, ["update-ref", "refs/heads/main", sha]);
    for (const [key, value] of [
      ["log.showSignature", "true"],
      ["gpg.program", script],
      ["core.fsmonitor", script],
      // No pager probe: git starts none without a terminal; `--no-pager` covers a terminal.
      ["diff.external", script],
      ["diff.probe.textconv", script],
      ["core.attributesFile", join(dir, ".git/probe-attributes")],
      ["diff.relative", "true"],
      ["i18n.logOutputEncoding", "ISO-8859-1"],
    ] as const) {
      git(dir, ["config", key, value]);
    }
    writeFileSync(join(dir, ".git/probe-attributes"), "* diff=probe\n");
    mkdirSync(join(dir, "sub"));
    const { code, stdout } = metrics(join(dir, "sub"));
    expect(code).toBe(0);
    expect(stdout).toMatch(
      /^2 changes, 1 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts$/m,
    );
    expect(existsSync(marker)).toBe(false);
  });
});

/** A script that records each call in `marker` and fails; `marker` exists only once it ran. */
function probe() {
  const marker = join(tempDir(), "ran");
  const script = join(tempDir(), "probe.sh");
  writeFileSync(script, `#!/bin/sh\necho "$0 $*" >> '${marker}'\nexit 1\n`);
  chmodSync(script, 0o755);
  return { marker, script };
}

/** A run on `branch` created at `createdAt` with `conclusions` as its attempts. */
const snapshotRun = (id: number, branch: string, createdAt: string, conclusions: string[]) => ({
  id,
  workflow: ".github/workflows/gate.yml",
  event: "pull_request",
  headSha: String(id).repeat(40).slice(0, 40),
  headBranch: branch,
  createdAt,
  attempts: conclusions.map((conclusion, i) => ({
    attempt: i + 1,
    conclusion,
    startedAt: createdAt,
  })),
});

/**
 * A snapshot of `squashHistory`: PR #9 merged as commit `a` (matched by commit, not by `a`'s
 * `#1`), with a run re-run from failure to success and a first commit 1.5 h before `a`; PR #2 of
 * an unknown merge commit (matched by number) without a first commit, with a failed run, and a
 * run on its branch after the merge (left out). With `jobSeconds`, every attempt has one job of
 * that length; without, the snapshot holds no job data (as one written before jobs were fetched).
 */
function writeSnapshot(a: string, jobSeconds: number | null = null): string {
  const pull = (number: number, branch: string, createdAt: string, mergedAt: string) => ({
    number,
    headRefName: branch,
    headSha: "1".repeat(40),
    createdAt,
    mergedAt,
    mergeCommit: number === 9 ? a : "e".repeat(40),
    firstCommitAt: number === 9 ? "2026-11-01T06:30:00Z" : null,
  });
  const file = join(tempDir(), "github.json");
  const document = {
    schema: 1,
    repo: "acme/widgets",
    since: "2026-10-31",
    fetchedAt: "2026-11-05T00:00:00Z",
    pulls: [
      pull(2, "agent/2-b", "2026-11-01T12:00:00Z", "2026-11-02T09:00:00Z"),
      pull(9, "agent/9-a", "2026-11-01T07:00:00Z", "2026-11-01T08:00:00Z"),
    ],
    runs: [
      snapshotRun(1, "agent/9-a", "2026-11-01T07:10:00Z", ["failure", "success"]),
      snapshotRun(2, "agent/2-b", "2026-11-01T13:00:00Z", ["failure"]),
      snapshotRun(3, "agent/2-b", "2026-11-02T10:00:00Z", ["success"]),
    ].map((run) =>
      jobSeconds === null
        ? run
        : {
            ...run,
            attempts: run.attempts.map((attempt) => {
              const end = Date.parse(attempt.startedAt) + jobSeconds * 1000;
              const completedAt = new Date(end).toISOString().replace(".000Z", "Z");
              return {
                ...attempt,
                jobs: [{ name: "gate", startedAt: attempt.startedAt, completedAt }],
              };
            }),
          },
    ),
  };
  writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
  return file;
}

describe("aletha metrics changes --github", () => {
  it("fills the CI counts and lead times of the changes whose PR the snapshot has; ci_minutes stays empty without job data, and says why", () => {
    const dir = tempRepo();
    const { a, b, revert, reland } = squashHistory(dir);
    const file = writeSnapshot(a);
    const csv = metrics(dir, ["--format", "csv", "--github", file]);
    expect([csv.code, csv.stderr]).toEqual([0, ""]);
    expect(csv.stdout).toBe(
      [
        HEADER,
        `2026-11-01T08:00:00Z,${a},1,change,yes,1,no,,2026-11-01T06:30:00Z,2026-11-01T07:00:00Z,1.5,2,1,,,,,,,`,
        `2026-11-02T09:00:00Z,${b},2,change,invalid,,no,,,2026-11-01T12:00:00Z,,1,0,,,,,,,`,
        `2026-11-03T09:00:00Z,${revert},,revert,no,,no,${reland},,,,,,,,,,,,`,
        `2026-11-04T09:00:00Z,${reland},,revert,invalid,,no,,,,,,,,,,,,,`,
        "",
      ].join("\n"),
    );
    const text = metrics(dir, ["--github", file]).stdout.split("\n");
    expect(text[0]).toBe(
      "github snapshot: acme/widgets from 2026-10-31, fetched 2026-11-05T00:00:00Z; not compared: no GitHub origin remote",
    );
    expect(text.slice(1, 4).map((line) => line.replace(/^.* reverted_by=\S+ /, ""))).toEqual([
      "ci_runs=2 ci_flaky_runs=1 lead_time_hours=1.5 ci_minutes=-",
      "ci_runs=1 ci_flaky_runs=0 lead_time_hours=- ci_minutes=-",
      "ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-",
    ]);
    expect(text.slice(-5)).toEqual([
      "tokens: 0 of 2 changes (none has a valid usage file in a passing bundle)",
      "not measured: rounds (no change has a valid rounds file in a passing bundle)",
      "lead time: 1 of 2 changes; 0 without a snapshot PR, 1 without a first commit, 0 skipped (started after the merge)",
      "not measured: ci_minutes (the snapshot holds no job data; write it again with `aletha metrics fetch`)",
      "",
    ]);
  });

  it("fills ci_minutes from the jobs of every attempt of the PR's runs", () => {
    const dir = tempRepo();
    const { a, b } = squashHistory(dir);
    const file = writeSnapshot(a, 90);
    const csv = metrics(dir, ["--format", "csv", "--github", file]).stdout.split("\n");
    expect(csv.slice(1, 3)).toEqual([
      `2026-11-01T08:00:00Z,${a},1,change,yes,1,no,,2026-11-01T06:30:00Z,2026-11-01T07:00:00Z,1.5,2,1,3.0,,,,,,`,
      `2026-11-02T09:00:00Z,${b},2,change,invalid,,no,,,2026-11-01T12:00:00Z,,1,0,1.5,,,,,,`,
    ]);
    const text = metrics(dir, ["--github", file]).stdout.split("\n");
    expect(text[1]).toMatch(/ ci_minutes=3\.0$/);
    expect(text.slice(-2)).toEqual([
      "ci minutes: 2 of 2 changes; 0 without their runs in the snapshot, 0 with a run without job data",
      "",
    ]);
  });

  it("prints the tokens and rounds lines and the not-measured line when --github is absent", () => {
    const dir = tempRepo();
    const { a } = squashHistory(dir);
    const { stdout } = metrics(dir, ["--ref", a]);
    expect(stdout).toBe(
      [
        `2026-11-01T08:00:00Z ${a.slice(0, 7)} #1 change evidence=yes media=no reverted_by=-`,
        "1 changes, 1 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
        "tokens: 0 of 1 changes (none has a valid usage file in a passing bundle)",
        "not measured: rounds (no change has a valid rounds file in a passing bundle)",
        "not measured: started_at, opened_at, lead_time_hours, ci_runs, ci_flaky_runs, ci_minutes (need the GitHub API)",
        "",
      ].join("\n"),
    );
  });

  it("refuses a snapshot of another repository and an invalid one, before reading git", () => {
    const dir = tempRepo();
    const { a } = squashHistory(dir);
    const file = writeSnapshot(a);
    git(dir, ["remote", "add", "origin", "https://github.com/acme/gadgets"]);
    const other = metrics(dir, ["--github", file]);
    expect([other.code, other.stdout]).toEqual([1, ""]);
    expect(other.stderr.split("\n")[0]).toBe(
      "metrics changes: the snapshot is of acme/widgets, but the origin remote is acme/gadgets",
    );
    const invalid = join(tempDir(), "invalid.json");
    writeFileSync(invalid, JSON.stringify({ schema: 2 }));
    const bad = metrics(tempDir(), ["--github", invalid]);
    expect([bad.code, bad.stdout]).toEqual([1, ""]);
    expect(bad.stderr).toContain("\nschema: Invalid input: expected 1\n");
    expect(bad.stderr).not.toContain("not inside a git repository");
  });
});

describe("former evidence root", () => {
  // A stand-in for a root the evidence lived under before it moved (`.aletha/evidence/` after #449).
  const FORMER = ".former/evidence/";

  // `readChanges` runs in this process: no inherited `GIT_*` or user config may steer its git.
  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
    }
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** The files of a passing bundle of `issue` under `root`, its transcript under that root too. */
  function bundleUnder(root: string, issue: number) {
    const dir = `${root}${String(issue)}/`;
    const run = { id: "P1", claim: "it works", command: "true", expectExit: 0, exitCode: 0 };
    const json = {
      schema: 1,
      issue,
      runs: [{ ...run, transcript: `${dir}P1.txt`, sourceHash: "b".repeat(64) }],
    };
    return {
      [`${dir}evidence.json`]: `${JSON.stringify(json, null, 2)}\n`,
      [`${dir}P1.txt`]: "$ true\n",
    };
  }

  it("former evidence root: each merge keeps its own bundle across a commit that moves the root", () => {
    const dir = tempRepo();
    commit(dir, "root", "2026-11-01T09:00:00Z");
    commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", bundleUnder(FORMER, 1));
    commit(dir, "feat: b (#2)", "2026-11-03T09:00:00Z", bundleUnder(FORMER, 2));
    rmSync(join(dir, ".former"), { recursive: true });
    const moved = { ...bundleUnder(EVIDENCE_ROOT, 1), ...bundleUnder(EVIDENCE_ROOT, 2) };
    commit(dir, "chore: move the evidence root (#3)", "2026-11-04T09:00:00Z", moved);
    commit(dir, "feat: d (#4)", "2026-11-05T09:00:00Z", bundleUnder(EVIDENCE_ROOT, 4));
    // The same record under both roots in one tree counts once, under the current root.
    const twice = { ...bundleUnder(FORMER, 5), ...bundleUnder(EVIDENCE_ROOT, 5) };
    commit(dir, "feat: e (#5)", "2026-11-06T09:00:00Z", twice);
    const columns = (roots: readonly string[]) =>
      readChanges("main", dir, roots).rows.map((r) => [r.pr, r.evidence, r.evidenceIssues]);
    expect(columns([EVIDENCE_ROOT, FORMER])).toEqual([
      [1, "yes", [1]],
      [2, "yes", [2]],
      [3, "no", []],
      [4, "yes", [4]],
      [5, "yes", [5]],
    ]);
    // Only the current root: the merges before the move lose their evidence to the move commit.
    expect(columns([EVIDENCE_ROOT])).toEqual([
      [1, "no", []],
      [2, "no", []],
      [3, "yes", [1, 2]],
      [4, "yes", [4]],
      [5, "yes", [5]],
    ]);
  });
});
