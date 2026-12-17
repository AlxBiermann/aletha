import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../fixtures/git/scratch.ts";
import { changeKey } from "./lib/change-key.mjs";
import { branchFiles, hashEntries, worktreeObjects } from "./lib/source-hash.mjs";
import {
  cell,
  codeSpan,
  prReview,
  readReview,
  recordedKeys,
  reviewCheck,
  reviewRequired,
  validateReview,
} from "./review.mjs";
import { POLICY_FILE, loadPolicy } from "./lib/policy.mjs";
import { ROOT } from "./lib/sh.mjs";

const HASH = "a".repeat(64);
const PATH = ".aletha/evidence/7/review.json";

/** The content key of #155 (no tool computes it since #269), on a branch without a submodule. */
const contentKey = (root) =>
  hashEntries(
    worktreeObjects(branchFiles(root), root).map(({ path, oid }) => ({
      path,
      oid: oid ?? "deleted",
    })),
  );

function review(overrides = {}) {
  return {
    schema: 1,
    issue: 7,
    reviewer: "omp task/reviewer",
    changedHash: HASH,
    verdict: "approve",
    findings: [
      {
        severity: "major",
        file: "tools/x.mjs",
        line: 3,
        summary: "skip keys on a branch name",
        resolution: "fixed",
      },
      { severity: "nit", file: "docs/a.md", line: null, summary: "typo" },
    ],
    ...overrides,
  };
}

function finding(overrides) {
  return { severity: "major", file: "tools/x.mjs", line: 1, summary: "probe", ...overrides };
}

const validate = (r, issue = 7) => validateReview(r, { issue, current: HASH });

