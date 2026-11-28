import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { POLICY_FILE, loadPolicy } from "../../lib/policy.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { changeKey } from "../../lib/change-key.mjs";
import { branchFiles, hashEntries, worktreeObjects } from "../../lib/source-hash.mjs";
import { SUMMARY_HINT } from "../../ticket/summary.mjs";
import { check, checkRuns } from "./evidence.mjs";

const HASH = "a".repeat(64);

/** The content key of #155 (no tool computes it since #269), on a branch without a submodule. */
const contentKey = (root) =>
  hashEntries(
    worktreeObjects(branchFiles(root), root).map(({ path, oid }) => ({
      path,
      oid: oid ?? "deleted",
    })),
  );

function bundle(runOverrides = {}) {
  return {
    schema: 1,
    issue: 7,
    runs: [
      {
        id: "P1",
        claim: "README names AGENTS.md",
        command: "grep -q AGENTS.md README.md",
        expectExit: 0,
        exitCode: 0,
        transcript: ".aletha/evidence/7/P1.txt",
        sourceHash: HASH,
        changeHash: HASH,
        ...runOverrides,
      },
    ],
  };
}

const transcriptOf = () => "ok\n";

describe("checkRuns", () => {
  it("accepts a current bundle", () => {
    expect(checkRuns({ issue: 7, bundle: bundle(), current: HASH, transcriptOf })).toEqual([]);
  });

  it("reports a run whose changeHash is not the change key now as stale, naming the re-run", () => {
    const errors = checkRuns({
      issue: 7,
      bundle: bundle({ changeHash: "b".repeat(64) }),
      current: HASH,
      transcriptOf,
    });
    expect(errors).toEqual([
      ".aletha/evidence/7/evidence.json: P1: stale, the branch's own change differs from when it ran (its edit, or a merge of main inside or within 3 lines of its hunks; changeHash differs); re-run: node tools/evidence.mjs rerun",
    ]);
  });

  it("reports a run without changeHash as stale", () => {
    const errors = checkRuns({
      issue: 7,
      bundle: bundle({ changeHash: undefined }),
      current: HASH,
      transcriptOf,
    });
    expect(errors).toEqual([
      ".aletha/evidence/7/evidence.json: P1: stale, recorded without changeHash; re-run: node tools/evidence.mjs rerun",
    ]);
  });

  it("keeps a run with the current changeHash current whatever its sourceHash", () => {
    const old = bundle({ sourceHash: "c".repeat(64) });
    expect(checkRuns({ issue: 7, bundle: old, current: HASH, transcriptOf })).toEqual([]);
  });

  it("reports a run holding the content key of #155 as stale", () => {
    const content = bundle({ changeHash: "c".repeat(64) });
    expect(checkRuns({ issue: 7, bundle: content, current: HASH, transcriptOf })).toEqual([
      expect.stringContaining("P1: stale, the branch's own change differs from when it ran"),
    ]);
  });

  it("reports a wrong exit code and accepts an expected failure", () => {
    const wrong = checkRuns({
      issue: 7,
      bundle: bundle({ exitCode: 1 }),
      current: HASH,
      transcriptOf,
    });
    expect(wrong).toEqual([expect.stringContaining("P1: exit 1, expected 0")]);
    const expected = bundle({ expectExit: 1, exitCode: 1 });
    expect(checkRuns({ issue: 7, bundle: expected, current: HASH, transcriptOf })).toEqual([]);
  });

  it("re-checks the output assertion against the transcript", () => {
    const asserted = bundle({ expectOutput: "^yes$" });
    const errors = checkRuns({ issue: 7, bundle: asserted, current: HASH, transcriptOf });
    expect(errors).toEqual([expect.stringContaining("P1: output does not match /^yes$/")]);
  });
});

