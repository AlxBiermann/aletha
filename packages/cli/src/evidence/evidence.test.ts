import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { EvidenceRun } from "@aletha/core";
import { initScratchGit, runCli } from "../testing/index.ts";
import { readBundle } from "./bundle.ts";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BUNDLE = ".aletha/evidence/1/evidence.json";

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo, and inside
// GitHub Actions GITHUB_HEAD_REF names this ticket's branch, not the temp repo's. An inherited
// ALETHA_* variable (a proof run's marker, the gate's judge) would make `check` pass unread.
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith("GIT_") &&
        !key.startsWith("ALETHA_") &&
        key !== "GITHUB_HEAD_REF" &&
        key !== "GITHUB_ACTIONS",
    ),
  ),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const repos: string[] = [];
afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** This repo's policy with `branchPrefix` replaced, or without it when `prefix` is null. */
function policyWith(prefix: string | null): string {
  const policy = JSON.parse(readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8")) as Record<
    string,
    unknown
  >;
  if (prefix === null) delete policy.branchPrefix;
  else policy.branchPrefix = prefix;
  return `${JSON.stringify(policy, null, 2)}\n`;
}

/**
 * A throwaway repo with one committed source file and a policy whose `branchPrefix` is `prefix`
 * (none when null) on `main`, which `origin/main` also points at, then `branch` checked out.
 */
function tempRepo(branch = "agent/1-probe", prefix: string | null = "agent/"): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-evidence-"));
  repos.push(dir);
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

/** The stored runs of issue 1, read the way the commands read them. */
function runs(repo: string): EvidenceRun[] {
  return readBundle(repo, 1)?.runs ?? [];
}

describe("aletha evidence run", () => {
  it("P1: records a passing run whose transcript file exists", () => {
    const repo = tempRepo();
    const result = evidence(repo, ["run", "P1", "true succeeds", "--", "true"]);
    expect(result).toEqual({ code: 0, out: "✔ P1 exit 0 → .aletha/evidence/1/P1.txt\n" });
    const [run] = runs(repo);
    expect(run).toMatchObject({
      id: "P1",
      claim: "true succeeds",
      command: "true",
      expectExit: 0,
      exitCode: 0,
      transcript: ".aletha/evidence/1/P1.txt",
    });
    expect(run?.sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(join(repo, ".aletha/evidence/1/P1.txt"))).toBe(true);
  });

  it("P2: --expect-exit 1 on a failing command records a passing run with exitCode 1", () => {
    const repo = tempRepo();
    const result = evidence(repo, [
      "run",
      "P2",
      "false fails",
      "--expect-exit",
      "1",
      "--",
      "false",
    ]);
    expect(result).toEqual({ code: 0, out: "✔ P2 exit 1 → .aletha/evidence/1/P2.txt\n" });
    expect(runs(repo)).toMatchObject([{ id: "P2", expectExit: 1, exitCode: 1 }]);
  });

  it("exits 1 when the exit code or the output assertion does not match", () => {
    const repo = tempRepo();
    const wrongExit = evidence(repo, ["run", "P1", "claim", "--", "echo out; exit 3"]);
    expect(wrongExit.code).toBe(1);
    expect(wrongExit.out).toBe("✖ P1 exit 3, expected 0 → .aletha/evidence/1/P1.txt\nout\n");
    const noMatch = evidence(repo, [
      "run",
      "P2",
      "claim",
      "--expect-output",
      "^bye$",
      "--",
      "echo hi",
    ]);
    expect(noMatch.code).toBe(1);
    expect(noMatch.out).toContain("✖ P2 output does not match /^bye$/");
    const match = evidence(repo, [
      "run",
      "P3",
      "claim",
      "--expect-output",
      "^hi$",
      "--",
      "echo hi",
    ]);
    expect(match).toEqual({
      code: 0,
      out: "✔ P3 exit 0, output matches /^hi$/ → .aletha/evidence/1/P3.txt\n",
    });
    expect(runs(repo).map((r) => r.id)).toEqual(["P1", "P2", "P3"]);
  });

  it("replaces the run with the same id and keeps runs ordered by number", () => {
    const repo = tempRepo();
    for (const id of ["P10", "P2", "P1"]) evidence(repo, ["run", id, "claim", "--", "true"]);
    evidence(repo, ["run", "P2", "claim", "--expect-exit", "1", "--", "false"]);
    expect(runs(repo).map((r) => [r.id, r.exitCode])).toEqual([
      ["P1", 0],
      ["P2", 1],
      ["P10", 0],
    ]);
  });

  it("runs at the repo root from a subdirectory, in the normalised proof environment", () => {
    const repo = tempRepo();
    const command =
      'pwd; echo "CI=$CI NO_COLOR=$NO_COLOR run=$ALETHA_EVIDENCE_RUN token=${GH_TOKEN:-none}"';
    const result = evidence(join(repo, "src"), ["run", "P1", "claim", "--", command], {
      ...ENV,
      GH_TOKEN: "secret",
      CI: "",
    });
    expect(result.code).toBe(0);
    const transcript = readFileSync(join(repo, ".aletha/evidence/1/P1.txt"), "utf8");
    expect(transcript.split("\n")[0]).toBe(readCwd(repo));
    expect(transcript).toContain("CI=1 NO_COLOR=1 run=1 token=none");
  });

  it("quotes several command arguments and keeps one argument as a script", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "echo", "it's", "a b"]);
    evidence(repo, ["run", "P2", "claim", "--", "echo a && echo b"]);
    expect(runs(repo).map((r) => r.command)).toEqual(["echo 'it'\\''s' 'a b'", "echo a && echo b"]);
    expect(readFileSync(join(repo, ".aletha/evidence/1/P2.txt"), "utf8")).toBe("a\nb\n");
  });

  it("rejects malformed arguments with the usage and records nothing", () => {
    const repo = tempRepo();
    const cases: [string[], string][] = [
      [["run", "X1", "claim", "--", "true"], 'proof id must look like P1, got "X1"'],
      [["run", "P1", "claim", "true"], "missing `--` before the command"],
      [["run", "P1", " ", "--", "true"], "claim must not be empty"],
      [
        ["run", "P1", "claim", "--expect-exit", "256", "--", "true"],
        "--expect-exit needs an exit code 0-255",
      ],
      [
        ["run", "P1", "claim", "--expect-output", "(", "--", "true"],
        "--expect-output needs a regular expression",
      ],
      [["run", "P1", "claim", "--nope", "--", "true"], "unknown flag --nope"],
      [["run", "P1", "claim", "--"], "command after `--` must not be empty"],
      [
        ["run", "--expect-exit", "1", "P1", "claim", "--", "true"],
        'proof id must look like P1, got "--expect-exit"',
      ],
    ];
    for (const [args, message] of cases) {
      const { code, out } = evidence(repo, args);
      expect(code, args.join(" ")).toBe(1);
      expect(out).toContain(`evidence run: ${message}`);
      expect(out).toContain("usage:");
    }
    expect(existsSync(join(repo, ".aletha/evidence"))).toBe(false);
  });

  it("refuses off a ticket branch, names the policy's branch pattern and ticket.mjs start", () => {
    const repo = tempRepo("main");
    for (const args of [["run", "P1", "claim", "--", "true"], ["rerun"], ["summary"]]) {
      const { code, out } = evidence(repo, args);
      expect(code, args.join(" ")).toBe(1);
      expect(out).toContain("not on a ticket branch (agent/<N>-…)");
      expect(out).toContain("node tools/ticket.mjs start <N>");
    }
    expect(existsSync(join(repo, ".aletha/evidence"))).toBe(false);
  });

  it("takes the branch prefix from the policy, matched literally", () => {
    const bot = tempRepo("bot/12-probe", "bot/");
    expect(evidence(bot, ["run", "P1", "claim", "--", "true"])).toEqual({
      code: 0,
      out: "✔ P1 exit 0 → .aletha/evidence/12/P1.txt\n",
    });
    const other = tempRepo("agent/12-probe", "bot/");
    for (const args of [["run", "P1", "claim", "--", "true"], ["rerun"], ["summary"]]) {
      const { code, out } = evidence(other, args);
      expect(code, args.join(" ")).toBe(1);
      expect(out).toContain(`evidence ${args[0] ?? ""}: not on a ticket branch (bot/<N>-…)`);
    }
    expect(evidence(other, ["rerun", "--check"])).toEqual({
      code: 0,
      out: "evidence: not on a ticket branch (bot/<N>-…), nothing to re-run\n",
    });
    expect(evidence(tempRepo("axb/3-probe", "a.b/"), ["rerun", "--check"]).code).toBe(0);
    expect(existsSync(join(other, ".aletha/evidence"))).toBe(false);
  });

  it("refuses every subcommand without a usable branchPrefix, also rerun --check", () => {
    const missing = tempRepo("agent/1-probe", null);
    const empty = tempRepo("agent/1-probe", "");
    const args = [
      ["run", "P1", "claim", "--", "true"],
      ["rerun"],
      ["rerun", "--check"],
      ["summary"],
    ];
    for (const repo of [missing, empty]) {
      for (const a of args) {
        const { code, out } = evidence(repo, a);
        expect(code, a.join(" ")).toBe(1);
        expect(out).toContain(
          `evidence ${a[0] ?? ""}: the ticket branch prefix (branchPrefix) comes from .aletha/policy.json, which cannot be used:\n  branchPrefix: `,
        );
        expect(out).toContain(
          "fix the policy, then check it from the repo root: aletha policy check",
        );
      }
      expect(existsSync(join(repo, ".aletha/evidence"))).toBe(false);
    }
    rmSync(join(missing, ".aletha/policy.json"));
    const { code, out } = evidence(missing, ["rerun", "--check"]);
    expect(code).toBe(1);
    expect(out).toMatch(/which cannot be used:\n {2}ENOENT: /);
  });

  it("takes the branch from GITHUB_HEAD_REF only inside GitHub Actions", () => {
    const repo = tempRepo("main");
    const actions = { ...ENV, GITHUB_ACTIONS: "true", GITHUB_HEAD_REF: "agent/5-from-ci" };
    expect(evidence(repo, ["run", "P1", "claim", "--", "true"], actions).code).toBe(0);
    expect(existsSync(join(repo, ".aletha/evidence/5/evidence.json"))).toBe(true);
    const local = { ...ENV, GITHUB_HEAD_REF: "agent/6-not-in-ci" };
    expect(evidence(repo, ["run", "P1", "claim", "--", "true"], local).code).toBe(1);
  });

  it("exits 1 with git's message outside a git repository, also for rerun --check", () => {
    const plain = mkdtempSync(join(tmpdir(), "aletha-evidence-"));
    repos.push(plain);
    for (const args of [["run", "P1", "claim", "--", "true"], ["rerun", "--check"], ["summary"]]) {
      const { code, out } = evidence(plain, args);
      expect(code, args.join(" ")).toBe(1);
      expect(out).toMatch(/^evidence \w+: `git symbolic-ref HEAD` failed: /);
    }
  });

  it("refuses an invalid bundle and names every problem at once", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "true"]);
    const [run] = runs(repo);
    writeFileSync(join(repo, ".aletha/evidence/1/notes.md"), "stray\n");
    const broken = [
      { ...run, sourceHash: "abc" },
      { ...run, transcript: "P1.txt" },
    ];
    writeFileSync(join(repo, BUNDLE), JSON.stringify({ schema: 1, issue: 1, runs: broken }));
    for (const args of [["run", "P2", "claim", "--", "true"], ["rerun", "--check"], ["summary"]]) {
      const { code, out } = evidence(repo, args);
      expect(code, args.join(" ")).toBe(1);
      expect(out).toContain(
        [
          `evidence ${args[0] ?? ""}: the evidence bundle is invalid:`,
          `  ${BUNDLE}: runs.0.sourceHash: must be 64 hex characters`,
          `  ${BUNDLE}: runs.1.id: duplicate P1; each proof criterion has one run`,
          `  ${BUNDLE}: runs.1.transcript: must be ".aletha/evidence/1/P1.txt"`,
          "  .aletha/evidence/1/notes.md: unexpected file; a bundle folder holds only evidence.json, review.json, criteria.json, summary.md, usage.jsonl, rounds.jsonl and the P<n>.txt transcripts of its runs",
          "fix or remove the named entries, then capture again",
        ].join("\n"),
      );
    }
  });

  it("accepts a bundle with a valid rounds file and refuses a broken one by line (rounds)", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "true"]);
    const rounds = join(repo, ".aletha/evidence/1/rounds.jsonl");
    const stop =
      '{"schema":1,"at":"2026-12-09T10:00:00.000Z","source":"stop","session":"s","verdict":"red","red":["lint"]}\n';
    writeFileSync(rounds, stop);
    expect(runs(repo).map((r) => r.id)).toEqual(["P1"]);
    writeFileSync(
      rounds,
      `${stop}{"schema":1,"at":"2026-12-09T10:01:00.000Z","source":"pre-push","red":[]}\n`,
    );
    expect(() => readBundle(repo, 1)).toThrow(
      "  .aletha/evidence/1/rounds.jsonl: line 2: red: a red run before a push names its red checks\n",
    );
  });

  it("names a rounds or usage directory as an unexpected entry instead of reading it (rounds)", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "true"]);
    mkdirSync(join(repo, ".aletha/evidence/1/rounds.jsonl"));
    mkdirSync(join(repo, ".aletha/evidence/1/usage.jsonl"));
    const error = (() => {
      try {
        readBundle(repo, 1);
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
      return "";
    })();
    expect(error).toContain("  .aletha/evidence/1/rounds.jsonl: unexpected entry; ");
    expect(error).toContain("  .aletha/evidence/1/usage.jsonl: unexpected entry; ");
    expect(error).not.toContain("EISDIR");
  });

  it("refuses a stray entry at the evidence root in run, rerun --check and check", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "true"]);
    writeFileSync(join(repo, ".aletha/evidence/evil.mjs"), "export default 1;\n");
    writeFileSync(join(repo, ".aletha/evidence/.DS_Store"), "");
    mkdirSync(join(repo, ".aletha/evidence/media"));
    for (const args of [["run", "P2", "claim", "--", "true"], ["rerun", "--check"], ["check"]]) {
      const { code, out } = evidence(repo, args);
      expect(code, args.join(" ")).toBe(1);
      expect(out).toContain(
        [
          `evidence ${args[0] ?? ""}: the evidence bundle is invalid:`,
          "  .aletha/evidence/.DS_Store: unexpected file; .aletha/evidence/ holds only the ticket folders <N>/, each a directory. Fix: remove it: rm .aletha/evidence/.DS_Store",
          "  .aletha/evidence/evil.mjs: unexpected file; .aletha/evidence/ holds only the ticket folders <N>/, each a directory. Fix: remove it: rm .aletha/evidence/evil.mjs",
          "  .aletha/evidence/media: unexpected directory; .aletha/evidence/ holds only the ticket folders <N>/, each a directory. Fix: remove it: rm -r .aletha/evidence/media",
        ].join("\n"),
      );
    }
    rmSync(join(repo, ".aletha/evidence/evil.mjs"));
    rmSync(join(repo, ".aletha/evidence/.DS_Store"));
    rmSync(join(repo, ".aletha/evidence/media"), { recursive: true });
    expect(runs(repo).map((r) => r.id)).toEqual(["P1"]);
    expect(evidence(repo, ["check"]).code).toBe(0);
  });

  it("refuses a stray entry at the evidence root even before the first run", () => {
    const repo = tempRepo();
    mkdirSync(join(repo, ".aletha/evidence"));
    writeFileSync(join(repo, ".aletha/evidence/evil.mjs"), "export default 1;\n");
    const { code, out } = evidence(repo, ["run", "P1", "claim", "--", "true"]);
    expect(code).toBe(1);
    expect(out).toContain("  .aletha/evidence/evil.mjs: unexpected file; ");
    expect(existsSync(join(repo, BUNDLE))).toBe(false);
  });
});