describe("review validation", () => {
  it("accepts one complete, current file", () => {
    expect(validate(review())).toEqual([]);
    expect(validate(review({ findings: [] }))).toEqual([]);
    expect(validate(review({ verdict: "changes-requested" }))).toEqual([]);
  });

  it("accepts every resolution form", () => {
    for (const resolution of ["fixed", "ticket:#12", "wontfix: covered by #9"]) {
      expect(validate(review({ findings: [finding({ resolution })] }))).toEqual([]);
    }
  });

  // The review-pr skill: `file` is always a path (the summary's, or where the fix belongs for the
  // diff as a whole); an out-of-Scope finding without a ticket is a `wontfix` naming the summary.
  it("accepts a finding without a file as the skill prescribes", () => {
    const findings = [
      finding({ file: ".aletha/evidence/7/summary.md", line: null, resolution: "fixed" }),
      finding({
        file: "tools/x.mjs",
        line: null,
        resolution: "wontfix: outside the Scope; written under Risks and deviations in summary.md",
      }),
      finding({ severity: "minor", file: "tools/y.mjs", line: null, resolution: "ticket:#12" }),
    ];
    expect(validate(review({ findings }))).toEqual([]);
  });

  it.each([null, "", 3])("refuses a finding whose file is not a path: %j", (file) => {
    const findings = [finding({ file, line: null, resolution: "fixed" })];
    expect(validate(review({ findings }))).toEqual([
      `${PATH}: findings[0]: "file" must be a non-empty string`,
    ]);
  });

  it.each([
    ["a missing file", null, `${PATH} is missing`],
    ["schema 2", review({ schema: 2 }), '"schema" is 2, expected 1'],
    ["a wrong issue", review({ issue: 8 }), '"issue" is 8, expected 7'],
    ["a stale changedHash", review({ changedHash: "b".repeat(64) }), '"changedHash" is stale'],
    ["a malformed changedHash", review({ changedHash: "abc" }), '"changedHash" must be 64'],
    ["a missing verdict", review({ verdict: undefined }), '"verdict" undefined must be'],
    ["an unknown verdict", review({ verdict: "lgtm" }), '"verdict" "lgtm" must be'],
    ["an empty reviewer", review({ reviewer: " " }), '"reviewer" must name'],
    ["missing findings", review({ findings: undefined }), '"findings" must be an array'],
    ["an unknown key", review({ approved: true }), 'unknown key "approved"'],
    ["a non-object record", [], "must be a JSON object"],
    ["a non-object finding", review({ findings: ["x"] }), "findings[0]: must be an object"],
    [
      "an unknown finding key",
      review({ findings: [finding({ resolution: "fixed", fix: "x" })] }),
      'findings[0]: unknown key "fix"',
    ],
    [
      "an empty finding file",
      review({ findings: [finding({ file: "", resolution: "fixed" })] }),
      'findings[0]: "file" must be a non-empty string',
    ],
    [
      "an invalid resolution on a nit",
      review({ findings: [finding({ severity: "nit", resolution: "later" })] }),
      '"resolution" "later" must be',
    ],
    [
      "changes-requested without findings",
      review({ verdict: "changes-requested", findings: [] }),
      'verdict "changes-requested" without findings',
    ],
    [
      "a major finding without a resolution",
      review({ findings: [finding({})] }),
      'findings[0]: major finding has no "resolution"',
    ],
    [
      "a blocker finding without a resolution",
      review({ findings: [finding({ severity: "blocker" })] }),
      'findings[0]: blocker finding has no "resolution"',
    ],
    [
      "the resolution ticket:12 (no #)",
      review({ findings: [finding({ resolution: "ticket:12" })] }),
      '"resolution" "ticket:12" must be',
    ],
    [
      "a bare wontfix",
      review({ findings: [finding({ resolution: "wontfix" })] }),
      '"resolution" "wontfix" must be',
    ],
    [
      "an unknown severity",
      review({ findings: [finding({ severity: "critical", resolution: "fixed" })] }),
      '"severity" "critical" must be one of',
    ],
    [
      "a line 0",
      review({ findings: [finding({ line: 0, resolution: "fixed" })] }),
      '"line" 0 must be a positive integer or null',
    ],
    [
      "an empty summary",
      review({ findings: [finding({ summary: "", resolution: "fixed" })] }),
      '"summary" must be a non-empty string',
    ],
  ])("rejects %s", (_, record, message) => {
    expect(validate(record)).toEqual([expect.stringContaining(message)]);
  });

  it("accepts unresolved minor and nit findings", () => {
    const findings = [finding({ severity: "minor" }), finding({ severity: "nit" })];
    expect(validate(review({ findings }))).toEqual([]);
  });
});

describe("review requirement", () => {
  it("skips a Markdown-only diff and the unkeyed roots", () => {
    expect(reviewRequired(["docs/a.md", "README.md", ".aletha/evidence/7/P1.txt"])).toBe(false);
    expect(reviewRequired([".aletha/evidence/7/evidence.json"])).toBe(false);
    expect(reviewRequired([".delos/receipts/7.json", ".delos/receipts/7.bundle.json"])).toBe(false);
    expect(reviewRequired([])).toBe(false);
  });

  it("requires a review for any other changed file", () => {
    expect(reviewRequired(["docs/a.md", "tools/x.mjs"])).toBe(true);
    expect(reviewRequired(["docs/A.MD"])).toBe(true);
    expect(reviewRequired([".aletha/policy.json"])).toBe(true);
    expect(reviewRequired([".delos/keys/local/a.pub"])).toBe(true);
  });
});

