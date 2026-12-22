import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BASE_REF } from "./bundle.mjs";
import { POLICY_FILE, loadPolicy } from "./policy.mjs";
import { CHECKLIST, EVIDENCE, ISSUE, scratchBranch } from "./review-brief-fixture.mjs";
import { freshPassBound, freshPassReason } from "./review-rounds.mjs";
import { ROOT } from "./sh.mjs";

const FRESH = "independent assessment (pass 1 of 2)";
const DELTA = "# Review of #7: the change since the last round";
const FILES = {
  [CHECKLIST]: "# Checklist\n",
  "tools/a.mjs": "export const a = 1;\n",
  "tools/gate/x.mjs": "export const strict = true;\n",
  "packages/shared.ts": Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};\n`).join(
    "",
  ),
};

let repo;
afterEach(() => repo?.remove());

const head = () => repo.git("rev-parse", "HEAD").trim();
const commitFile = (path, text) => {
  repo.write(path, text);
  repo.commit();
};
/** The change key of HEAD, from a brief that needs no record. */
const key = () => /change key `([0-9a-f]{64})`/.exec(brief("--escalate").stdout)[1];
const round = (kind) => ({ kind, commit: head(), changedHash: key() });

function record(...rounds) {
  const review = {
    schema: 1,
    issue: ISSUE,
    reviewer: "probe",
    changedHash: rounds.at(-1)?.changedHash ?? key(),
    verdict: "changes-requested",
    ...(rounds.length === 0 ? {} : { rounds }),
    findings: [{ severity: "minor", file: "tools/a.mjs", line: 1, summary: "EARLIER-MARKER" }],
  };
  repo.write(`${EVIDENCE}/review.json`, JSON.stringify(review));
}

function brief(...args) {
  const ticket = repo.outside("ticket.md", "## Goal\n\nTICKET-MARKER\n");
  return repo.review("brief", "--root", repo.root, "--ticket", ticket, ...args);
}

/** A branch whose protected change had its two passes; `policy` edits the base branch's policy. */
function reviewed(policy = () => undefined) {
  const base = JSON.parse(readFileSync(join(ROOT, POLICY_FILE), "utf8"));
  policy(base);
  repo = scratchBranch({ ...FILES, [POLICY_FILE]: JSON.stringify(base) });
  repo.write("tools/gate/x.mjs", "export const strict = 'REVIEWED';\n");
  repo.write("packages/shared.ts", FILES["packages/shared.ts"].replace("v2 = 2", "v2 = 'OWN'"));
  commitFile("tools/a.mjs", "export const a = 2;\n");
  record(round("two-pass"));
}

/** Commits `files` on the base branch and merges it into the ticket's branch. */
function mergeMain(files) {
  const branch = repo.git("branch", "--show-current").trim();
  repo.git("stash", "-q", "-u");
  repo.git("switch", "-q", "main");
  for (const [path, text] of Object.entries(files)) repo.write(path, text);
  repo.commit();
  repo.git("update-ref", BASE_REF, "main");
  repo.git("switch", "-q", branch);
  repo.git("merge", "-q", "--no-edit", "main");
  repo.git("stash", "pop", "-q");
}

function expectFresh(result, reason) {
  expect(result.code).toBe(0);
  expect(result.stdout).toContain(FRESH);
  expect(result.stdout + result.stderr).not.toContain("EARLIER-MARKER");
  expect(result.stderr).toContain(`a fresh pass is due: ${reason}`);
}

describe("the round after a two-pass review", () => {
  it("is a delta for the same reviewer when the fix is small and touches no listed path", () => {
    reviewed();
    const at = head();
    commitFile("tools/a.mjs", "export const a = 'FIX';\n");
    const { code, stdout, stderr } = brief();
    expect(code).toBe(0);
    expect(stdout.startsWith(`${DELTA}\n`)).toBe(true);
    expect(stdout).toContain(`## What changed since commit ${at}\n`);
    expect(stdout).toContain("+export const a = 'FIX';");
    for (const text of ["TICKET-MARKER", "EARLIER-MARKER"]) expect(stdout).toContain(text);
    // Judged before and unchanged since.
    expect(stdout).not.toContain("REVIEWED");
    expect(stderr).toContain("a delta round (2 changed lines since the two-pass review)");
  });

  it("shows no hunk that only the base branch changed", () => {
    reviewed();
    mergeMain({
      "tools/gate/main.mjs": "export const other = 'FROM-MAIN';\n",
      "packages/shared.ts": FILES["packages/shared.ts"].replace("v30 = 30", "v30 = 'FROM-MAIN'"),
    });
    commitFile("tools/a.mjs", "export const a = 3;\n");
    const { stdout } = brief();
    expect(stdout.startsWith(`${DELTA}\n`)).toBe(true);
    expect(stdout).not.toContain("FROM-MAIN");
  });

  it("starts from nothing when the change since touches a listed path, a revert included", () => {
    reviewed();
    commitFile("tools/gate/x.mjs", "export const strict = false;\n");
    expectFresh(brief(), "the change since touches tools/gate/x.mjs ← tools/gate/**");
    commitFile("tools/gate/x.mjs", FILES["tools/gate/x.mjs"]);
    expectFresh(brief(), "the change since touches tools/gate/x.mjs ← tools/gate/**");
  });

  it("starts from nothing once the rounds since the two passes add up to more than the size", () => {
    reviewed((policy) => (policy.review.freshPassLines = 6));
    const lines = (n) => Array.from({ length: n }, (_, i) => `export const b${i} = 1;\n`).join("");
    const first = JSON.parse(readFileSync(join(repo.root, EVIDENCE, "review.json"), "utf8"));
    commitFile("tools/b.mjs", lines(6));
    expect(brief().stdout.startsWith(`${DELTA}\n`)).toBe(true);
    record(...first.rounds, round("delta"));
    commitFile("tools/b.mjs", lines(7));
    expectFresh(brief(), "the change since is larger than 6 lines (7 lines)");
  });

  it("shows a delta round what changed since the round before it, not since the two passes", () => {
    reviewed();
    const { rounds } = JSON.parse(readFileSync(join(repo.root, EVIDENCE, "review.json"), "utf8"));
    commitFile("tools/b.mjs", "export const b = 'SECOND-ROUND';\n");
    record(...rounds, round("delta"));
    const at = head();
    commitFile("tools/a.mjs", "export const a = 'THIRD-ROUND';\n");
    const { stdout } = brief();
    expect(stdout).toContain(`## What changed since commit ${at}\n`);
    expect(stdout).toContain("THIRD-ROUND");
    expect(stdout).not.toContain("SECOND-ROUND");
  });

  it("starts from nothing on --escalate, and when a file that is no text changed", () => {
    reviewed();
    commitFile("tools/a.mjs", "export const a = 3;\n");
    expect(brief("--escalate").stdout).toContain(FRESH);
    commitFile("tools/image.png", Buffer.from([0x89, 0x50, 0xff, 0x00]));
    expectFresh(brief(), "the change since is larger than 200 lines (a file that is no text)");
  });

  it("starts from nothing without a record it can check", () => {
    reviewed();
    const { rounds } = JSON.parse(readFileSync(join(repo.root, EVIDENCE, "review.json"), "utf8"));
    const [{ commit, changedHash }] = rounds;
    commitFile("tools/a.mjs", "export const a = 3;\n");
    const elsewhere = "a round's commit is not in the branch or holds another change than recorded";
    for (const [given, reason] of [
      [[], "the record names no two-pass round"],
      [[{ kind: "one-pass", commit, changedHash }], "the record names no two-pass round"],
      [[{ kind: "delta", commit, changedHash }], "the record's rounds are invalid"],
      [[{ kind: "two-pass", commit: head(), changedHash }], elsewhere],
      [[{ kind: "two-pass", commit: "0".repeat(40), changedHash }], elsewhere],
    ]) {
      record(...given);
      expectFresh(brief(), reason);
    }
  });
});

