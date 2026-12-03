import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { POLICY_FILE, loadPolicy } from "../../lib/policy.mjs";
import { ROOT, run } from "../../lib/sh.mjs";
import { SUMMARY_HINT } from "../../ticket/summary.mjs";
import { check } from "./proof-rules.mjs";

// The judging policy is this repo's: tests that rely on it hold for any branchPrefix.
const PREFIX = loadPolicy().branchPrefix;
const DIR = ".aletha/evidence/999";
const OK = `proof rules ok: ${DIR}/evidence.json`;
const SUMMARY_NEEDED = `${DIR}/summary.md is missing; the diff changes more than Markdown, so ${SUMMARY_HINT}`;
// No inherited GIT_* variable may point git at another repository or identity.
const GIT_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
);
const VALID_SUMMARY = [
  "## Summary\n\nThe owner reads this first.\n",
  "## Changes\n\n- One behaviour.\n",
  "## After merge\n\nnone\n",
  "## Risks and deviations\n\nnone\n",
  "## Untested until merge\n\nnone\n",
].join("\n");

/** One stored run of #999; whether it passed or is current is the row `evidence`'s, not read here. */
const storedRun = (overrides = {}) => ({
  id: "P1",
  claim: "README names AGENTS.md",
  command: "grep -q AGENTS.md README.md",
  expectExit: 0,
  exitCode: 0,
  transcript: `${DIR}/P1.txt`,
  sourceHash: "a".repeat(64),
  changeHash: "a".repeat(64),
  ...overrides,
});

let root;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function git(...args) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: root,
    env: GIT_ENV,
    stdio: "ignore",
  });
}

/**
 * A ticket branch of #999 off an origin/main, changing `changed`, with a bundle of `runs` (null:
 * no bundle) and `summary` (null: none).
 */
function ticketRepo({ changed = "a.mjs", runs = [storedRun()], summary = VALID_SUMMARY } = {}) {
  root = mkdtempSync(join(tmpdir(), "aletha-proof-rules-"));
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, changed), "one\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "-q", "-c", `${PREFIX}999-probe`);
  writeFileSync(join(root, changed), "two\n");
  git("commit", "-q", "-am", "change");
  mkdirSync(join(root, DIR), { recursive: true });
  if (runs !== null) {
    writeFileSync(join(root, DIR, "P1.txt"), "ok\n");
    writeFileSync(
      join(root, DIR, "evidence.json"),
      JSON.stringify({ schema: 1, issue: 999, runs }),
    );
  }
  if (summary !== null) writeFileSync(join(root, DIR, "summary.md"), summary);
  return root;
}