describe("review on the PR", () => {
  const read = (record) => ({ review: record, errors: [] });
  const args = { issue: 7, current: HASH };

  it("shows a valid record and no record on a Markdown-only diff", () => {
    expect(prReview({ read: read(review()), required: true, ...args })).toEqual({
      review: review(),
      errors: [],
    });
    expect(prReview({ read: read(null), required: false, ...args })).toEqual({
      review: null,
      errors: [],
    });
  });

  it("rejects a missing record on a code change", () => {
    const { review: shown, errors } = prReview({ read: read(null), required: true, ...args });
    expect(shown).toBeNull();
    expect(errors).toEqual([expect.stringContaining(`${PATH} is missing`)]);
  });

  it("rejects an unreadable or stale record even when no review is required", () => {
    const unreadable = { review: null, errors: [`${PATH}: invalid JSON`] };
    expect(prReview({ read: unreadable, required: false, ...args }).errors).toEqual([
      `${PATH}: invalid JSON`,
    ]);
    const stale = read(review({ changedHash: "b".repeat(64) }));
    expect(prReview({ read: stale, required: false, ...args })).toEqual({
      review: null,
      errors: [expect.stringContaining('"changedHash" is stale')],
    });
  });
});

describe("review file", () => {
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function writeReview(content) {
    root = mkdtempSync(join(tmpdir(), "aletha-review-"));
    mkdirSync(join(root, ".aletha/evidence/7"), { recursive: true });
    if (content !== null) writeFileSync(join(root, PATH), content);
    return root;
  }

  it("reads a missing file as no review", () => {
    expect(readReview(writeReview(null), 7)).toEqual({ review: null, errors: [] });
  });

  it("rejects invalid JSON without throwing", () => {
    expect(readReview(writeReview("{"), 7)).toEqual({
      review: null,
      errors: [expect.stringContaining(`${PATH}: invalid JSON`)],
    });
  });

  it("reads a valid file", () => {
    expect(readReview(writeReview(JSON.stringify(review())), 7)).toEqual({
      review: review(),
      errors: [],
    });
  });
});

describe("Markdown cell helpers", () => {
  it("fold every run of line breaks, a lone \\r too, into one space and escape |", () => {
    expect(cell("a\r\nb\rc\nd\n\ne|f")).toBe("a b c d e\\|f");
    expect(codeSpan("a\rb")).toBe("`a b`");
    expect(codeSpan("x `y` z")).toBe("`` x `y` z ``");
  });
});

function reviewRepo(prefix) {
  const cwd = mkdtempSync(join(tmpdir(), prefix));
  initScratchGit({ cwd, env: process.env, quiet: true, branch: "main" });
  return cwd;
}

