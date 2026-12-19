import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVIDENCE_ROOT } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureScratchGit, metricsHistory, runCli } from "../testing/index.ts";
import { readChanges } from "./changes.ts";
import { readBundleAt } from "./git.ts";

const {
  ENV,
  advisory,
  bundle,
  cleanup,
  commit,
  csvCells,
  git,
  tempDir,
  tempRepo,
  usage,
  withUsage,
} = metricsHistory();
afterEach(cleanup);

const HEADER =
  "merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens,tokens_by_model,cost_usd,stop_red_rounds,test_red_runs,handoff";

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

/** One rounds file line: a stop with `verdict`, or with `verdict` null a red run before a push. */
function round(verdict: "green" | "red" | "handoff" | null, red: string[] = []) {
  const at = "2026-11-01T08:00:00Z";
  const line =
    verdict === null
      ? { schema: 1, at, source: "pre-push", red }
      : { schema: 1, at, source: "stop", session: "s1", verdict, red };
  return `${JSON.stringify(line)}\n`;
}

function tokenRows(dir: string, ...args: string[]) {
  const { code, stdout, stderr } = metrics(dir, ["--format", "csv", ...args]);
  expect([code, stderr]).toEqual([0, ""]);
  expect(stdout).not.toContain("private-marker");
  return csvCells(stdout).map((cells) => [...cells.slice(2, 4), cells[5], ...cells.slice(14, 17)]);
}

it("advisory attribution: first changed bundle per ID, not ticket, PR, model or date", () => {
  const dir = tempRepo();
  const first = advisory(7, 1);
  const session = usage("s1", 1, 0.5);
  commit(dir, "root", "2026-11-01T09:00:00Z");
  const early = commit(dir, "both tickets (#41)", "2026-11-02T09:00:00Z", {
    ...withUsage(7, first + session + first, "first"),
    ...withUsage(8, usage("s2", 2, 0.6, "kev-1") + advisory(8, 2), "second"),
  });
  const cumulative = session + first + advisory(7, 3);
  const next = commit(dir, "more (#42)", "2026-11-03T09:00:00Z", withUsage(7, cumulative, "more"));
  git(dir, ["revert", "--no-edit", next], "2026-11-04T09:00:00Z");
  git(dir, ["revert", "--no-edit", "HEAD"], "2026-11-05T09:00:00Z");
  commit(dir, "re-import (#43)", "2026-11-06T09:00:00Z", withUsage(7, cumulative, "again"));
  commit(dir, "no PR", "2026-11-07T09:00:00Z", withUsage(7, advisory(7, 4), "new"));
  commit(dir, "replay (#44)", "2026-11-08T09:00:00Z", withUsage(7, first, "replay"));
  const expected = [
    ["41", "change", "7 8", "237", "opus=111;kev-1=126", ""],
    ["42", "change", "7", "118", "opus=111;kev-1=7", ""],
    ["", "revert", "7", "111", "opus=111", "0.5000"],
    ["", "revert", "7", "111", "opus=111", "0.5000"],
    ["43", "change", "7", "111", "opus=111", "0.5000"],
    ["", "change", "7", "7", "kev-1=7", ""],
    ["44", "change", "7", "", "", ""],
  ];
  expect(metrics(dir).stdout).toContain("tokens=not measured (advisory calls already counted)");
  expect(tokenRows(dir)).toEqual(expected);
  expect(tokenRows(dir, "--ref", early)).toEqual(expected.slice(0, 1));
  expect(tokenRows(dir)).toEqual(expected);
});

describe("advisory exclusions", () => {
  const call = advisory(7, 1);
  it.each([
    ["wrong ticket", advisory(41, 1)],
    ["conflicting ID", call + advisory(7, 1, 999)],
    ["malformed", call + "private-marker\n"],
    ["oversized", call],
    ["failing bundle", call],
  ])("ignores %s without claiming later usage", (name, text) => {
    const dir = tempRepo();
    commit(dir, "root", "2026-11-01T09:00:00Z");
    const failing = name === "failing bundle";
    const file = name === "oversized" ? text.padEnd(16 * 1024 * 1024 + 1) : text;
    commit(dir, "bad (#41)", "2026-11-02T09:00:00Z", {
      ...withUsage(7, file, "bad", failing ? 1 : 0),
      ".aletha/.cache/usage/7/usage.jsonl": call + advisory(7, 2),
    });
    commit(dir, "valid (#42)", "2026-11-03T09:00:00Z", withUsage(7, call, "good"));
    expect(tokenRows(dir)).toEqual([
      ["41", "change", failing ? "" : "7", "", "", ""],
      ["42", "change", "7", "7", "kev-1=7", ""],
    ]);
  });

  it("rejects a conflicting later file atomically, retaining the original charge", () => {
    const dir = tempRepo();
    const fresh = advisory(7, 2);
    commit(dir, "root", "2026-11-01T09:00:00Z");
    commit(dir, "first (#41)", "2026-11-02T09:00:00Z", withUsage(7, call, "first"));
    const conflict = fresh + usage("s", 90, 1) + advisory(7, 1, 999);
    commit(dir, "bad (#42)", "2026-11-03T09:00:00Z", withUsage(7, conflict, "bad"));
    commit(dir, "fixed (#43)", "2026-11-04T09:00:00Z", withUsage(7, call + fresh, "fixed"));
    expect(tokenRows(dir)).toEqual([
      ["41", "change", "7", "7", "kev-1=7", ""],
      ["42", "change", "7", "", "", ""],
      ["43", "change", "7", "7", "kev-1=7", ""],
    ]);
  });

  it("distinguishes unknown, zero and known counts with missing usage", () => {
    const dir = tempRepo();
    commit(dir, "root", "2026-11-01T09:00:00Z");
    commit(dir, "unknown (#41)", "2026-11-02T09:00:00Z", withUsage(7, advisory(7, 1, null), "a"));
    commit(dir, "zero (#42)", "2026-11-03T09:00:00Z", withUsage(7, advisory(7, 2, 0, 0), "b"));
    const mixed = usage("s", 1, 1) + advisory(7, 3) + advisory(7, 4, null);
    commit(dir, "mixed (#43)", "2026-11-04T09:00:00Z", withUsage(7, mixed, "c"));
    expect(tokenRows(dir)).toEqual([
      ["41", "change", "7", "", "", ""],
      ["42", "change", "7", "0", "kev-1=0", ""],
      ["43", "change", "7", "118", "opus=111;kev-1=7", ""],
    ]);
    const text = metrics(dir).stdout;
    expect(text).toContain("tokens=not measured (unknown advisory usage)");
    expect(text).toContain("tokens=0\n");
    expect(text).toContain("tokens=118 (incomplete: unknown advisory usage)");
    expect(text).toContain(
      "tokens: 2 of 3 changes, 118 tokens (incomplete: unknown advisory usage)",
    );
    expect(text).not.toMatch(/USD|12345678-9abc/);
  });
});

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
    configureScratchGit({ cwd: clone, env: ENV });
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
    configureScratchGit({ cwd: clone, env: ENV });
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
  const bundleUnder = (root: string, issue: number) => bundle(issue, {}, [], root);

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