describe("aletha evidence rerun", () => {
  it("P3: --check exits 1 and reports a run as stale after a source file changes", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "true"]);
    expect(evidence(repo, ["rerun", "--check"])).toEqual({
      code: 0,
      out: "✔ P1 exit 0 → .aletha/evidence/1/P1.txt\nevidence: 1 proofs pass, 0 fail\n",
    });
    appendFileSync(join(repo, "src/app.js"), "// changed\n");
    const { code, out } = evidence(repo, ["rerun", "--check"]);
    expect(code).toBe(1);
    expect(out).toContain(
      "stale: P1, the branch's own change differs from when it ran (its edit, or a merge of main inside or within 3 lines of its hunks; changeHash differs)\n",
    );
    // The count comes before the stale summary, so a stale record never ends on the line CI accepts.
    expect(out).toContain(
      "evidence: 1 proofs pass, 0 fail\nevidence: 1 run(s) stale; capture again: aletha evidence rerun\n",
    );
    expect(out.endsWith("evidence: 1 run(s) stale; capture again: aletha evidence rerun\n")).toBe(
      true,
    );
  });

  it("--check reports a run recorded without changeHash as stale, whatever its sourceHash", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "true"]);
    const stripped = runs(repo).map((r) =>
      Object.fromEntries(Object.entries(r).filter(([key]) => key !== "changeHash")),
    );
    writeFileSync(join(repo, BUNDLE), JSON.stringify({ schema: 1, issue: 1, runs: stripped }));
    const { code, out } = evidence(repo, ["rerun", "--check"]);
    expect(code).toBe(1);
    expect(out).toContain("stale: P1, recorded without changeHash\n");
    expect(out).toContain("✔ P1 exit 0");
    expect(evidence(repo, ["rerun"]).code).toBe(0);
    expect(runs(repo)[0]?.changeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(evidence(repo, ["rerun", "--check"]).code).toBe(0);
  });

  it("--check keeps a run current across a merge of main away from its hunk, not next to it", () => {
    const repo = tempRepo();
    // `notes.txt`: 20 lines `note <n>`, line `n` replaced where `edits` names it.
    const notes = (edits: Record<number, string> = {}) =>
      Array.from({ length: 20 }, (_, i) => edits[i + 1] ?? `note ${String(i + 1)}`);
    // `main` gets `notes.txt` as `rows`, origin/main follows, the branch merges it as `ship` does.
    const onMain = (rows: string[]) => {
      git(repo, "switch", "-q", "main");
      writeFileSync(join(repo, "notes.txt"), `${rows.join("\n")}\n`);
      git(repo, "add", "notes.txt");
      git(repo, "commit", "-qm", "main moves");
      git(repo, "update-ref", "refs/remotes/origin/main", "main");
      git(repo, "switch", "-q", "agent/1-probe");
      git(repo, "merge", "-q", "--no-edit", "refs/remotes/origin/main");
    };
    onMain(notes());
    writeFileSync(join(repo, "notes.txt"), `${notes({ 15: "branch's note 15" }).join("\n")}\n`);
    git(repo, "commit", "-qam", "branch");
    evidence(repo, ["run", "P1", "claim", "--", "true"]);
    onMain(notes({ 2: "main's note 2" }));
    expect(evidence(repo, ["rerun", "--check"])).toEqual({
      code: 0,
      out: "✔ P1 exit 0 → .aletha/evidence/1/P1.txt\nevidence: 1 proofs pass, 0 fail\n",
    });
    onMain(notes({ 2: "main's note 2", 12: "main's note 12" }));
    const { code, out } = evidence(repo, ["rerun", "--check"]);
    expect(code).toBe(1);
    expect(out).toContain("stale: P1, the branch's own change differs");
  });

  it("refuses run, rerun and rerun --check without origin/main before any proof runs", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "touch src/p1-ran"]);
    rmSync(join(repo, "src/p1-ran"));
    const before = readFileSync(join(repo, BUNDLE), "utf8");
    const transcript = readFileSync(join(repo, ".aletha/evidence/1/P1.txt"), "utf8");
    git(repo, "update-ref", "-d", "refs/remotes/origin/main");
    for (const args of [
      ["run", "P2", "claim", "--", "touch src/p2-ran"],
      ["rerun"],
      ["rerun", "--check"],
    ]) {
      const { code, out } = evidence(repo, args);
      expect(code, args.join(" ")).toBe(1);
      expect(out, args.join(" ")).toMatch(
        /^evidence (run|rerun): changeHash is keyed to the branch's change against its merge base with refs\/remotes\/origin\/main, which cannot be found: .*; fetch it: git fetch origin main\n$/,
      );
    }
    expect(existsSync(join(repo, "src/p1-ran"))).toBe(false);
    expect(existsSync(join(repo, "src/p2-ran"))).toBe(false);
    expect(readFileSync(join(repo, BUNDLE), "utf8")).toBe(before);
    expect(readFileSync(join(repo, ".aletha/evidence/1/P1.txt"), "utf8")).toBe(transcript);
  });

  it("--check writes nothing and fails on a run that no longer passes", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "test ! -e src/flag"]);
    const before = readFileSync(join(repo, BUNDLE), "utf8");
    writeFileSync(join(repo, "src/flag"), "");
    git(repo, "add", "-A");
    const { code, out } = evidence(repo, ["rerun", "--check"]);
    expect(code).toBe(1);
    expect(out).toContain("✖ P1 exit 1, expected 0");
    expect(out).toContain("stale: P1");
    expect(readFileSync(join(repo, BUNDLE), "utf8")).toBe(before);
  });

  it("updates exit code, transcript and source hash, and exits 1 on a failing run", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "claim", "--", "cat src/app.js"]);
    const [first] = runs(repo);
    writeFileSync(join(repo, "src/app.js"), "changed\n");
    expect(evidence(repo, ["rerun"]).code).toBe(0);
    const [second] = runs(repo);
    expect(second?.sourceHash).not.toBe(first?.sourceHash);
    expect(second?.changeHash).not.toBe(first?.changeHash);
    expect(readFileSync(join(repo, ".aletha/evidence/1/P1.txt"), "utf8")).toBe("changed\n");
    expect(evidence(repo, ["rerun", "--check"]).code).toBe(0);
    rmSync(join(repo, "src/app.js"));
    const failed = evidence(repo, ["rerun"]);
    expect(failed.code).toBe(1);
    expect(runs(repo)[0]?.exitCode).toBe(1);
  });

  it("--check exits 0 off a ticket branch; rerun without a bundle exits 1", () => {
    expect(evidence(tempRepo("main"), ["rerun", "--check"])).toEqual({
      code: 0,
      out: "evidence: not on a ticket branch (agent/<N>-…), nothing to re-run\n",
    });
    const { code, out } = evidence(tempRepo(), ["rerun", "--check"]);
    expect(code).toBe(1);
    expect(out).toContain(`no evidence in ${BUNDLE}`);
  });
});

