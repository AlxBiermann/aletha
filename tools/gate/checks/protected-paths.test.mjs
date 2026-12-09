import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadPolicy, validatePolicy } from "../../lib/policy.mjs";
import { humanMergeFiles, protectedFiles } from "./protected-paths.mjs";

const FIXTURES = resolve(import.meta.dirname, "../../../fixtures/protected-paths");
const readFixture = (name) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));

const policy = {
  protectedPaths: [
    ".github/**",
    ".githooks/**",
    ".claude/**",
    ".omp/**",
    ".aletha/policy.json",
    "tools/**",
    "eslint.config.js",
    ".prettierrc.json",
    ".prettierignore",
    ".dependency-cruiser.cjs",
    "vitest.config.ts",
    "**/tsconfig*.json",
    "package.json",
    "pnpm-workspace.yaml",
    ".gitattributes",
  ],
};

describe("protectedFiles", () => {
  it("flags workflow files under a dot-directory", () => {
    expect(protectedFiles([".github/workflows/x.yml"], policy)).toEqual([
      { file: ".github/workflows/x.yml", pattern: ".github/**" },
    ]);
  });

  it("flags tsconfig files at the root and nested", () => {
    const files = ["tsconfig.base.json", "packages/core/tsconfig.json"];
    expect(protectedFiles(files, policy)).toEqual([
      { file: "tsconfig.base.json", pattern: "**/tsconfig*.json" },
      { file: "packages/core/tsconfig.json", pattern: "**/tsconfig*.json" },
    ]);
  });

  it("does not flag package sources", () => {
    expect(protectedFiles(["packages/core/src/a.ts", "README.md"], policy)).toEqual([]);
  });

  it("flags exact files but not lookalikes", () => {
    const hits = protectedFiles(
      ["packages/cli/package.json", "package.json", ".aletha/corrections.jsonl"],
      policy,
    );
    expect(hits).toEqual([{ file: "package.json", pattern: "package.json" }]);
  });
});

describe("policy floor", () => {
  // The inline copy above keeps the matcher tests stable; this test reads the real file so a PR
  // that drops a pattern guarding the gate itself goes red.
  const FLOOR = [
    "tools/**",
    ".github/**",
    ".githooks/**",
    ".claude/**",
    ".omp/**",
    // The product gate config (#245): the checks a stop hook runs.
    ".aletha/gate.json",
    // Agent instructions (at any depth, #128), skill entry files and scripts, and every pnpm
    // lockfile (#55, at any depth since #216: reference fixtures bring their own).
    "**/AGENTS.md",
    "**/pnpm-lock.yaml",
    ".agents/skills/*/SKILL.md",
    "**/scripts/**",
  ];

  it("the real .aletha/policy.json keeps the floor patterns", () => {
    const { protectedPaths } = loadPolicy();
    const missing = [...FLOOR, ".aletha/policy.json"].filter((p) => !protectedPaths.includes(p));
    expect(missing, "patterns missing from .aletha/policy.json protectedPaths").toEqual([]);
  });

  it("the real .aletha/policy.json protects runtime and discovered config, ignoring case", () => {
    const policy = loadPolicy();
    const mustHit = [
      ".nvmrc",
      ".npmrc",
      "packages/cli/.npmrc",
      ".pnpmfile.cjs",
      "fixtures/reference/x/.pnpmfile.cjs",
      "fixtures/reference/x/.npmrc",
      "fixtures/reference/x/pnpm-workspace.yaml",
      "fixtures/reference/vite-react/package.json",
      "packages/cli/eslint.config.js",
      "eslint.config.mjs",
      ".prettierrc",
      ".prettierrc.yaml",
      ".editorconfig",
      "packages/core/.gitattributes",
      "CLAUDE.md",
      "docs/CLAUDE.md",
      ".mcp.json",
      "Tools/hooks/stop.mjs",
      "TOOLS/gate/run.mjs",
    ];
    const hit = new Set(protectedFiles(mustHit, policy).map((h) => h.file));
    expect(
      mustHit.filter((file) => !hit.has(file)),
      "files not protected",
    ).toEqual([]);
    expect(protectedFiles(["packages/core/src/policy.ts"], policy)).toEqual([]);
  });
});