describe("checkRuns: a suite-running proof", () => {
  it("refuses a stored `pnpm gate` run expecting exit 0, naming the run id, the command and the re-capture, and nothing else about it", () => {
    const whole = bundle({ command: "pnpm gate", changeHash: undefined, exitCode: 1 });
    const errors = checkRuns({ issue: 7, bundle: whole, current: HASH, transcriptOf });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      /^\.aletha\/evidence\/7\/evidence\.json: P1: runs the test suite on this tree \(`pnpm gate`\), which the exec gate already runs once; re-capture it with node tools\/evidence\.mjs run P1 "<claim>" -- <command>, the command: `pnpm gate --phase static` \(every static check\) or specific tests by path: /,
    );
  });

  it("names the --only list without test for a gate that selects it", () => {
    const only = bundle({ command: "CI=1 pnpm gate --only lint,test 2>&1" });
    const errors = checkRuns({ issue: 7, bundle: only, current: HASH, transcriptOf });
    expect(errors).toEqual([
      expect.stringContaining(
        'P1: runs the test suite on this tree (`pnpm gate --only lint,test`), which the exec gate already runs once; re-capture it with node tools/evidence.mjs run P1 "<claim>" -- <command>, the command: `pnpm gate --only lint` (the same list without test)',
      ),
    ]);
  });

  it("accepts a static gate, a gate inside a with-copy.mjs command, and a test-selecting gate expected to fail", () => {
    const accepted = [
      { command: "pnpm gate --phase static" },
      {
        command:
          "node .agents/skills/verify-aletha/scripts/with-copy.mjs --git -- 'pnpm gate --only evidence'",
      },
      { command: "pnpm gate --only test", expectExit: 1, exitCode: 1 },
    ];
    for (const overrides of accepted) {
      expect(
        checkRuns({ issue: 7, bundle: bundle(overrides), current: HASH, transcriptOf }),
      ).toEqual([]);
    }
  });
});

describe("check", () => {
  let root;
  // The judging policy is this repo's: tests that rely on it hold for any branchPrefix.
  const PREFIX = loadPolicy().branchPrefix;
  const OTHER = PREFIX === "bot/" ? "zz/" : "bot/";

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function probeRepo(branch = `${PREFIX}999-probe`) {
    root = mkdtempSync(join(tmpdir(), "aletha-evidence-check-"));
    execFileSync("git", ["init", "-q", "-b", branch], { cwd: root });
    return root;
  }

  /** Writes this repo's policy with `edit` applied into the probe repo; returns the probe root. */
  function probePolicy(edit) {
    const policy = JSON.parse(readFileSync(join(ROOT, POLICY_FILE), "utf8"));
    edit(policy);
    mkdirSync(join(root, ".aletha"), { recursive: true });
    writeFileSync(join(root, POLICY_FILE), JSON.stringify(policy));
    return root;
  }

  it("skips inside an evidence run, so a proof may run the gate", () => {
    const result = check(undefined, { [EVIDENCE_RUN_ENV]: "1" });
    expect(result).toEqual({ status: "skip", reason: "inside an evidence run" });
  });

  it("reads the branch of the given root and ignores GITHUB_HEAD_REF outside Actions", () => {
    const result = check(probeRepo(), { GITHUB_HEAD_REF: "main" });
    expect(result.status).toBe("fail");
    expect(result.output).toContain(".aletha/evidence/999/evidence.json is missing");
  });

  it("rejects a tampered criteria.json, also before evidence.json exists", () => {
    probeRepo();
    mkdirSync(join(root, ".aletha/evidence/999"), { recursive: true });
    const record = { schema: 1, issue: 999, hash: "0".repeat(64), criteria: "- [ ] **P1** x" };
    writeFileSync(
      join(root, ".aletha/evidence/999/criteria.json"),
      JSON.stringify({ ...record, frozenAt: "2026-11-18", changes: [] }),
    );
    const result = check(root, {});
    expect(result.status).toBe("fail");
    expect(result.output).toContain(
      '.aletha/evidence/999/criteria.json: "hash" is not the sha256 of "criteria"',
    );
    expect(result.output).toContain(".aletha/evidence/999/evidence.json is missing");
  });

  it("honours GITHUB_HEAD_REF inside GitHub Actions", () => {
    const result = check(probeRepo(), { GITHUB_ACTIONS: "true", GITHUB_HEAD_REF: "main" });
    expect(result).toEqual({ status: "skip", reason: `branch "main" is not ${PREFIX}<N>-…` });
  });

  it("takes the branch prefix from the policy: a bot/ branch is checked under bot/", () => {
    probeRepo("bot/999-probe");
    const policyRoot = probePolicy((p) => (p.branchPrefix = "bot/"));
    const result = check(root, {}, policyRoot);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(".aletha/evidence/999/evidence.json is missing");
  });

  it("skips an agent/ branch when the prefix is bot/, naming the prefix", () => {
    probeRepo("agent/999-probe");
    const policyRoot = probePolicy((p) => (p.branchPrefix = "bot/"));
    expect(check(root, {}, policyRoot)).toEqual({
      status: "skip",
      reason: 'branch "agent/999-probe" is not bot/<N>-…',
    });
  });

  it("uses the policy of the judging repo, not the one of the judged tree", () => {
    probeRepo(`${OTHER}999-probe`);
    probePolicy((p) => (p.branchPrefix = OTHER));
    expect(check(root, {})).toEqual({
      status: "skip",
      reason: `branch "${OTHER}999-probe" is not ${PREFIX}<N>-…`,
    });
  });

  it("fails with the policy error when the policy cannot be read", () => {
    probeRepo("agent/999-probe");
    const policyRoot = probePolicy((p) => delete p.branchPrefix);
    expect(check(root, {}, policyRoot)).toEqual({
      status: "fail",
      output: '.aletha/policy.json: "branchPrefix" is missing',
    });
  });
});