describe("aletha evidence summary", () => {
  it("P4: output contains every recorded run id", () => {
    const repo = tempRepo();
    evidence(repo, ["run", "P1", "first", "--", "echo one"]);
    evidence(repo, ["run", "P2", "second", "--expect-exit", "1", "--", "false"]);
    evidence(repo, ["run", "P10", "third", "--expect-output", "x", "--", "echo x"]);
    const { code, out } = evidence(repo, ["summary"]);
    expect(code).toBe(0);
    expect(out).toContain("| id | claim | command | result |");
    expect(out).toContain("| P1 | first | `echo one` | ✔ exit 0 |");
    expect(out).toContain("| P2 | second | `false` | ✔ exit 1 |");
    expect(out).toContain("| P10 | third | `echo x` | ✔ exit 0, output matches `/x/` |");
    for (const id of ["P1", "P2", "P10"]) {
      expect(out).toContain(`<details><summary><code>${id}</code> transcript</summary>`);
    }
  });
});

/** This repo's policy with `branchPrefix` `agent/` and `base` set, or without `base` when null. */
function policyWithBase(base: string | null): string {
  const policy = JSON.parse(policyWith("agent/")) as Record<string, unknown>;
  if (base === null) delete policy.base;
  else policy.base = base;
  return `${JSON.stringify(policy, null, 2)}\n`;
}

