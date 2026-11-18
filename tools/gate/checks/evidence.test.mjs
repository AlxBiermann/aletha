import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { POLICY_FILE, loadPolicy } from "../../lib/policy.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { check, checkRuns } from "./evidence.mjs";

const HASH = "a".repeat(64);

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
        transcript: ".trellis/evidence/7/P1.txt",
        sourceHash: HASH,
        ...runOverrides,
      },
    ],
  };
}

const transcriptOf = () => "ok\n";

describe("checkRuns", () => {
  it("accepts a current bundle", () => {
    expect(checkRuns({ issue: 7, bundle: bundle(), currentHash: HASH, transcriptOf })).toEqual([]);
  });

  it("reports a stale sourceHash", () => {
    const errors = checkRuns({
      issue: 7,
      bundle: bundle(),
      currentHash: "b".repeat(64),
      transcriptOf,
    });
    expect(errors).toEqual([expect.stringContaining("P1: stale")]);
  });

  it("reports a wrong exit code and accepts an expected failure", () => {
    const wrong = checkRuns({
      issue: 7,
      bundle: bundle({ exitCode: 1 }),
      currentHash: HASH,
      transcriptOf,
    });
    expect(wrong).toEqual([expect.stringContaining("P1: exit 1, expected 0")]);
    const expected = bundle({ expectExit: 1, exitCode: 1 });
    expect(checkRuns({ issue: 7, bundle: expected, currentHash: HASH, transcriptOf })).toEqual([]);
  });

  it("re-checks the output assertion against the transcript", () => {
    const asserted = bundle({ expectOutput: "^yes$" });
    const errors = checkRuns({ issue: 7, bundle: asserted, currentHash: HASH, transcriptOf });
    expect(errors).toEqual([expect.stringContaining("P1: output does not match /^yes$/")]);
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
    root = mkdtempSync(join(tmpdir(), "trellis-evidence-check-"));
    execFileSync("git", ["init", "-q", "-b", branch], { cwd: root });
    return root;
  }

  /** Writes this repo's policy with `edit` applied into the probe repo; returns the probe root. */
  function probePolicy(edit) {
    const policy = JSON.parse(readFileSync(join(ROOT, POLICY_FILE), "utf8"));
    edit(policy);
    mkdirSync(join(root, ".trellis"), { recursive: true });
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
    expect(result.output).toContain(".trellis/evidence/999/evidence.json is missing");
  });

  it("rejects a tampered criteria.json, also before evidence.json exists", () => {
    probeRepo();
    mkdirSync(join(root, ".trellis/evidence/999"), { recursive: true });
    const record = { schema: 1, issue: 999, hash: "0".repeat(64), criteria: "- [ ] **P1** x" };
    writeFileSync(
      join(root, ".trellis/evidence/999/criteria.json"),
      JSON.stringify({ ...record, frozenAt: "2026-11-18", changes: [] }),
    );
    const result = check(root, {});
    expect(result.status).toBe("fail");
    expect(result.output).toContain(
      '.trellis/evidence/999/criteria.json: "hash" is not the sha256 of "criteria"',
    );
    expect(result.output).toContain(".trellis/evidence/999/evidence.json is missing");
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
    expect(result.output).toContain(".trellis/evidence/999/evidence.json is missing");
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
      output: '.trellis/policy.json: "branchPrefix" is missing',
    });
  });
});