describe("instruction surface", () => {
  // Reads the real policy: agent instructions, skill entry files and scripts, the reviewer's
  // checklist (#344) and every lockfile need a human merge; the rest of the skill tree, fixture
  // source and the workspace `packages/*/package.json` files do not yet (#55, #29, #216).
  it("the real .aletha/policy.json protects instructions, skill entries, scripts, lockfile", () => {
    const mustHit = [
      "AGENTS.md",
      "packages/cli/AGENTS.md",
      "pnpm-lock.yaml",
      "fixtures/reference/vite-react/pnpm-lock.yaml",
      ".agents/skills/work-ticket/SKILL.md",
      ".agents/skills/review-pr/references/checklist.md",
      ".agents/skills/verify-aletha/scripts/drive.mjs",
      "packages/cli/scripts/build.mjs",
    ];
    const hit = new Set(protectedFiles(mustHit, loadPolicy()).map((h) => h.file));
    expect(
      mustHit.filter((file) => !hit.has(file)),
      "files not protected",
    ).toEqual([]);
  });

  it("the real .aletha/policy.json leaves skill references, feature maps, manifests, docs", () => {
    const mustMiss = [
      ".agents/skills/verify-aletha/features/x.md",
      ".agents/skills/work-ticket/references/feature.md",
      "packages/cli/package.json",
      "fixtures/reference/vite-react/src/App.jsx",
      "docs/architecture.md",
    ];
    expect(protectedFiles(mustMiss, loadPolicy())).toEqual([]);
  });

  it("the real .aletha/policy.json lets a verify-aletha driver merge alone, not its runner (#154)", () => {
    const runner = ".agents/skills/verify-aletha/scripts/drive.mjs";
    expect(
      humanMergeFiles([".agents/skills/verify-aletha/drivers/ratchet.mjs", runner], loadPolicy()),
    ).toEqual([{ file: runner, pattern: "**/scripts/**" }]);
  });
});

describe("shared agent-paths cases", () => {
  // The same file drives packages/cli/src/gate/agent-paths-cases.test.ts (the product).
  const { policy: policyFile, cases } = readFixture("agent-paths.json");
  const fixturePolicy = validatePolicy(readFixture(policyFile));

  it.each(cases)("$file: $why", ({ file, needs }) => {
    expect(humanMergeFiles([file], fixturePolicy)).toEqual(
      needs === null ? [] : [{ file, pattern: needs }],
    );
  });

  it("keeps input order over all cases", () => {
    const files = cases.map((c) => c.file);
    expect(humanMergeFiles(files, fixturePolicy).map((hit) => hit.file)).toEqual(
      cases.filter((c) => c.needs !== null).map((c) => c.file),
    );
  });

  it("without agentPaths gives protectedFiles' verdicts", () => {
    const files = cases.map((c) => c.file);
    const { protectedPaths } = fixturePolicy;
    expect(humanMergeFiles(files, { protectedPaths })).toEqual(
      protectedFiles(files, { protectedPaths }),
    );
  });

  it("the real .aletha/policy.json has the fixture's lists, so the cases pin this repo too", () => {
    const real = loadPolicy();
    expect(real.codeOwner).toBe("AlxBiermann");
    expect({ protectedPaths: real.protectedPaths, agentPaths: real.agentPaths }).toEqual({
      protectedPaths: fixturePolicy.protectedPaths,
      agentPaths: fixturePolicy.agentPaths,
    });
  });
});