/**
 * A throwaway repo without a remote: one committed source file and a policy whose `base` is
 * `base` (none when null) on `trunk`, then `agent/1-probe` checked out with one more commit.
 */
function trunkRepo(base: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-evidence-trunk-"));
  repos.push(dir);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/app.js"), "export const answer = 42;\n");
  mkdirSync(join(dir, ".aletha"));
  writeFileSync(join(dir, ".aletha/policy.json"), policyWithBase(base));
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "trunk" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "switch", "-q", "-c", "agent/1-probe");
  writeFileSync(join(dir, "src/app.js"), "export const answer = 43;\n");
  git(dir, "commit", "-qam", "branch");
  return dir;
}

describe("policy base", () => {
  it("records a proof against refs/heads/trunk without a remote and judges it current", () => {
    const repo = trunkRepo("refs/heads/trunk");
    const run = evidence(repo, ["run", "P1", "true succeeds", "--", "true"]);
    expect(run).toEqual({ code: 0, out: "✔ P1 exit 0 → .aletha/evidence/1/P1.txt\n" });
    expect(evidence(repo, ["check"])).toEqual({ code: 0, out: "evidence ok: 1 run(s) of #1\n" });
    const rerun = evidence(repo, ["rerun", "--check"]);
    expect(rerun).toEqual({
      code: 0,
      out: "✔ P1 exit 0 → .aletha/evidence/1/P1.txt\nevidence: 1 proofs pass, 0 fail\n",
    });
    // The branch moves on: the run recorded against trunk's merge base is stale now.
    writeFileSync(join(repo, "src/app.js"), "export const answer = 44;\n");
    const stale = evidence(repo, ["check"]);
    expect(stale.code).toBe(1);
    expect(stale.out).toContain("P1");
  });

  it("measures evidence check under the gate against the judge's base, not the tree's", () => {
    const repo = trunkRepo("refs/heads/trunk");
    expect(evidence(repo, ["run", "P1", "claim", "--", "true"]).code).toBe(0);
    // trunk moves to `judged`: the tree's own base is gone, the judge names the new one.
    git(repo, "branch", "-m", "trunk", "judged");
    const judge = mkdtempSync(join(tmpdir(), "aletha-evidence-judge-"));
    repos.push(judge);
    mkdirSync(join(judge, ".aletha"));
    writeFileSync(join(judge, ".aletha/policy.json"), policyWithBase("refs/heads/judged"));
    const own = evidence(repo, ["check"]);
    expect(own.code).toBe(1);
    expect(own.out).toContain("merge base with refs/heads/trunk, which cannot be found");
    expect(evidence(repo, ["check"], { ...ENV, ALETHA_GATE_JUDGE: judge })).toEqual({
      code: 0,
      out: "evidence ok: 1 run(s) of #1\n",
    });
  });
});