describe("reviewCheck on another checkout", () => {
  let root;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  // The judging policy is this repo's: these tests hold for any branchPrefix.
  const PREFIX = loadPolicy().branchPrefix;

  beforeAll(() => {
    root = reviewRepo("aletha-review-root-");
    writeFileSync(join(root, "a.mjs"), "1\n");
    git("add", "-A");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "base",
    );
    git("update-ref", "refs/remotes/origin/main", "HEAD");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("skips off a ticket branch of root, whatever the cwd's branch", () => {
    expect(reviewCheck({}, root)).toEqual({
      status: "skip",
      reason: `branch "main" is not ${PREFIX}<N>-…`,
    });
  });

  it("reads the diff and review.json of root", () => {
    git("checkout", "-qb", `${PREFIX}7-probe`);
    writeFileSync(join(root, "a.mjs"), "2\n");
    const missing = reviewCheck({}, root);
    expect(missing.status).toBe("fail");
    expect(missing.output).toContain(`${PATH} is missing`);

    mkdirSync(join(root, ".aletha", "evidence", "7"), { recursive: true });
    const record = review({ changedHash: changeKey(root), findings: [] });
    writeFileSync(join(root, PATH), JSON.stringify(record));
    expect(reviewCheck({}, root)).toMatchObject({ status: "pass" });

    writeFileSync(join(root, "a.mjs"), "3\n");
    expect(reviewCheck({}, root).output).toContain('"changedHash" is stale');
  });

  it("turns a git failure (no origin/main) into a failing result with a next: step", () => {
    git("checkout", "-qB", `${PREFIX}7-probe`);
    const base = git("rev-parse", "refs/remotes/origin/main").trim();
    git("update-ref", "-d", "refs/remotes/origin/main");
    try {
      const result = reviewCheck({}, root);
      expect(result.status).toBe("fail");
      expect(result.output).toMatch(/^git merge-base refs\/remotes\/origin\/main HEAD failed/);
      expect(result.output).toMatch(/\nnext: run git fetch origin in the repo root, then retry$/);
    } finally {
      git("update-ref", "refs/remotes/origin/main", base);
    }
  });
});

describe("reviewCheck with the branch prefix from the policy", () => {
  let root;
  let policyRoot;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const writePolicy = (edit) => {
    const policy = JSON.parse(readFileSync(join(ROOT, POLICY_FILE), "utf8"));
    edit(policy);
    writeFileSync(join(policyRoot, POLICY_FILE), JSON.stringify(policy));
  };

  beforeAll(() => {
    root = reviewRepo("aletha-review-prefix-");
    writeFileSync(join(root, "a.mjs"), "1\n");
    git("add", "-A");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "base",
    );
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-qb", "bot/7-probe");
    writeFileSync(join(root, "a.mjs"), "2\n");
    policyRoot = mkdtempSync(join(tmpdir(), "aletha-review-policy-"));
    mkdirSync(join(policyRoot, ".aletha"));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(policyRoot, { recursive: true, force: true });
  });

  it("reviews a bot/<N>-… branch when the policy's prefix is bot/", () => {
    writePolicy((p) => (p.branchPrefix = "bot/"));
    const result = reviewCheck({}, root, policyRoot);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`${PATH} is missing`);
  });

  it("skips it under the judging policy's other prefix, whatever the judged tree's policy says", () => {
    writePolicy((p) => (p.branchPrefix = "agent/"));
    mkdirSync(join(root, ".aletha"), { recursive: true });
    const judged = JSON.parse(readFileSync(join(ROOT, POLICY_FILE), "utf8"));
    writeFileSync(join(root, POLICY_FILE), JSON.stringify({ ...judged, branchPrefix: "bot/" }));
    expect(reviewCheck({}, root, policyRoot)).toEqual({
      status: "skip",
      reason: 'branch "bot/7-probe" is not agent/<N>-…',
    });
  });

  it("fails with the policy error when the policy cannot be read", () => {
    writePolicy((p) => delete p.branchPrefix);
    expect(reviewCheck({}, root, policyRoot)).toEqual({
      status: "fail",
      output: '.aletha/policy.json: "branchPrefix" is missing',
    });
  });
});