describe("CLI --files-from", () => {
  // The list parsing and display themselves are pinned by fixtures/protected-paths/lists.json
  // (packages/cli/src/gate/protected-paths-cases.test.ts); these run the real entry point.
  const ROOT = resolve(import.meta.dirname, "../../..");
  const SCRIPT = join(import.meta.dirname, "protected-paths.mjs");
  const HEADER = "protected paths touched; this change needs a human merge:";
  const USAGE = "usage: node tools/gate/checks/protected-paths.mjs --files-from <file> [-z]\n";
  // A list file, not `input`: `/dev/stdin` of a spawned child is a socket on Linux (ENXIO).
  // Created in beforeAll, so a filtered run that skips every test here leaves nothing behind.
  let dir;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "aletha-stage0-protected-paths-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  let count = 0;

  /** Runs the script on `list` (written to a file) with `args` after `--files-from <file>`. */
  function check(list, ...args) {
    const file = join(dir, `list-${++count}`);
    writeFileSync(file, list);
    return stage0(["--files-from", file, ...args]);
  }

  function stage0(args) {
    const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it("-z keeps a newline inside a name and prints it JSON-quoted on one line", () => {
    expect(check(".agents/skills/a\nb/SKILL.md\0README.md\0", "-z")).toEqual({
      code: 1,
      stdout: `${HEADER}\n".agents/skills/a\\nb/SKILL.md" ← .agents/skills/*/SKILL.md\n`,
      stderr: "",
    });
  });

  it("-z before --files-from, names verbatim, records counted", () => {
    const file = join(dir, "spaces");
    writeFileSync(file, "README.md\0docs/ x.md \0docs/\r\0");
    expect(stage0(["-z", "--files-from", file])).toEqual({
      code: 0,
      stdout: "no protected paths touched (3 files checked)\n",
      stderr: "",
    });
  });

  it("-z does not trim: a trailing \\r stays in the name and in the output", () => {
    expect(check("tools/x\r\0", "-z")).toEqual({
      code: 1,
      stdout: `${HEADER}\n"tools/x\\r" ← tools/**\n`,
      stderr: "",
    });
  });

  it("without -z rejects a NUL-separated list instead of reading it as one name", () => {
    expect(check("README.md\0tools/a.mjs\0.github/workflows/x.yml\0")).toEqual({
      code: 1,
      stdout: "",
      stderr: "protected-paths: the list holds a NUL byte; pass -z to read it NUL-separated\n",
    });
  });

  it("without -z reads one trimmed path per line, so a newline splits a name", () => {
    expect(check(".agents/skills/a\nb/SKILL.md\n  tools/x.mjs  \n\n")).toEqual({
      code: 1,
      stdout:
        `${HEADER}\n.agents/skills/a ← (outside agentPaths)\nb/SKILL.md ← (outside agentPaths)\n` +
        "tools/x.mjs ← tools/**\n",
      stderr: "",
    });
  });

  it("names a file outside agentPaths of the repo policy, matched case-sensitively", () => {
    expect(check("Packages/a.ts\npackages/core/src/a.ts\n.gitignore\ndocs/CODEOWNERS\n")).toEqual({
      code: 1,
      stdout:
        `${HEADER}\nPackages/a.ts ← (outside agentPaths)\n.gitignore ← (outside agentPaths)\n` +
        "docs/CODEOWNERS ← **/CODEOWNERS\n",
      stderr: "",
    });
  });

  it.each([
    ["no arguments", []],
    ["only -z", ["-z"]],
    ["--files-from without a file", ["--files-from"]],
    ["an unknown argument", ["--files-from", "x", "-0"]],
    ["--files-from twice", ["--files-from", "x", "--files-from", "y"]],
  ])("rejects %s with the usage line", (_name, args) => {
    expect(stage0(args)).toEqual({ code: 1, stdout: "", stderr: USAGE });
  });
});

describe("the protected-paths job in .github/workflows/protected-paths.yml", () => {
  // Runs the job's `run:` blocks as GitHub runs a `shell: bash` step (bash -eo pipefail) with a stub
  // `gh`, real jq, and this tree's Stage 0; the Approve step only when the verdict step set
  // `clean=true` (its `if:`). In CI the job runs the base branch's copy, so a change to it is
  // exercised here before it merges.
  const ROOT = resolve(import.meta.dirname, "../../..");
  const yaml = readFileSync(join(ROOT, ".github", "workflows", "protected-paths.yml"), "utf8");
  const HEAD = `abcdef1${"0".repeat(33)}`;
  const OLD = `1234567${"0".repeat(33)}`;
  const BOT = "github-actions[bot]";
  // Temp dir and stubs are created in beforeAll, so a filtered run that skips every test here
  // leaves nothing behind.
  let dir;
  let bin;
  let silentNode;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "aletha-protected-paths-job-"));
    bin = join(dir, "bin");
    silentNode = join(dir, "silent-node");
    mkdirSync(bin);
    mkdirSync(silentNode);
    writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
    writeFileSync(join(silentNode, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const GH = [
    "#!/usr/bin/env bash",
    'printf "%s\\n" "$*" >> "$GH_LOG"',
    'case "$*" in',
    '  "api repos/o/r/pulls/7") cat "$PR_JSON" ;;',
    '  "api repos/o/r/pulls/7 --jq .head.sha") echo "$HEAD_AFTER" ;;',
    // GitHub links no ticket to these PRs (the Approve step's tools/ci/ticket-author.mjs, #789).
    '  "api graphql "*) echo \'{"data":{"repository":{"pullRequest":{"closingIssuesReferences":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}}\' ;;',
    '  "api --paginate repos/o/r/pulls/7/files") [ -z "$GH_FAIL" ] || exit 1; cat "$PAGES" ;;',
    '  "api repos/o/r/issues/7/labels --jq .[].name") printf "%s\\n" $LABELS ;;',
    '  "api -X DELETE repos/o/r/issues/7/labels/protected-paths") ;;',
    '  "api -X POST repos/o/r/issues/7/labels -f labels[]=protected-paths") ;;',
    '  "api --paginate repos/o/r/pulls/7/reviews") [ -z "$REVIEWS_FAIL" ] || exit 1; cat "$REVIEWS" ;;',
    '  "api -X PUT repos/o/r/pulls/7/reviews/"*"/dismissals -f event=DISMISS -f message="*)',
    '    [ -z "$DISMISS_FAIL" ] || { echo "gh: Forbidden (HTTP 403)" >&2; exit 1; } ;;',
    '  "api -X POST repos/o/r/pulls/7/reviews -f commit_id="*" -f event=APPROVE -f body="*)',
    // Like gh: the API's error body on stdout, its own `gh: … (HTTP 4xx)` line on stderr.
    '    [ -z "$APPROVE_FAIL" ] || { echo \'{"message":"body"}\'; echo "$APPROVE_FAIL" >&2; exit 1; }',
    "    echo '{\"id\":99}' ;;",
    '  *) echo "unexpected gh call: $*" >&2; exit 99 ;;',
    "esac",
    "",
  ].join("\n");
  let cases = 0;

  /** The step named `name`: its lines up to `run: |`, and its `run: |` block. */
  function stepOf(name) {
    const start = yaml.indexOf(`      - name: ${name}\n`);
    const run = yaml.indexOf("        run: |\n", start);
    expect(start, `step "${name}"`).toBeGreaterThan(-1);
    const body = [];
    for (const line of yaml.slice(run + "        run: |\n".length).split("\n")) {
      if (line !== "" && !line.startsWith("          ")) break;
      body.push(line.slice(10));
    }
    return { head: yaml.slice(start, run), block: body.join("\n") };
  }

  /** The `run: |` block of the step named `name`, after asserting it is a `shell: bash` step. */
  function runBlock(name) {
    const { head, block } = stepOf(name);
    expect(head).toContain("        shell: bash\n");
    return block;
  }

  const review = (id, user, state, commit = HEAD) => ({
    id,
    user: { login: user },
    state,
    commit_id: commit,
  });

  /**
   * Runs the steps on the API pages `pages` (arrays of `{ filename, previous_filename? }`).
   * `pr` overrides the pull request (`head`, `headRepo`, `base`), `reviews` are the PR's reviews,
   * `env` sets the stub's failure switches.
   */
  function job(
    pages,
    { labels = "", pr = {}, reviews = [], env: extra = {}, pathPrefix = "" } = {},
  ) {
    const temp = join(dir, `case-${++cases}`);
    mkdirSync(temp);
    const head = pr.head ?? HEAD;
    const pull = {
      changed_files: pages.flat().length,
      head: { sha: head, repo: pr.headRepo === null ? null : { full_name: pr.headRepo ?? "o/r" } },
      base: { ref: pr.base ?? "main" },
    };
    // Not `pr.json`: the list step writes the API answer there.
    writeFileSync(join(temp, "pull.json"), JSON.stringify(pull));
    writeFileSync(join(temp, "pages.json"), pages.map((page) => JSON.stringify(page)).join("\n"));
    writeFileSync(join(temp, "reviews.json"), JSON.stringify(reviews));
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      RUNNER_TEMP: temp,
      GITHUB_STEP_SUMMARY: join(temp, "summary.md"),
      GITHUB_OUTPUT: join(temp, "output"),
      GH_LOG: join(temp, "gh.log"),
      GH_TOKEN: "stub",
      REPO: "o/r",
      PR: "7",
      EVENT_HEAD: HEAD,
      DEFAULT_BRANCH: "main",
      EVENT_BASE: pr.eventBase ?? pr.base ?? "main",
      PR_JSON: join(temp, "pull.json"),
      HEAD_AFTER: head,
      PAGES: join(temp, "pages.json"),
      REVIEWS: join(temp, "reviews.json"),
      LABELS: labels,
      GH_FAIL: "",
      REVIEWS_FAIL: "",
      DISMISS_FAIL: "",
      APPROVE_FAIL: "",
      ...extra,
    };
    const step = (name, path = env.PATH) => {
      const result = spawnSync(
        "bash",
        ["--noprofile", "--norc", "-eo", "pipefail", "-c", runBlock(name)],
        { cwd: ROOT, encoding: "utf8", env: { ...env, PATH: path } },
      );
      return { code: result.status, out: result.stdout + result.stderr };
    };
    const read = (file) => {
      try {
        return readFileSync(join(temp, file), "utf8");
      } catch {
        return "";
      }
    };
    const outcome = (list, check, approve) => {
      const calls = read("gh.log").split("\n").filter(Boolean);
      const gh = calls.filter((call) => call.startsWith("api -X"));
      return { list, check, approve, calls, gh, summary: read("summary.md") };
    };
    const list = step("List changed files");
    if (list.code !== 0) return outcome(list, null, null);
    const check = step("Check protected paths", `${pathPrefix}${env.PATH}`);
    const clean = read("output").split("\n").includes("clean=true");
    return outcome(list, check, clean ? step("Approve") : null);
  }

  const approval = (count, sha = HEAD) =>
    `api -X POST repos/o/r/pulls/7/reviews -f commit_id=${sha} -f event=APPROVE ` +
    `-f body=protected-paths: nothing needs a human merge (${count} files checked at ${sha.slice(0, 7)})`;
  const dismissal = (id) =>
    `api -X PUT repos/o/r/pulls/7/reviews/${id}/dismissals -f event=DISMISS ` +
    "-f message=protected-paths: this change needs a human merge";
  const LABEL = "api -X POST repos/o/r/issues/7/labels -f labels[]=protected-paths";

  it("declares the steps it runs: the verdict's id, the Approve step's condition, one judge per PR", () => {
    expect(stepOf("Check protected paths").head).toContain("        id: verdict\n");
    expect(stepOf("Approve").head).toContain("        if: steps.verdict.outputs.clean == 'true'\n");
    expect(yaml).toContain(
      "concurrency:\n  group: protected-paths-${{ github.event.pull_request.number }}\n" +
        "  cancel-in-progress: false\n",
    );
    expect(yaml).toContain(
      "\npermissions:\n  contents: read\n" +
        "  # tools/ci/ticket-author.mjs (Approve step) reads the tickets the PR names: REST issues/<N> and\n" +
        "  # GraphQL closingIssuesReferences. Without it a private repository withholds every ticket PR.\n" +
        "  issues: read\n  pull-requests: write\n\n",
    );
  });

  it("keeps a newline in a name across pages and renames, labels the PR, exits 1", () => {
    const result = job([
      [{ filename: ".agents/skills/a\nb/SKILL.md" }, { filename: "README.md" }],
      [{ filename: "docs/new.md", previous_filename: "tools/old\r" }],
    ]);
    expect(result.list.code).toBe(0);
    expect(result.check).toEqual({
      code: 1,
      out:
        "protected paths touched; this change needs a human merge:\n" +
        '".agents/skills/a\\nb/SKILL.md" ← .agents/skills/*/SKILL.md\n' +
        '"tools/old\\r" ← tools/**\n',
    });
    expect(result.gh).toEqual([LABEL]);
    expect(result.approve).toBeNull();
    expect(result.summary).toContain('".agents/skills/a\\nb/SKILL.md" ← .agents/skills/*/SKILL.md');
  });

  it("counts NUL records, removes a stale label and approves the checked head", () => {
    const result = job(
      [
        [{ filename: "README.md" }, { filename: "docs/ x.md " }],
        [{ filename: "docs/a\nb.md", previous_filename: "docs/old.md" }],
      ],
      { labels: "bug protected-paths", reviews: [review(5, BOT, "APPROVED", OLD)] },
    );
    expect(result.check).toEqual({
      code: 0,
      out: "no protected paths touched (4 files checked)\n",
    });
    expect(result.approve).toEqual({ code: 0, out: "approved abcdef1\n" });
    expect(result.gh).toEqual([
      "api -X DELETE repos/o/r/issues/7/labels/protected-paths",
      approval(4),
    ]);
  });

  it("gives no second approval when github-actions[bot] already approved this head", () => {
    const reviews = [review(5, BOT, "DISMISSED"), review(6, "AlxBiermann", "APPROVED")];
    const fresh = job([[{ filename: "README.md" }]], { reviews });
    expect(fresh.gh).toEqual([approval(1)]);
    const again = job([[{ filename: "README.md" }]], {
      reviews: [...reviews, review(7, BOT, "APPROVED")],
    });
    expect(again.approve).toEqual({ code: 0, out: "already approved at abcdef1\n" });
    expect(again.gh).toEqual([]);
  });

  it.each([
    [
      "the head repository is a fork",
      { headRepo: "fork/r" },
      "the head repository 'fork/r' is not o/r",
    ],
    ["the head repository is gone", { headRepo: null }, "the head repository '' is not o/r"],
    [
      "the base is not the default branch",
      { base: "release" },
      "the base branch is 'release' for this run and 'release' now, not main",
    ],
    [
      "the run was started for another base, retargeted to the default branch since",
      { eventBase: "other", base: "main" },
      "the base branch is 'other' for this run and 'main' now, not main",
    ],
    [
      "the run was started for the default branch, retargeted away since",
      { eventBase: "main", base: "other" },
      "the base branch is 'main' for this run and 'other' now, not main",
    ],
  ])("approves nothing when %s, and stays green", (_name, pr, reason) => {
    const result = job([[{ filename: "README.md" }]], { pr });
    expect(result.check.code).toBe(0);
    expect(result.approve).toEqual({ code: 0, out: `not approved: ${reason}\n` });
    expect(result.gh).toEqual([]);
    expect(result.calls.some((call) => call.includes("/reviews"))).toBe(false);
  });

  it("stays green with a warning when the approval is refused (Actions may not approve yet)", () => {
    const refused = "gh: GitHub Actions is not permitted to approve pull requests. (HTTP 422)";
    const result = job([[{ filename: "README.md" }]], { env: { APPROVE_FAIL: refused } });
    expect(result.check.code).toBe(0);
    expect(result.approve).toEqual({
      code: 0,
      out: `::warning::approval not submitted at abcdef1: ${refused}\n`,
    });
    expect(result.gh).toEqual([approval(1)]);
    expect(result.summary).toContain("actions.can_approve_pull_request_reviews");
    expect(result.summary).toContain("node tools/setup/github.mjs --apply");
  });

  it("stays green with a warning and approves nothing when the reviews cannot be read", () => {
    const result = job([[{ filename: "README.md" }]], { env: { REVIEWS_FAIL: "1" } });
    expect(result.approve).toEqual({
      code: 0,
      out: "::warning::approval not submitted at abcdef1: the reviews could not be read\n",
    });
    expect(result.gh).toEqual([]);
  });

  it("stays green with a warning and approves nothing when the reviews are not a list", () => {
    const result = job([[{ filename: "README.md" }]], { reviews: { message: "Not Found" } });
    expect(result.approve.code).toBe(0);
    expect(result.approve.out).toContain(
      "::warning::approval not submitted at abcdef1: the reviews are not a JSON list\n",
    );
    expect(result.gh).toEqual([]);
  });

  const NOT_HEX = "z".repeat(40);
  it.each([
    ["the PR is at another head than the event", { env: { EVENT_HEAD: OLD } }, "head is"],
    ["the event names no head", { env: { EVENT_HEAD: "" } }, "head is"],
    [
      "the event head is 40 characters but not hex",
      { pr: { head: NOT_HEX }, env: { EVENT_HEAD: NOT_HEX } },
      `head is '${NOT_HEX}', not '${NOT_HEX}'`,
    ],
    [
      "the head moves while the files are listed",
      { env: { HEAD_AFTER: OLD } },
      "while its files were listed",
    ],
  ])("fails the list step and approves nothing when %s", (_name, options, message) => {
    const result = job([[{ filename: "README.md" }]], options);
    expect(result.list.code).toBe(1);
    expect(result.list.out).toContain(`::error::PR #7 `);
    expect(result.list.out).toContain(message);
    expect(result.check).toBeNull();
    expect(result.gh).toEqual([]);
  });

  it("judges a PR that edits its own judge by the base: withdraws only the bot's approvals, labels, exits 1", () => {
    const result = job(
      [
        [
          { filename: ".github/workflows/protected-paths.yml" },
          { filename: ".aletha/policy.json" },
          { filename: "tools/x.mjs" },
          { filename: ".github/CODEOWNERS" },
        ],
      ],
      {
        reviews: [
          review(11, BOT, "APPROVED", OLD),
          review(12, BOT, "APPROVED"),
          review(13, BOT, "DISMISSED"),
          review(14, "AlxBiermann", "APPROVED"),
          review(15, BOT, "COMMENTED"),
        ],
      },
    );
    expect(result.check.code).toBe(1);
    expect(result.check.out).toContain(".github/workflows/protected-paths.yml ← .github/**\n");
    expect(result.check.out).toContain(".aletha/policy.json ← .aletha/policy.json\n");
    expect(result.check.out).toContain("tools/x.mjs ← tools/**\n");
    expect(result.check.out).toContain(".github/CODEOWNERS ← .github/**\n");
    expect(result.approve).toBeNull();
    expect(result.gh).toEqual([dismissal(11), dismissal(12), LABEL]);
  });

  it("names a failed withdrawal, still labels the PR and exits 1", () => {
    const result = job([[{ filename: "tools/x.mjs" }]], {
      reviews: [review(11, BOT, "APPROVED")],
      env: { DISMISS_FAIL: "1" },
    });
    expect(result.check.code).toBe(1);
    expect(result.check.out).toContain(
      "::error::could not dismiss approval 11 of github-actions[bot]",
    );
    expect(result.gh).toEqual([dismissal(11), LABEL]);
    const unlisted = job([[{ filename: "tools/x.mjs" }]], { env: { REVIEWS_FAIL: "1" } });
    expect(unlisted.check.code).toBe(1);
    expect(unlisted.check.out).toContain("::error::could not list the reviews of PR #7");
    expect(unlisted.gh).toEqual([LABEL]);
  });

  it("accepts `(outside agentPaths)` hit lines: labels the PR and exits 1", () => {
    const result = job([[{ filename: "packages/core/src/a.ts" }, { filename: ".gitignore" }]]);
    expect(result.check).toEqual({
      code: 1,
      out:
        "protected paths touched; this change needs a human merge:\n" +
        ".gitignore ← (outside agentPaths)\n",
    });
    expect(result.gh).toEqual([LABEL]);
    expect(result.summary).toContain(".gitignore ← (outside agentPaths)");
  });

  it("fails closed when Stage 0 exits 0 without its result line: no approval, no withdrawal", () => {
    const result = job([[{ filename: "README.md" }]], {
      pathPrefix: `${silentNode}:`,
      reviews: [review(11, BOT, "APPROVED")],
    });
    expect(result.check.code).toBe(1);
    expect(result.check.out).toContain(
      "::error::unexpected result from protected-paths.mjs (exit 0)",
    );
    expect(result.approve).toBeNull();
    expect(result.gh).toEqual([]);
  });

  it("fails the list step when the files API fails", () => {
    const result = job([[{ filename: "README.md" }]], { env: { GH_FAIL: "1" } });
    expect(result.list.code).not.toBe(0);
    expect(result.check).toBeNull();
  });
});