describe("base ref cannot be found", () => {
  it("names refs/remotes/origin/main and its fetch without a base in the policy", () => {
    const repo = trunkRepo("refs/heads/trunk");
    expect(evidence(repo, ["run", "P1", "claim", "--", "true"]).code).toBe(0);
    writeFileSync(join(repo, ".aletha/policy.json"), policyWithBase(null));
    for (const args of [["run", "P2", "claim", "--", "true"], ["rerun", "--check"], ["check"]]) {
      const { code, out } = evidence(repo, args);
      expect(code, args.join(" ")).toBe(1);
      expect(out, args.join(" ")).toMatch(
        /^evidence (run|rerun|check): changeHash is keyed to the branch's change against its merge base with refs\/remotes\/origin\/main, which cannot be found: .*; fetch it: git fetch origin main\n$/,
      );
    }
  });

  it("names the policy's base and the policy when that ref does not exist", () => {
    const repo = trunkRepo("refs/heads/release");
    const before = readFileSync(join(repo, "src/app.js"), "utf8");
    const { code, out } = evidence(repo, ["run", "P1", "claim", "--", "touch src/ran"]);
    expect(code).toBe(1);
    expect(out).toMatch(
      /^evidence run: changeHash is keyed to the branch's change against its merge base with refs\/heads\/release, which cannot be found: .*; create it, or name another ref as base in \.aletha\/policy\.json\n$/,
    );
    expect(existsSync(join(repo, "src/ran"))).toBe(false);
    expect(existsSync(join(repo, BUNDLE))).toBe(false);
    expect(readFileSync(join(repo, "src/app.js"), "utf8")).toBe(before);
  });

  it("names git fetch with the remote and branch of another remote-tracking base", () => {
    const repo = trunkRepo("refs/remotes/upstream/develop");
    const { code, out } = evidence(repo, ["run", "P1", "claim", "--", "true"]);
    expect(code).toBe(1);
    expect(out).toMatch(
      /merge base with refs\/remotes\/upstream\/develop, .*; fetch it: git fetch upstream develop\n$/,
    );
  });
});

/** The physical path of `dir`, as `pwd` prints it inside bash (macOS links /var to /private/var). */
function readCwd(dir: string): string {
  return spawnSync("bash", ["-c", "pwd -P"], { cwd: dir, encoding: "utf8" }).stdout.trim();
}