// The review record's key (#263): current while it is the change key now; any other key, the content
// key of #155 that records before #263 hold included, is stale (#269). Real git in a temp repo whose
// `main` is also origin/main; git reads no global config and no inherited GIT_* variable.
describe("branch change key", () => {
  let root;
  const PREFIX = loadPolicy().branchPrefix;
  const DOC = "docs/table.md";
  const rows = (n) => Array.from({ length: n }, (_, i) => `| row ${i + 1}`);
  const text = (lines) => `${lines.join("\n")}\n`;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const tryGit = (...args) => spawnSync("git", args, { cwd: root }).status === 0;
  const write = (path, content) => writeFileSync(join(root, path), content);
  const commit = (message) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };

  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (/^(GIT|GH|ALETHA)_/.test(key)) vi.stubEnv(key, undefined);
    }
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    for (const role of ["AUTHOR", "COMMITTER"]) {
      vi.stubEnv(`GIT_${role}_NAME`, "probe");
      vi.stubEnv(`GIT_${role}_EMAIL`, "probe@example.invalid");
    }
    root = reviewRepo("aletha-review-key-");
    mkdirSync(join(root, "docs"));
    write(DOC, text(rows(12)));
    write(
      "a.mjs",
      text(Array.from({ length: 30 }, (_, i) => `export const v${i + 1} = ${i + 1};`)),
    );
    commit("base");
    git("update-ref", "refs/remotes/origin/main", "main");
    git("switch", "-q", "-c", `${PREFIX}7-probe`);
    mkdirSync(join(root, ".aletha/evidence/7"), { recursive: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  /** Edits line `at` (1-based) of `path`, or inserts `row` after it when `insert`. */
  const edit = (path, at, row, insert = false) => {
    const lines = readFileSync(join(root, path), "utf8").split("\n");
    lines.splice(insert ? at : at - 1, insert ? 0 : 1, row);
    write(path, lines.join("\n"));
  };
  /**
   * `main` gets a commit made by `change()` (tracked files only), origin/main moves there, and the
   * branch merges it; returns whether git merged it without a conflict.
   */
  const mergeMain = (change) => {
    git("switch", "-q", "main");
    change();
    git("commit", "-q", "-am", "main moves");
    git("update-ref", "refs/remotes/origin/main", "main");
    git("switch", "-q", `${PREFIX}7-probe`);
    return tryGit("merge", "-q", "--no-edit", "main");
  };
  const recordReview = (changedHash) =>
    write(PATH, JSON.stringify(review({ changedHash, findings: [] })));
  const status = () => reviewCheck({}, root);

  it("a record holding the content key of #155 is stale; the change key passes", () => {
    edit("a.mjs", 20, "export const v20 = 'branch';");
    commit("branch");
    const current = changeKey(root);
    const content = contentKey(root);
    expect(content).not.toBe(current);
    recordReview(content);
    const stale = status();
    expect(stale.status).toBe("fail");
    expect(stale.output).toContain(
      `"changedHash" is stale: the branch's own change differs from the reviewed one (its edit, or a merge of main inside or within 3 lines of its hunks; now ${current})`,
    );
    recordReview(current);
    expect(status()).toMatchObject({ status: "pass" });
    expect(recordedKeys(root, 7)).toEqual([current]);
  });

  it("recordedKeys throws on a stray at an unkeyed root instead of dropping the runs' keys", () => {
    recordReview(HASH);
    write(".aletha/evidence/.DS_Store", "");
    expect(() => recordedKeys(root, 7)).toThrow(
      "the evidence bundle of #7 is invalid: .aletha/evidence/.DS_Store: unexpected file; .aletha/evidence/ holds only the ticket folders <N>/, each a directory. Fix: remove it: rm .aletha/evidence/.DS_Store\n",
    );
  });

  it("keeps a change-key record current after main changes another part of a shared file", () => {
    edit("a.mjs", 20, "export const v20 = 'branch';");
    commit("branch");
    const reviewed = changeKey(root);
    expect(mergeMain(() => edit("a.mjs", 2, "export const v2 = 'main';"))).toBe(true);
    recordReview(reviewed);
    expect(status()).toMatchObject({ status: "pass" });
  });

  // #172's case: git sees the edit right above the new row as a conflict; resolved by hand, the
  // review is stale. One unchanged line between merges cleanly, inside the 3 lines of context:
  // stale as well.
  it("adjacent edit: main edits the line right above the branch's new table row; the review is stale", () => {
    edit("a.mjs", 20, "export const v20 = 'branch';");
    edit(DOC, 9, "| branch row", true);
    commit("branch adds a row");
    const reviewed = changeKey(root);
    recordReview(reviewed);
    expect(status()).toMatchObject({ status: "pass" });
    rmSync(join(root, PATH));
    expect(mergeMain(() => edit(DOC, 9, "| row 9, edited on main"))).toBe(false);
    const resolved = [...rows(8), "| row 9, edited on main", "| branch row", ...rows(12).slice(9)];
    write(DOC, text(resolved));
    commit("resolved by hand");
    recordReview(reviewed);
    expect(status().output).toContain('"changedHash" is stale');

    const again = changeKey(root);
    rmSync(join(root, PATH));
    expect(mergeMain(() => edit(DOC, 8, "| row 8, edited on main"))).toBe(true);
    recordReview(again);
    expect(status().output).toContain('"changedHash" is stale');
  });
});