describe("check: summary.md", () => {
  const PREFIX = loadPolicy().branchPrefix;
  const DIR = ".aletha/evidence/999";
  // No inherited GIT_* variable may point git at another repository or identity.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
  const VALID = [
    "## Summary\n\nThe owner reads this first.\n",
    "## Changes\n\n- One behaviour.\n",
    "## After merge\n\nnone\n",
    "## Risks and deviations\n\nnone\n",
    "## Untested until merge\n\nnone\n",
  ].join("\n");
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function git(...args) {
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
      env,
      stdio: "ignore",
    });
  }

  /**
   * A ticket branch of #999 whose origin/main has a bundle module that does or does not name
   * summary.md (the judge before #146; the check reads neither), changing `changed`, with a
   * current one-run bundle and `summary` (null: none).
   */
  function summaryRepo({ judgeKnows, changed, summary }) {
    root = mkdtempSync(join(tmpdir(), "aletha-evidence-summary-"));
    git("init", "-q", "-b", "main");
    mkdirSync(join(root, "tools/lib"), { recursive: true });
    const judge = judgeKnows ? 'const SUMMARY_FILE = "summary.md";\n' : "// criteria.json\n";
    writeFileSync(join(root, "tools/lib/evidence-bundle.mjs"), judge);
    writeFileSync(join(root, changed), "one\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-q", "-c", `${PREFIX}999-probe`);
    writeFileSync(join(root, changed), "two\n");
    git("commit", "-q", "-am", "change");
    mkdirSync(join(root, DIR), { recursive: true });
    writeFileSync(join(root, DIR, "P1.txt"), "ok\n");
    const changeHash = changeKey(root);
    const run = { ...bundle().runs[0], transcript: `${DIR}/P1.txt`, changeHash };
    writeFileSync(
      join(root, DIR, "evidence.json"),
      JSON.stringify({ ...bundle(), issue: 999, runs: [run] }),
    );
    if (summary !== null) writeFileSync(join(root, DIR, "summary.md"), summary);
    return root;
  }

  it("requires summary.md when the diff changes more than Markdown", () => {
    const result = check(summaryRepo({ judgeKnows: true, changed: "a.mjs", summary: null }), {});
    expect(result).toEqual({
      status: "fail",
      output: `${DIR}/summary.md is missing; the diff changes more than Markdown, so ${SUMMARY_HINT}`,
    });
  });

  it("passes with a valid summary.md and names section and line of an invalid one", () => {
    expect(check(summaryRepo({ judgeKnows: true, changed: "a.mjs", summary: VALID }), {})).toEqual({
      status: "pass",
      output: "1 proof runs current",
    });
    writeFileSync(join(root, DIR, "summary.md"), VALID.replace("- One behaviour.", "TODO"));
    expect(check(root, {})).toEqual({
      status: "fail",
      output: [
        `${DIR}/summary.md: line 5: "## Changes" needs 1–8 bullets`,
        `${DIR}/summary.md: line 7: "## Changes" placeholder "TODO"; write the real text`,
        `${DIR}/summary.md: line 7: "## Changes" is not a bullet ("- …") or a line indented under one`,
      ].join("\n"),
    });
  });

  it("requires summary.md on a code diff whatever origin/main's bundle module names, and lints one that exists", () => {
    expect(check(summaryRepo({ judgeKnows: false, changed: "a.mjs", summary: null }), {})).toEqual({
      status: "fail",
      output: `${DIR}/summary.md is missing; the diff changes more than Markdown, so ${SUMMARY_HINT}`,
    });
    writeFileSync(join(root, DIR, "summary.md"), "## Summary\n\nx\n");
    const result = check(root, {});
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`${DIR}/summary.md: line 4: "## Changes" is missing`);
  });

  it("does not require it on a diff that changes only Markdown", () => {
    expect(check(summaryRepo({ judgeKnows: true, changed: "a.md", summary: null }), {})).toEqual({
      status: "pass",
      output: "1 proof runs current",
    });
  });

  const lines = ["1", "2", "3", "4", "5", "6", "7", "8"];
  const withLine = (at, row) => lines.map((line, i) => (i === at - 1 ? row : line));

  /**
   * A branch that changes line 8 of `a.mjs`, with a run recorded under the key `keyOf(root)`
   * picks; returns `mergeMain(file, content)`: `main` gets a commit on top of origin/main, which
   * the branch then merges.
   */
  function keyedRun(keyOf) {
    summaryRepo({ judgeKnows: false, changed: "a.md", summary: VALID });
    writeFileSync(join(root, "a.mjs"), lines.join("\n") + "\n");
    git("add", "a.mjs");
    git("commit", "-q", "-m", "add a.mjs");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(join(root, "a.mjs"), withLine(8, "branch").join("\n") + "\n");
    git("commit", "-q", "-am", "branch changes a.mjs");
    const run = { ...bundle().runs[0], transcript: `${DIR}/P1.txt`, changeHash: keyOf(root) };
    writeFileSync(
      join(root, DIR, "evidence.json"),
      JSON.stringify({ issue: 999, runs: [run], schema: 1 }),
    );
    return (file, content) => {
      git("switch", "-q", "-c", "probe-main", "refs/remotes/origin/main");
      writeFileSync(join(root, file), content);
      git("add", file);
      git("commit", "-q", "-m", `main changes ${file}`);
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git("switch", "-q", "-");
      git("branch", "-q", "-D", "probe-main");
      git("merge", "-q", "--no-edit", "refs/remotes/origin/main");
    };
  }

  it("changeHash with the content key of #155: stale, also after a main commit that changes no branch file; the change key passes", () => {
    const mergeMain = keyedRun(contentKey);
    mergeMain("unrelated.mjs", "x\n");
    const result = check(root, {});
    expect(result.status).toBe("fail");
    expect(result.output).toContain("P1: stale, the branch's own change differs");
    const file = join(root, DIR, "evidence.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.runs[0].changeHash = changeKey(root);
    writeFileSync(file, JSON.stringify(record));
    expect(check(root, {})).toEqual({ status: "pass", output: "1 proof runs current" });
  });

  it("branch change key: a change-key run stays current after main changes another part of a branch file, not after an edit in its context", () => {
    const mergeMain = keyedRun(changeKey);
    mergeMain("a.mjs", withLine(1, "main").join("\n") + "\n");
    expect(check(root, {})).toEqual({ status: "pass", output: "1 proof runs current" });
    mergeMain("a.mjs", ["main", ...lines.slice(1, 5), "main six", "7", "8"].join("\n") + "\n");
    expect(readFileSync(join(root, "a.mjs"), "utf8")).toBe(
      ["main", ...lines.slice(1, 5), "main six", "7", "branch"].join("\n") + "\n",
    );
    const result = check(root, {});
    expect(result.status).toBe("fail");
    expect(result.output).toContain("P1: stale, the branch's own change differs");
  });

  it("a suite-running proof: only the branch's record is judged, another ticket's record with one stays unread", () => {
    summaryRepo({ judgeKnows: false, changed: "a.md", summary: null });
    // An earlier ticket's record as main holds them: a whole-gate run from before #226, without
    // transcript or changeHash.
    mkdirSync(join(root, ".aletha/evidence/7"), { recursive: true });
    const old = bundle({ command: "pnpm gate", changeHash: undefined });
    writeFileSync(join(root, ".aletha/evidence/7/evidence.json"), JSON.stringify(old));
    expect(check(root, {})).toEqual({ status: "pass", output: "1 proof runs current" });
    const file = join(root, DIR, "evidence.json");
    const own = JSON.parse(readFileSync(file, "utf8"));
    own.runs[0].command = "pnpm gate";
    writeFileSync(file, JSON.stringify(own));
    const result = check(root, {});
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(
      /^\.aletha\/evidence\/999\/evidence\.json: P1: runs the test suite on this tree \(`pnpm gate`\).*the command: `pnpm gate --phase static`/,
    );
    expect(result.output).not.toContain(".aletha/evidence/7/");
  });
});
