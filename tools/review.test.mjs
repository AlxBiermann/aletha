import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  changedHash,
  hashEntries,
  prReview,
  readReview,
  reviewCheck,
  reviewRequired,
  validateReview,
} from "./review.mjs";
import { POLICY_FILE, loadPolicy } from "./lib/policy.mjs";
import { ROOT } from "./lib/sh.mjs";

const HASH = "a".repeat(64);
const PATH = ".trellis/evidence/7/review.json";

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

const validate = (r, issue = 7) => validateReview(r, { issue, currentHash: HASH });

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
  it("skips a Markdown-only diff and the evidence folder", () => {
    expect(reviewRequired(["docs/a.md", "README.md", ".trellis/evidence/7/P1.txt"])).toBe(false);
    expect(reviewRequired([".trellis/evidence/7/evidence.json"])).toBe(false);
    expect(reviewRequired([])).toBe(false);
  });

  it("requires a review for any other changed file", () => {
    expect(reviewRequired(["docs/a.md", "tools/x.mjs"])).toBe(true);
    expect(reviewRequired(["docs/A.MD"])).toBe(true);
    expect(reviewRequired([".trellis/policy.json"])).toBe(true);
  });
});

describe("review changedHash", () => {
  it("is independent of input order and changes with any oid", () => {
    const a = { path: "a.mjs", oid: "1" };
    const b = { path: "b.mjs", oid: "deleted" };
    expect(hashEntries([a, b])).toBe(hashEntries([b, a]));
    expect(hashEntries([a, b])).not.toBe(hashEntries([a, { ...b, oid: "2" }]));
    expect(hashEntries([a, b])).toMatch(/^[0-9a-f]{64}$/);
  });

  describe("on a working tree", () => {
    let root;

    afterEach(() => {
      if (root) rmSync(root, { recursive: true, force: true });
      root = undefined;
    });

    const blob = (content) =>
      execFileSync("git", ["hash-object", "--stdin"], { input: content, encoding: "utf8" }).trim();

    function tree(files) {
      root = mkdtempSync(join(tmpdir(), "trellis-review-hash-"));
      execFileSync("git", ["init", "-q"], { cwd: root });
      for (const [path, content] of Object.entries(files)) writeFileSync(join(root, path), content);
      return root;
    }

    it("hashes regular files by content and paths literally, even when quoted", () => {
      tree({ a: "plain\n", '"a"': "quoted\n" });
      expect(changedHash(['"a"', "a"], root)).toBe(
        hashEntries([
          { path: "a", oid: blob("plain\n") },
          { path: '"a"', oid: blob("quoted\n") },
        ]),
      );
    });

    it("hashes a symlink by its target", () => {
      tree({});
      symlinkSync("../target", join(root, "link"));
      expect(changedHash(["link"], root)).toBe(
        hashEntries([{ path: "link", oid: blob("../target") }]),
      );
    });

    it("marks missing paths, paths under a file and directories as deleted", () => {
      tree({ file: "x\n" });
      mkdirSync(join(root, "dir"));
      const paths = ["gone.mjs", "file/sub.mjs", "dir"];
      expect(changedHash(paths, root)).toBe(
        hashEntries(paths.map((path) => ({ path, oid: "deleted" }))),
      );
    });
  });
});

describe("review on the PR", () => {
  const read = (record) => ({ review: record, errors: [] });
  const args = { issue: 7, currentHash: HASH };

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
    root = mkdtempSync(join(tmpdir(), "trellis-review-"));
    mkdirSync(join(root, ".trellis/evidence/7"), { recursive: true });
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

describe("reviewCheck on another checkout", () => {
  let root;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  // The judging policy is this repo's: these tests hold for any branchPrefix.
  const PREFIX = loadPolicy().branchPrefix;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "trellis-review-root-"));
    git("init", "-q", "-b", "main");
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

    mkdirSync(join(root, ".trellis", "evidence", "7"), { recursive: true });
    const record = review({ changedHash: changedHash(["a.mjs"], root), findings: [] });
    writeFileSync(join(root, PATH), JSON.stringify(record));
    expect(reviewCheck({}, root)).toMatchObject({ status: "pass" });

    writeFileSync(join(root, "a.mjs"), "3\n");
    expect(reviewCheck({}, root).output).toContain('"changedHash" is stale');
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
    root = mkdtempSync(join(tmpdir(), "trellis-review-prefix-"));
    git("init", "-q", "-b", "main");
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
    policyRoot = mkdtempSync(join(tmpdir(), "trellis-review-policy-"));
    mkdirSync(join(policyRoot, ".trellis"));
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
    mkdirSync(join(root, ".trellis"), { recursive: true });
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
      output: '.trellis/policy.json: "branchPrefix" is missing',
    });
  });
});