describe("check: skips and the branch", () => {
  const OTHER = PREFIX === "bot/" ? "zz/" : "bot/";

  function probeRepo(branch = `${PREFIX}999-probe`) {
    root = mkdtempSync(join(tmpdir(), "aletha-proof-rules-"));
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
    expect(result.output).toMatch(/^cannot tell whether \.aletha\/evidence\/999\/summary\.md /);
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
    expect(result.output).toContain(`cannot tell whether ${DIR}/summary.md is required`);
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

describe("check: the frozen criteria", () => {
  it("rejects a tampered criteria.json, also before evidence.json exists", () => {
    ticketRepo({ runs: null });
    const record = { schema: 1, issue: 999, hash: "0".repeat(64), criteria: "- [ ] **P1** x" };
    writeFileSync(
      join(root, DIR, "criteria.json"),
      JSON.stringify({ ...record, frozenAt: "2026-11-18", changes: [] }),
    );
    expect(check(root, {})).toEqual({
      status: "fail",
      output: `${DIR}/criteria.json: "hash" is not the sha256 of "criteria"; the frozen record was edited`,
    });
  });

  it("leaves a missing or unreadable bundle to the row evidence", () => {
    expect(check(ticketRepo({ runs: null }), {})).toEqual({ status: "pass", output: OK });
    writeFileSync(join(root, DIR, "evidence.json"), "not json");
    expect(check(root, {})).toEqual({ status: "pass", output: OK });
  });
});

describe("check: a suite-running proof", () => {
  it("refuses a stored `pnpm gate` run expecting exit 0, naming the run id, the command and the re-capture", () => {
    const result = check(ticketRepo({ runs: [storedRun({ command: "pnpm gate" })] }), {});
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(
      /^\.aletha\/evidence\/999\/evidence\.json: P1: runs the test suite on this tree \(`pnpm gate`\), which the exec gate already runs once; re-capture it with node tools\/evidence\.mjs run P1 "<claim>" -- <command>, the command: `pnpm gate --phase static` \(every static check\) or specific tests by path: /,
    );
    expect(result.output.split("\n")).toHaveLength(1);
  });

  it("names the --only list without test for a gate that selects it", () => {
    const run = storedRun({ command: "CI=1 pnpm gate --only lint,test 2>&1" });
    expect(check(ticketRepo({ runs: [run] }), {}).output).toContain(
      'P1: runs the test suite on this tree (`pnpm gate --only lint,test`), which the exec gate already runs once; re-capture it with node tools/evidence.mjs run P1 "<claim>" -- <command>, the command: `pnpm gate --only lint` (the same list without test)',
    );
  });

  it("accepts a static gate, a gate inside a with-copy.mjs command, and a test-selecting gate expected to fail", () => {
    const runs = [
      storedRun({ id: "P1", command: "pnpm gate --phase static" }),
      storedRun({
        id: "P2",
        command:
          "node .agents/skills/verify-aletha/scripts/with-copy.mjs --git -- 'pnpm gate --only evidence'",
      }),
      storedRun({ id: "P3", command: "pnpm gate --only test", expectExit: 1, exitCode: 1 }),
    ];
    expect(check(ticketRepo({ runs }), {})).toEqual({ status: "pass", output: OK });
  });

  it("judges only the branch's record: another ticket's record with one stays unread", () => {
    ticketRepo({ changed: "a.md", summary: null });
    // An earlier ticket's record as main holds them: a whole-gate run from before #226.
    mkdirSync(join(root, ".aletha/evidence/7"), { recursive: true });
    const old = { schema: 1, issue: 7, runs: [storedRun({ command: "pnpm gate" })] };
    writeFileSync(join(root, ".aletha/evidence/7/evidence.json"), JSON.stringify(old));
    expect(check(root, {})).toEqual({ status: "pass", output: OK });
  });
});

describe("check: summary.md", () => {
  it("requires summary.md when the diff changes more than Markdown", () => {
    expect(check(ticketRepo({ summary: null }), {})).toEqual({
      status: "fail",
      output: SUMMARY_NEEDED,
    });
  });

  it("passes with a valid summary.md and names section and line of an invalid one", () => {
    expect(check(ticketRepo(), {})).toEqual({ status: "pass", output: OK });
    writeFileSync(join(root, DIR, "summary.md"), VALID_SUMMARY.replace("- One behaviour.", "TODO"));
    expect(check(root, {})).toEqual({
      status: "fail",
      output: [
        `${DIR}/summary.md: line 5: "## Changes" needs 1–8 bullets`,
        `${DIR}/summary.md: line 7: "## Changes" placeholder "TODO"; write the real text`,
        `${DIR}/summary.md: line 7: "## Changes" is not a bullet ("- …") or a line indented under one`,
      ].join("\n"),
    });
  });

  it("lints a summary that exists on any diff", () => {
    ticketRepo({ changed: "a.md", summary: "## Summary\n\nx\n" });
    const result = check(root, {});
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`${DIR}/summary.md: line 4: "## Changes" is missing`);
  });

  it("does not require it on a diff that changes only Markdown", () => {
    expect(check(ticketRepo({ changed: "a.md", summary: null }), {})).toEqual({
      status: "pass",
      output: OK,
    });
  });
});

describe("proof-rules.mjs as the row runs it", () => {
  // Nothing of the caller may name another branch, repository or proof run.
  const ENV = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(GIT_|GITHUB_|ALETHA_)/.test(key)),
  );
  /** `node <this checkout>/tools/gate/checks/proof-rules.mjs <args…>`, the judge's copy. */
  const script = (args) =>
    run(process.execPath, [join(ROOT, "tools/gate/checks/proof-rules.mjs"), ...args], {
      cwd: tmpdir(),
      env: ENV,
      replaceEnv: true,
    });
  /** The judged tree's own copy of the script, which always passes: never run by the row. */
  const plantPassingCopy = () => {
    mkdirSync(join(root, "tools/gate/checks"), { recursive: true });
    writeFileSync(join(root, "tools/gate/checks/proof-rules.mjs"), "process.exit(0);\n");
  };

  it("a red tree: its findings only, exit 1, judged by this script and not the tree's copy", () => {
    ticketRepo({ summary: null });
    plantPassingCopy();
    expect(script(["--root", root])).toMatchObject({
      code: 1,
      stdout: `${SUMMARY_NEEDED}\n`,
      stderr: "",
    });
  });

  it("a green tree prints nothing; off a ticket branch it prints only the skip's reason", () => {
    expect(script(["--root", ticketRepo()])).toMatchObject({ code: 0, stdout: "", stderr: "" });
    git("switch", "-q", "main");
    expect(script(["--root", root])).toMatchObject({
      code: 0,
      stdout: `branch "main" is not ${PREFIX}<N>-…\n`,
      stderr: "",
    });
  });

  it("refuses any arguments but --root <dir> with its usage and exit 2", () => {
    const usage = "usage: node tools/gate/checks/proof-rules.mjs --root <dir>";
    for (const args of [[], ["--root"], ["--root", ROOT, "--only", "x"], [ROOT]]) {
      expect(script(args), args.join(" ")).toMatchObject({
        code: 2,
        stdout: "",
        stderr: `${usage}\n`,
      });
    }
  });
});