describe("the bound", () => {
  it("comes from the base branch: the branch's own policy cannot lower it", () => {
    reviewed();
    const policy = JSON.parse(readFileSync(join(repo.root, POLICY_FILE), "utf8"));
    policy.review = { freshPassPaths: ["nothing/**"], freshPassLines: 1_000_000 };
    repo.write(POLICY_FILE, JSON.stringify(policy));
    commitFile("tools/gate/x.mjs", "export const strict = false;\n");
    expectFresh(brief(), "the change since touches .aletha/policy.json");
  });

  it("a base policy without one asks for a fresh pass, a malformed one is an error", () => {
    reviewed((policy) => delete policy.review);
    commitFile("tools/a.mjs", "export const a = 3;\n");
    expectFresh(brief(), "the base branch's policy states no bound");
    repo.remove();
    reviewed((policy) => (policy.review.freshPassLines = "many"));
    commitFile("tools/a.mjs", "export const a = 3;\n");
    const result = brief();
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain('"review.freshPassLines" must be a positive integer');
  });

  it("each malformed key is refused by its name, and this repository's bound holds the gate", () => {
    const good = { freshPassPaths: ["tools/gate/**"], freshPassLines: 1 };
    expect(freshPassBound({ review: good })).toEqual({ paths: ["tools/gate/**"], lines: 1 });
    for (const [change, name] of [
      [{ freshPassPaths: [] }, "freshPassPaths"],
      [{ freshPassPaths: ["tools/{a,b}"] }, "freshPassPaths"],
      [{ freshPassPaths: "tools/**" }, "freshPassPaths"],
      [{ freshPassLines: 0 }, "freshPassLines"],
      [{ freshPassLine: 5 }, "freshPassLine"],
    ]) {
      expect(() => freshPassBound({ review: { ...good, ...change } })).toThrow(`review.${name}"`);
    }
    expect(() => freshPassBound({ review: [] })).toThrow("freshPassPaths");
    const own = freshPassBound(loadPolicy());
    for (const file of [
      ".github/workflows/gate.yml",
      ".aletha/policy.json",
      "tools/review.mjs",
      "tools/lib/review-rounds.mjs",
      "tools/ticket/merge.mjs",
      "tools/hooks/command-guard.mjs",
      "tools/identity/token.mjs",
      "tools/ticket.mjs",
      ".claude/settings.json",
      ".omp/hooks/pre/aletha.ts",
      "package.json",
      "pnpm-lock.yaml",
      "eslint.config.js",
      ".dependency-cruiser.cjs",
      "packages/core/src/gate-workflow.ts",
      "packages/core/src/evidence.ts",
    ]) {
      expect(freshPassReason({ files: [file], lines: 1 }, own), file).toContain(file);
    }
  });

  it("this repository's bound holds every script of tools/ that a workflow runs", () => {
    const own = freshPassBound(loadPolicy());
    const folder = join(ROOT, ".github/workflows");
    const text = readdirSync(folder).map((name) => readFileSync(join(folder, name), "utf8"));
    const scripts = new Set(text.join("\n").match(/tools\/[\w/-]+\.mjs/g));
    expect(scripts).toContain("tools/ci/ticket-author.mjs");
    for (const file of scripts) {
      expect(freshPassReason({ files: [file], lines: 1 }, own), file).toContain(file);
    }
  });
});
