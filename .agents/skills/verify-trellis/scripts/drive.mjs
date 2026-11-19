#!/usr/bin/env node
// Drives the Trellis CLI from sources against temp copies of fixture repos.
// Usage: node .agents/skills/verify-trellis/scripts/drive.mjs doctor|cleanup|list|<feature>
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(ROOT, "packages/cli/src/bin.ts");
const FIXTURES = join(ROOT, "fixtures");
const TEMP_PREFIX = "trellis-verify-";
/** File in every temp dir holding the PID of the process that owns it; `cleanup` reads it. */
export const OWNER_MARKER = ".trellis-verify-pid";
/** A temp dir without a marker is a leftover once it is this old (the marker may be in flight). */
const UNMARKED_MAX_AGE_MS = 60 * 60 * 1000;
const MIN_NODE_MAJOR = 24;

/**
 * Environment for git and the CLI: inherited without `GIT_*` (a calling hook's GIT_DIR or
 * GIT_INDEX_FILE would point git at this repo) and without `GITHUB_ACTIONS`/`GITHUB_HEAD_REF` (in
 * CI they name this repo's PR branch, which `trellis evidence` would take for the temp repo's),
 * with a fixed git identity.
 */
export const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && key !== "GITHUB_ACTIONS" && key !== "GITHUB_HEAD_REF",
    ),
  ),
  GIT_AUTHOR_NAME: "trellis-verify",
  GIT_AUTHOR_EMAIL: "trellis-verify@example.invalid",
  GIT_COMMITTER_NAME: "trellis-verify",
  GIT_COMMITTER_EMAIL: "trellis-verify@example.invalid",
};

class DriveFailure extends Error {}

/** Creates a fresh `trellis-verify-*` temp dir with an owner marker holding this process's PID. */
export function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  writeFileSync(join(dir, OWNER_MARKER), String(process.pid));
  return dir;
}

/** Copies `fixtures/<name>/` into a fresh `trellis-verify-*` temp dir and returns its path. */
export function copyFixture(name) {
  const source = join(FIXTURES, name);
  if (!existsSync(source)) throw new DriveFailure(`fixture missing: fixtures/${name}/`);
  const dir = makeTempDir();
  cpSync(source, dir, { recursive: true });
  return dir;
}

/** Runs a callback with temp copies of the named fixtures; removes them afterwards, always. */
export function withFixtures(names, callback) {
  const dirs = [];
  try {
    for (const name of names) dirs.push(copyFixture(name));
    return callback(...dirs);
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs `trellis <args>` from sources in `cwd`; returns `{ code, out }` with stderr appended. */
export function trellis(args, cwd) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: ENV });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, out: result.stdout + result.stderr };
}

/** Runs `git <args>` in `cwd` with a fixed identity; throws with git's message on failure. */
export function git(args, cwd) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new DriveFailure(`git ${args.join(" ")}: ${result.stderr.trim()}`);
}

/**
 * Makes `dir` an empty git repo on `main` that ignores the root-anchored `excluded` paths, with
 * auto-maintenance off: a commit would start it detached, still writing into `.git` on removal.
 */
export function initRepo(dir, excluded) {
  git(["init", "-q", "-b", "main"], dir);
  git(["config", "maintenance.auto", "false"], dir);
  git(["config", "gc.auto", "0"], dir);
  mkdirSync(join(dir, ".git/info"), { recursive: true });
  appendFileSync(join(dir, ".git/info/exclude"), excluded.map((path) => `/${path}\n`).join(""));
}

/** Makes `dir` a git repo with everything committed on `main`, then checks out branch `feature`. */
export function initGitRepo(dir) {
  initRepo(dir, [OWNER_MARKER]);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "base"], dir);
  git(["switch", "-q", "-c", "feature"], dir);
}

/** Appends a line to each of `paths` in `dir` and commits the change. */
export function commitChange(dir, paths) {
  for (const path of paths) appendFileSync(join(dir, path), "// changed\n");
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", `change ${paths.join(", ")}`], dir);
}

/** Runs `trellis <args>` in `cwd`, prints the transcript, and asserts exit code and output. */
export function expectRun({ label, args, cwd, exit, includes = [] }) {
  const { code, out } = trellis(args, cwd);
  console.log(`## ${label}`);
  console.log(`$ trellis ${args.join(" ")}   (cwd: temp copy)`);
  process.stdout.write(out.endsWith("\n") || out === "" ? out : `${out}\n`);
  console.log(`exit ${code}`);
  const problems = [];
  if (code !== exit) problems.push(`expected exit ${exit}, got ${code}`);
  for (const text of includes) {
    if (!out.includes(text)) problems.push(`expected output to contain "${text}"`);
  }
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
}

/** Fixture files the drivers below rely on; `doctor` checks that each exists. */
const FIXTURE_FILES = [
  "policy/valid/.trellis/policy.json",
  "policy/invalid/.trellis/policy.json",
  "feature-map/repo/.agents/skills/verify-demo/features/greet.md",
  "feature-map/repo/src/greet/index.js",
  "feature-map/repo/src/other.js",
  "feature-map/missing-section/no-gotchas.md",
  "feature-map/placeholder/todo.md",
  "feature-map/bad-status/bad-status.md",
  "evidence/repo/src/app.js",
  "evidence/repo/.trellis/policy.json",
  "protected-paths/repo/.trellis/policy.json",
  "protected-paths/repo/lists/hits.txt",
  "protected-paths/repo/lists/clean.txt",
  "protected-paths/repo/policies/no-protected-paths.json",
  "protected-paths/repo/policies/unsupported-glob.json",
  "protected-paths/lists.json",
  "protected-paths/agent-paths-policy.json",
  "codeowners/policy.json",
  "codeowners/CODEOWNERS",
  "ratchet/two-violations.json",
  "ratchet/three-violations.json",
  "ratchet/one-violation.json",
  "ratchet/parse-error.json",
  "corrections/queue/.trellis/corrections.jsonl",
  "corrections/invalid/.trellis/corrections.jsonl",
  "corrections/repo/src/app.js",
];

/**
 * Reads a bundle with the Stage 0 modules; runs in a child process with `ENV`, so an inherited
 * GIT_DIR cannot point Stage 0's git calls at this repo. Prints `{ errors, runs, hash }` as JSON.
 */
const STAGE0_READ = `
const [bundleModule, hashModule, dir, issue] = process.argv.slice(1);
const { readBundle } = await import(bundleModule);
const { sourceHash } = await import(hashModule);
const { bundle, errors } = readBundle(dir, Number(issue));
const runs = bundle === null ? null : bundle.runs.map((r) => ({ id: r.id, sourceHash: r.sourceHash }));
process.stdout.write(JSON.stringify({ errors, runs, hash: sourceHash(dir) }));
`;

/**
 * Asserts that the Stage 0 reader (`tools/lib/evidence-bundle.mjs`) accepts the bundle the CLI
 * wrote for `issue` in `dir`, and that every run's `sourceHash` equals Stage 0's `sourceHash`.
 */
function expectStage0Accepts(dir, issue) {
  console.log(`## Stage 0 reads the bundle the CLI wrote`);
  const modules = ["tools/lib/evidence-bundle.mjs", "tools/lib/source-hash.mjs"].map(
    (path) => pathToFileURL(join(ROOT, path)).href,
  );
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", STAGE0_READ, ...modules, dir, String(issue)],
    { cwd: dir, encoding: "utf8", env: ENV },
  );
  if (result.error) throw result.error;
  let read;
  try {
    read = JSON.parse(result.stdout);
  } catch {
    throw new DriveFailure(`Stage 0 read failed (exit ${result.status}): ${result.stderr.trim()}`);
  }
  if (read.runs === null) {
    throw new DriveFailure(`Stage 0 rejects the bundle: ${read.errors.join("; ") || "missing"}`);
  }
  const differing = read.runs.filter((r) => r.sourceHash !== read.hash).map((r) => r.id);
  if (differing.length > 0) {
    throw new DriveFailure(`sourceHash differs from tools/lib/source-hash.mjs: ${differing}`);
  }
  console.log(`tools/lib/evidence-bundle.mjs: ${read.runs.length} run(s) valid`);
  console.log(`tools/lib/source-hash.mjs: ${read.hash} = sourceHash of every run\nok\n`);
}

/** Runs `node <args>` in `cwd` with `ENV`; returns `{ code, stdout, stderr }`. */
function node(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8", env: ENV });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Runs Stage 0's `tools/gate/checks/protected-paths.mjs` (which always reads this repo's policy)
 * and `trellis gate protected-paths` with a copy of that policy on the same file list in `dir`
 * (`-z`: NUL-separated); asserts that exit code, stdout and stderr are identical byte for byte,
 * and the exit code is `exit` (`null`: 0 or 1, the two result shapes).
 */
function expectSameAsStage0(dir, list, exit, nul = false) {
  const stage0Script = "tools/gate/checks/protected-paths.mjs";
  const policy = "repo-policy.json";
  const z = nul ? ["-z"] : [];
  const shownZ = nul ? " -z" : "";
  cpSync(join(ROOT, ".trellis/policy.json"), join(dir, policy));
  const runs = [
    {
      shown: `node ${stage0Script} --files-from ${list}${shownZ}   (cwd: temp copy)`,
      result: node([join(ROOT, stage0Script), "--files-from", list, ...z], dir),
    },
    {
      shown: `trellis gate protected-paths --files-from ${list}${shownZ} --policy ${policy}   (cwd: temp copy, ${policy} = this repo's .trellis/policy.json)`,
      result: node(
        [BIN, "gate", "protected-paths", "--files-from", list, ...z, "--policy", policy],
        dir,
      ),
    },
  ];
  console.log(`## Stage 0 and trellis agree on ${list}${shownZ} with this repo's policy`);
  for (const { shown, result } of runs) {
    console.log(`$ ${shown}`);
    process.stdout.write(result.stdout + result.stderr);
    console.log(`exit ${result.code}`);
  }
  const [stage0, product] = runs.map((run) => run.result);
  const problems = [];
  if (exit === null ? product.code !== 0 && product.code !== 1 : product.code !== exit) {
    problems.push(`expected exit ${exit ?? "0 or 1"}, got ${product.code}`);
  }
  for (const key of ["code", "stdout", "stderr"]) {
    if (stage0[key] !== product[key]) problems.push(`${key} differs from Stage 0`);
  }
  if (problems.length > 0) throw new DriveFailure(`${list}: ${problems.join("; ")}`);
  console.log("ok\n");
}

/** Runs git in `cwd` with author and committer date `date` (fixed SHAs); returns trimmed stdout. */
function gitAt(args, cwd, date) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new DriveFailure(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** Writes `files` (path → content) in `dir` and commits everything at `date`; returns the SHA. */
function commitAt(dir, message, date, files) {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content);
  gitAt(["add", "-A"], dir, date);
  gitAt(["commit", "-q", "-m", message], dir, date);
  return gitAt(["rev-parse", "HEAD"], dir, date);
}

/** Like `expectRun`, but the whole output (stdout, then stderr) must equal `out`. */
function expectExact({ label, args, cwd, exit, out: expected }) {
  const { code, out } = trellis(args, cwd);
  console.log(`## ${label}`);
  console.log(`$ trellis ${args.join(" ")}   (cwd: temp copy)`);
  process.stdout.write(out);
  console.log(`exit ${code}`);
  if (code !== exit || out !== expected) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and output ${JSON.stringify(expected)}, got exit ${code} and ${JSON.stringify(out)}`,
    );
  }
  console.log("ok\n");
}

/** Lints a queue file with Stage 0's `lintCorrections`; prints the errors as JSON. */
const STAGE0_LINT_QUEUE = `
const [module, file] = process.argv.slice(1);
const { lintCorrections } = await import(module);
const { readFileSync } = await import("node:fs");
process.stdout.write(JSON.stringify(lintCorrections(readFileSync(file, "utf8"))));
`;

/** Asserts that the Stage 0 check `tools/gate/checks/corrections.mjs` accepts the queue at `file`. */
function expectStage0AcceptsQueue(dir, file) {
  console.log(`## Stage 0 accepts the queue the CLI wrote`);
  const module = pathToFileURL(join(ROOT, "tools/gate/checks/corrections.mjs")).href;
  const result = node(["--input-type=module", "-e", STAGE0_LINT_QUEUE, module, file], dir);
  let errors;
  try {
    errors = JSON.parse(result.stdout);
  } catch {
    throw new DriveFailure(`Stage 0 lint failed (exit ${result.code}): ${result.stderr.trim()}`);
  }
  if (errors.length > 0) throw new DriveFailure(`Stage 0 rejects ${file}: ${errors.join("; ")}`);
  const lines = readFileSync(join(dir, file), "utf8").split("\n").length - 1;
  console.log(`tools/gate/checks/corrections.mjs: ${file} ok (${lines} lines)\nok\n`);
}

const POLICY_FILE = ".trellis/policy.json";

/**
 * `branchPrefix` of the policy in `dir`, the prefix of its ticket branches; a non-empty string.
 * `source` names the policy in messages (a temp copy is gone once the drive fails).
 */
function branchPrefixOf(dir, source) {
  let prefix;
  try {
    prefix = JSON.parse(readFileSync(join(dir, POLICY_FILE), "utf8"))?.branchPrefix;
  } catch (error) {
    throw new DriveFailure(`${source}: cannot read the policy (${error.message})`);
  }
  if (typeof prefix !== "string" || prefix === "") {
    throw new DriveFailure(`${source}: branchPrefix must be a non-empty string`);
  }
  return prefix;
}

const evidenceTranscript = (id) => `→ .trellis/evidence/1/${id}.txt`;

/** On a ticket branch of issue 1: captures runs, then checks, summarizes and reads them back. */
function driveEvidenceCapture(repo) {
  expectRun({
    label: "run records a passing run and its transcript",
    args: ["evidence", "run", "P1", "true succeeds", "--", "true"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P1 exit 0 ${evidenceTranscript("P1")}`],
  });
  if (!existsSync(join(repo, ".trellis/evidence/1/P1.txt"))) {
    throw new DriveFailure("run: transcript .trellis/evidence/1/P1.txt was not written");
  }
  expectRun({
    label: "--expect-exit 1 on a failing command records a passing run",
    args: ["evidence", "run", "P2", "false fails", "--expect-exit", "1", "--", "false"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P2 exit 1 ${evidenceTranscript("P2")}`],
  });
  expectRun({
    label: "an output assertion that does not match fails the run",
    args: ["evidence", "run", "P3", "greets", "--expect-output", "^bye$", "--", "echo hello"],
    cwd: repo,
    exit: 1,
    includes: ["✖ P3 output does not match /^bye$/", "hello"],
  });
  expectRun({
    label: "capturing the same id again replaces the run",
    args: ["evidence", "run", "P3", "greets", "--expect-output", "^hello$", "--", "echo hello"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P3 exit 0, output matches /^hello$/ ${evidenceTranscript("P3")}`],
  });
  expectStage0Accepts(repo, 1);
  expectRun({
    label: "rerun --check passes on unchanged sources",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 0,
    includes: ["✔ P1", "✔ P2", "✔ P3"],
  });
  expectRun({
    label: "summary lists every run",
    args: ["evidence", "summary"],
    cwd: repo,
    exit: 0,
    includes: ["| P1 | true succeeds |", "| P2 | false fails |", "| P3 | greets |"],
  });
}

/** After a source change: every run is stale until `rerun` captures it again. */
function driveEvidenceStale(repo) {
  commitChange(repo, ["src/app.js"]);
  expectRun({
    label: "rerun --check after a source change reports every run as stale",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 1,
    includes: ["stale: P1", "stale: P2", "stale: P3", "3 run(s) stale"],
  });
  expectRun({
    label: "rerun captures again on the current sources",
    args: ["evidence", "rerun"],
    cwd: repo,
    exit: 0,
    includes: ["✔ P1", "✔ P2", "✔ P3"],
  });
  expectRun({
    label: "rerun --check passes again",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 0,
  });
  expectStage0Accepts(repo, 1);
}

/**
 * Off a ticket branch of the policy's `prefix` (on `feature`, then on a branch with this repo's
 * `ownPrefix`), and without a `branchPrefix` in the policy: refused, `rerun --check` excepted.
 */
function driveEvidenceRefusals(dir, prefix, ownPrefix) {
  const offBranch = `not on a ticket branch (${prefix}<N>-…)`;
  const run = ["evidence", "run", "P1", "true succeeds", "--", "true"];
  expectRun({
    label: "run off a ticket branch is refused with the policy's branch pattern and the next step",
    args: run,
    cwd: dir,
    exit: 1,
    includes: [`evidence run: ${offBranch}`, "node tools/ticket.mjs start <N>"],
  });
  expectRun({
    label: "rerun --check off a ticket branch has nothing to re-run",
    args: ["evidence", "rerun", "--check"],
    cwd: dir,
    exit: 0,
    includes: [`evidence: ${offBranch}, nothing to re-run`],
  });
  git(["switch", "-q", "-c", `${ownPrefix}1-probe`], dir);
  expectRun({
    label: `run on ${ownPrefix}1-probe is refused: the fixture's policy says ${prefix}`,
    args: run,
    cwd: dir,
    exit: 1,
    includes: [`evidence run: ${offBranch}`],
  });
  const policy = JSON.parse(readFileSync(join(dir, POLICY_FILE), "utf8"));
  delete policy.branchPrefix;
  writeFileSync(join(dir, POLICY_FILE), `${JSON.stringify(policy, null, 2)}\n`);
  expectRun({
    label: "rerun --check is refused when the policy has no branchPrefix",
    args: ["evidence", "rerun", "--check"],
    cwd: dir,
    exit: 1,
    includes: [
      `evidence rerun: the ticket branch prefix (branchPrefix) comes from ${POLICY_FILE}, which cannot be used:\n  branchPrefix: `,
    ],
  });
}

/** One driver per feature-map file in `features/` (file name without `.md`). */
const FEATURES = {
  correct: () =>
    withFixtures(
      ["corrections/queue", "corrections/invalid", "corrections/repo"],
      (queue, invalid, repo) => {
        const tag = "HACK";
        const pad = (n) => String(n).padStart(2, "0");
        const localToday = (d = new Date()) =>
          `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        // Sampled on both sides of the run, so a drive across local midnight passes too.
        const dateBefore = localToday();
        for (const dir of [queue, invalid, repo]) initRepo(dir, [OWNER_MARKER]);
        expectExact({
          label:
            "report lists the class with two unenforced entries, not the enforced or single one",
          args: ["correct", "report"],
          cwd: queue,
          exit: 0,
          out: "missing-evidence 2\n",
        });
        expectRun({
          label: "add appends a second flaky-test entry with today's date",
          args: [
            "correct",
            "add",
            "--class",
            "flaky-test",
            "--source",
            "https://github.com/acme/widgets/pull/8",
            "--note",
            "A test raced its own temp directory.",
          ],
          cwd: queue,
          exit: 0,
          includes: ["correct add: appended flaky-test (", ") to .trellis/corrections.jsonl\n"],
        });
        const dates = new Set([dateBefore, localToday()]);
        const last = readFileSync(join(queue, ".trellis/corrections.jsonl"), "utf8")
          .trimEnd()
          .split("\n")
          .at(-1);
        const expected = [...dates].map((date) =>
          JSON.stringify({
            date,
            class: "flaky-test",
            source: "https://github.com/acme/widgets/pull/8",
            note: "A test raced its own temp directory.",
            rule: null,
          }),
        );
        if (!expected.includes(last)) {
          throw new DriveFailure(`add wrote ${last}, expected ${expected.join(" or ")}`);
        }
        expectStage0AcceptsQueue(queue, ".trellis/corrections.jsonl");
        expectExact({
          label: "report now lists both classes, by name at equal counts",
          args: ["correct", "report"],
          cwd: queue,
          exit: 0,
          out: "flaky-test 2\nmissing-evidence 2\n",
        });

        // Fixed identity and dates give the same SHAs on every drive.
        commitAt(repo, "base", "2020-01-01T10:00:00Z", {});
        const hack = commitAt(repo, "feat: retry", "2026-11-01T10:00:00Z", {
          "src/app.js": `const a = 1;\n  retry(); // ${tag}: the API drops the first call\nexport { a };\n`,
        });
        const cache = commitAt(repo, "feat: cache", "2026-11-02T10:00:00Z", { "cache.txt": "x\n" });
        gitAt(["revert", "--no-edit", cache], repo, "2026-11-03T10:00:00Z");
        const reverted = gitAt(["rev-parse", "HEAD"], repo, "2026-11-03T10:00:00Z");
        const shownSince = "main since 2026-01-01";
        expectExact({
          label: "collect adds the workaround comment and the revert since the date",
          args: ["correct", "collect", "--since", "2026-01-01"],
          cwd: repo,
          exit: 0,
          out: [
            `+ workaround-comment ${hack}:src/app.js:2`,
            `+ revert ${reverted}`,
            `correct collect: 2 entries added to .trellis/corrections.jsonl (1 revert, 1 workaround-comment), 0 already queued; ${shownSince}`,
            "",
          ].join("\n"),
        });
        expectStage0AcceptsQueue(repo, ".trellis/corrections.jsonl");
        expectExact({
          label: "a second collect adds nothing: the sources are already queued",
          args: ["correct", "collect", "--since", "2026-01-01"],
          cwd: repo,
          exit: 0,
          out: `correct collect: 0 entries added to .trellis/corrections.jsonl (0 revert, 0 workaround-comment), 2 already queued; ${shownSince}\n`,
        });
        expectExact({
          label: "a later --since leaves out the older comment commit",
          args: ["correct", "collect", "--since", "2026-11-02", "--file", "later.jsonl"],
          cwd: repo,
          exit: 0,
          out: [
            `+ revert ${reverted}`,
            "correct collect: 1 entry added to later.jsonl (1 revert, 0 workaround-comment), 0 already queued; main since 2026-11-02",
            "",
          ].join("\n"),
        });
        gitAt(["remote", "add", "origin", "git@github.com:acme/widgets.git"], repo, "2026-11-04");
        expectExact({
          label: "with a GitHub origin the sources are blob and commit URLs",
          args: ["correct", "collect", "--since", "2026-01-01", "--file", "github.jsonl"],
          cwd: repo,
          exit: 0,
          out: [
            `+ workaround-comment https://github.com/acme/widgets/blob/${hack}/src/app.js#L2`,
            `+ revert https://github.com/acme/widgets/commit/${reverted}`,
            `correct collect: 2 entries added to github.jsonl (1 revert, 1 workaround-comment), 0 already queued; ${shownSince}`,
            "",
          ].join("\n"),
        });
        expectExact({
          label: "an impossible --since date is rejected",
          args: ["correct", "collect", "--since", "2026-02-30"],
          cwd: repo,
          exit: 1,
          out: 'correct collect: --since must be a YYYY-MM-DD date, got "2026-02-30"\n',
        });

        const invalidQueue = readFileSync(join(invalid, ".trellis/corrections.jsonl"), "utf8");
        const named = [
          "correct: .trellis/corrections.jsonl is invalid; nothing written",
          "  .trellis/corrections.jsonl:2: class: must be kebab-case (a-z, 0-9, -)",
          "fix: correct each named line; the line format is in the `correct` skill",
          "",
        ].join("\n");
        expectExact({
          label: "report refuses an invalid queue, naming line and key",
          args: ["correct", "report"],
          cwd: invalid,
          exit: 1,
          out: named,
        });
        expectExact({
          label: "add refuses to append to an invalid queue",
          args: ["correct", "add", "--class", "flaky-test", "--source", "s", "--note", "n"],
          cwd: invalid,
          exit: 1,
          out: named,
        });
        if (readFileSync(join(invalid, ".trellis/corrections.jsonl"), "utf8") !== invalidQueue) {
          throw new DriveFailure("add changed the invalid queue");
        }
        console.log("## the invalid queue is unchanged\nok\n");
      },
    ),
  evidence: () =>
    withFixtures(["evidence/repo", "evidence/repo"], (repo, offBranch) => {
      const prefix = branchPrefixOf(repo, `fixtures/evidence/repo/${POLICY_FILE}`);
      const ownPrefix = branchPrefixOf(ROOT, POLICY_FILE);
      if (prefix === ownPrefix) {
        throw new DriveFailure(
          `fixtures/evidence/repo/.trellis/policy.json: branchPrefix must differ from this repo's ` +
            `(${JSON.stringify(ownPrefix)}), or the drive cannot tell that the CLI reads it`,
        );
      }
      console.log(`## the fixture's branchPrefix is ${prefix}, this repo's ${ownPrefix}\n`);
      initGitRepo(repo);
      git(["switch", "-q", "-c", `${prefix}1-probe`], repo);
      driveEvidenceCapture(repo);
      driveEvidenceStale(repo);
      initGitRepo(offBranch);
      driveEvidenceRefusals(offBranch, prefix, ownPrefix);
    }),
  "gate-codeowners": () =>
    withFixtures(["codeowners"], (dir) => {
      const expected = readFileSync(join(dir, "CODEOWNERS"), "utf8");
      expectRun({
        label: "prints the CODEOWNERS file the policy implies",
        args: ["gate", "codeowners", "--policy", "policy.json"],
        cwd: dir,
        exit: 0,
        includes: [expected],
      });
      mkdirSync(join(dir, ".trellis"));
      cpSync(join(dir, "policy.json"), join(dir, ".trellis/policy.json"));
      expectRun({
        label: "--check without --policy reads .trellis/policy.json and accepts the rendering",
        args: ["gate", "codeowners", "--check", "CODEOWNERS"],
        cwd: dir,
        exit: 0,
        includes: ["codeowners ok: CODEOWNERS\n"],
      });
      writeFileSync(join(dir, "stale"), `${expected}/docs/ @someone\n`);
      expectRun({
        label: "--check names the first line of a stale file",
        args: ["gate", "codeowners", "--policy", "policy.json", "--check", "stale"],
        cwd: dir,
        exit: 1,
        includes: [
          `codeowners: stale differs from the rendering of policy.json at line ${expected.split("\n").length}\n`,
          '  found:    "/docs/ @someone"\n',
          "  fix: trellis gate codeowners --policy policy.json > stale\n",
        ],
      });
      writeFileSync(
        join(dir, "unowned"),
        expected.replace("/tools/** @example-owner", "/tools/**"),
      );
      expectRun({
        label: "--check rejects a protected line whose owner was removed",
        args: ["gate", "codeowners", "--policy", "policy.json", "--check", "unowned"],
        cwd: dir,
        exit: 1,
        includes: ['  expected: "/tools/** @example-owner"\n', '  found:    "/tools/**"\n'],
      });
      const policy = JSON.parse(readFileSync(join(dir, "policy.json"), "utf8"));
      const { codeOwner, agentPaths, ...withoutModel } = policy;
      writeFileSync(join(dir, "no-model.json"), JSON.stringify(withoutModel));
      expectRun({
        label: "a policy without codeOwner and agentPaths cannot be rendered",
        args: ["gate", "codeowners", "--policy", "no-model.json"],
        cwd: dir,
        exit: 1,
        includes: ["  (root): codeOwner and agentPaths are required to render CODEOWNERS\n"],
      });
      writeFileSync(join(dir, "owner-only.json"), JSON.stringify({ ...withoutModel, codeOwner }));
      expectRun({
        label: "codeOwner without agentPaths is an invalid policy",
        args: ["gate", "codeowners", "--policy", "owner-only.json"],
        cwd: dir,
        exit: 1,
        includes: ["policy invalid: owner-only.json\n", "  agentPaths: required with codeOwner\n"],
      });
      const spaced = { ...policy, agentPaths: [...agentPaths, "docs/a b.md"] };
      writeFileSync(join(dir, "space.json"), JSON.stringify(spaced));
      expectRun({
        label: "a pattern CODEOWNERS cannot express is refused with its index",
        args: ["gate", "codeowners", "--policy", "space.json"],
        cwd: dir,
        exit: 1,
        includes: [`  agentPaths.${agentPaths.length}: CODEOWNERS cannot express whitespace`],
      });
    }),
  "gate-protected-paths": () =>
    withFixtures(["protected-paths/repo"], (repo) => {
      expectRun({
        label: "protected files are listed with their first matching pattern, ignoring case",
        args: ["gate", "protected-paths", "--files-from", "lists/hits.txt"],
        cwd: repo,
        exit: 1,
        includes: [
          "protected paths touched; this change needs a human merge:\n",
          ".github/workflows/gate.yml ← .github/**\n",
          "Tools/hooks/stop.mjs ← tools/**\n",
          "a/.hidden/tsconfig.json ← **/tsconfig*.json\n",
        ],
      });
      expectRun({
        label: "no protected file: the checked files are counted, blank lines skipped",
        args: ["gate", "protected-paths", "--files-from", "lists/clean.txt"],
        cwd: repo,
        exit: 0,
        includes: ["no protected paths touched (2 files checked)\n"],
      });
      expectRun({
        label: "policy without protectedPaths is rejected with its key path",
        args: [
          "gate",
          "protected-paths",
          "--files-from",
          "lists/clean.txt",
          "--policy",
          "policies/no-protected-paths.json",
        ],
        cwd: repo,
        exit: 1,
        includes: ["policy invalid: policies/no-protected-paths.json", "\n  protectedPaths: "],
      });
      expectRun({
        label: "policy with unsupported glob syntax is rejected with the item's key path",
        args: [
          "gate",
          "protected-paths",
          "--files-from",
          "lists/clean.txt",
          "--policy",
          "policies/unsupported-glob.json",
        ],
        cwd: repo,
        exit: 1,
        includes: ["\n  protectedPaths.1: unsupported glob syntax"],
      });
      expectRun({
        label: "missing --files-from is rejected",
        args: ["gate", "protected-paths"],
        cwd: repo,
        exit: 1,
        includes: ["--files-from"],
      });
      // NUL-separated lists (`-z`) are written here: their names hold line terminators. A file
      // name never does, so the lists live in files with plain names. The clean names stay inside
      // this repo's `agentPaths`, so the Stage 0 comparison below finds them clean too.
      writeFileSync(join(repo, "lists/hits.nul"), "tools/x\r\0.github/a\nb.yml\0 README.md \0");
      writeFileSync(join(repo, "lists/clean.nul"), "README.md\0docs/ x.md \0docs/a\nb.md\0");
      expectRun({
        label: "-z: names are verbatim; one with a control character is printed JSON-quoted",
        args: ["gate", "protected-paths", "--files-from", "lists/hits.nul", "-z"],
        cwd: repo,
        exit: 1,
        includes: [
          "protected paths touched; this change needs a human merge:\n",
          '"tools/x\\r" ← tools/**\n',
          '".github/a\\nb.yml" ← .github/**\n',
        ],
      });
      expectRun({
        label: "-z: no protected file, records are counted, not lines",
        args: ["gate", "protected-paths", "--files-from", "lists/clean.nul", "-z"],
        cwd: repo,
        exit: 0,
        includes: ["no protected paths touched (3 files checked)\n"],
      });
      expectRun({
        label: "a NUL-separated list without -z is rejected, not read as one name",
        args: ["gate", "protected-paths", "--files-from", "lists/hits.nul"],
        cwd: repo,
        exit: 1,
        includes: [
          "protected-paths: the list holds a NUL byte; pass -z to read it NUL-separated\n",
        ],
      });
      expectSameAsStage0(repo, "lists/hits.txt", 1);
      expectSameAsStage0(repo, "lists/clean.txt", 0);
      expectSameAsStage0(repo, "lists/missing.txt", 1);
      expectSameAsStage0(repo, "lists/hits.nul", 1, true);
      expectSameAsStage0(repo, "lists/clean.nul", 0, true);
      expectSameAsStage0(repo, "lists/missing.txt", 1, true);
      const { lists } = JSON.parse(
        readFileSync(join(FIXTURES, "protected-paths/lists.json"), "utf8"),
      );
      lists.forEach(({ nul, list }, index) => {
        const file = `lists/shared-${index + 1}`;
        writeFileSync(join(repo, file), list);
        expectSameAsStage0(repo, file, null, nul);
      });
      cpSync(
        join(FIXTURES, "protected-paths/agent-paths-policy.json"),
        join(repo, "policies/agent-paths.json"),
      );
      writeFileSync(
        join(repo, "lists/agent-paths.txt"),
        "Packages/a.ts\npackages/core/src/a.ts\n.gitignore\npackages/cli/tsconfig.json\n",
      );
      expectRun({
        label: "agentPaths: a case variant and an unlisted root file are outside; protected wins",
        args: [
          "gate",
          "protected-paths",
          "--files-from",
          "lists/agent-paths.txt",
          "--policy",
          "policies/agent-paths.json",
        ],
        cwd: repo,
        exit: 1,
        includes: [
          "protected paths touched; this change needs a human merge:\n" +
            "Packages/a.ts ← (outside agentPaths)\n" +
            ".gitignore ← (outside agentPaths)\n" +
            "packages/cli/tsconfig.json ← **/tsconfig*.json\n",
        ],
      });
      writeFileSync(join(repo, "lists/agent-paths-clean.txt"), "packages/core/src/a.ts\n");
      expectRun({
        label: "agentPaths: a file inside the allowlist passes",
        args: [
          "gate",
          "protected-paths",
          "--files-from",
          "lists/agent-paths-clean.txt",
          "--policy",
          "policies/agent-paths.json",
        ],
        cwd: repo,
        exit: 0,
        includes: ["no protected paths touched (1 files checked)\n"],
      });
    }),
  "map-drift": () => {
    const map = ".agents/skills/verify-demo/features/greet.md";
    const covered = "src/greet/index.js";
    const uncovered = "src/other.js";
    withFixtures(
      ["feature-map/repo", "feature-map/repo", "feature-map/repo"],
      (coveredOnly, withMap, outside) => {
        for (const dir of [coveredOnly, withMap, outside]) initGitRepo(dir);
        commitChange(coveredOnly, [covered, uncovered]);
        expectRun({
          label: "covered file changed without its map drifts: map and path named",
          args: ["map", "drift", "--base", "main"],
          cwd: coveredOnly,
          exit: 1,
          includes: [`${map}: covered files changed since main`, `  ${covered}\n`, "fix: "],
        });
        commitChange(withMap, [covered, map]);
        expectRun({
          label: "covered file changed together with its map is accepted",
          args: ["map", "drift", "--base", "main"],
          cwd: withMap,
          exit: 0,
          includes: ["map drift ok: 1 map file(s), 2 changed file(s) since main"],
        });
        commitChange(outside, [uncovered]);
        expectRun({
          label: "change outside every covers is accepted",
          args: ["map", "drift", "--base", "main"],
          cwd: outside,
          exit: 0,
          includes: ["map drift ok: 1 map file(s), 1 changed file(s) since main"],
        });
      },
    );
  },
  "map-lint": () =>
    withFixtures(
      [
        "feature-map/repo",
        "feature-map/missing-section",
        "feature-map/placeholder",
        "feature-map/bad-status",
      ],
      (repo, missingSection, placeholder, badStatus) => {
        expectRun({
          label: "valid feature map of a verify skill is accepted, README.md skipped",
          args: ["map", "lint"],
          cwd: repo,
          exit: 0,
          includes: ["map lint ok: 1 file(s)"],
        });
        expectRun({
          label: "missing section is named with the file",
          args: ["map", "lint", "."],
          cwd: missingSection,
          exit: 1,
          includes: ['no-gotchas.md:21 missing section "## Gotchas"'],
        });
        expectRun({
          label: "placeholder is named with its line",
          args: ["map", "lint", "."],
          cwd: placeholder,
          exit: 1,
          includes: ['todo.md:13 placeholder "TODO"'],
        });
        expectRun({
          label: "invalid status is named by its key",
          args: ["map", "lint", "."],
          cwd: badStatus,
          exit: 1,
          includes: ["bad-status.md:5 status: "],
        });
      },
    ),
  "policy-check": () =>
    withFixtures(["policy/valid", "policy/invalid"], (valid, invalid) => {
      expectRun({
        label: "valid policy is accepted",
        args: ["policy", "check"],
        cwd: valid,
        exit: 0,
        includes: ["policy ok: .trellis/policy.json"],
      });
      expectRun({
        label: "policy without protectedPaths is rejected",
        args: ["policy", "check"],
        cwd: invalid,
        exit: 1,
        includes: ["policy invalid: .trellis/policy.json", "protectedPaths"],
      });
      const owned = JSON.parse(readFileSync(join(FIXTURES, "codeowners/policy.json"), "utf8"));
      writeFileSync(join(valid, "code-owner.json"), JSON.stringify(owned));
      expectRun({
        label: "policy with codeOwner and agentPaths is accepted",
        args: ["policy", "check", "code-owner.json"],
        cwd: valid,
        exit: 0,
        includes: ["policy ok: code-owner.json"],
      });
      delete owned.agentPaths;
      writeFileSync(join(valid, "owner-only.json"), JSON.stringify(owned));
      expectRun({
        label: "policy with codeOwner but without agentPaths is rejected",
        args: ["policy", "check", "owner-only.json"],
        cwd: valid,
        exit: 1,
        includes: ["policy invalid: owner-only.json\n", "  agentPaths: required with codeOwner\n"],
      });
    }),
  ratchet: () =>
    withFixtures(["ratchet"], (dir) => {
      const baseline = join(dir, ".trellis/baseline.json");
      const expectBaseline = (label, expected) => {
        const actual = readFileSync(baseline, "utf8");
        if (actual !== expected) {
          throw new DriveFailure(`${label}: baseline changed:\n${actual}`);
        }
        console.log(`## ${label}\nok\n`);
      };
      expectRun({
        label: "update --init writes the default baseline from the two-violation fixture",
        args: ["ratchet", "update", "--init", "--eslint-json", "two-violations.json"],
        cwd: dir,
        exit: 0,
        includes: ["wrote .trellis/baseline.json, 2 violation(s) in 2 file(s)"],
      });
      const initial = readFileSync(baseline, "utf8");
      process.stdout.write(`$ cat .trellis/baseline.json\n${initial}\n`);
      expectRun({
        label: "check accepts the counts the baseline was made from",
        args: ["ratchet", "check", "--eslint-json", "two-violations.json"],
        cwd: dir,
        exit: 0,
        includes: ["ratchet ok: 3 file(s) linted, 2 violation(s) within the baseline"],
      });
      expectRun({
        label: "check rejects a new violation and names its file, rule and counts",
        args: ["ratchet", "check", "--eslint-json", "three-violations.json"],
        cwd: dir,
        exit: 1,
        includes: [
          "src/c.ts: prefer-const 1 > 0 allowed",
          "fix: fix the new violation at its cause; the baseline only shrinks",
        ],
      });
      expectRun({
        label: "update refuses a grown count",
        args: ["ratchet", "update", "--eslint-json", "three-violations.json"],
        cwd: dir,
        exit: 1,
        includes: ["nothing written to .trellis/baseline.json"],
      });
      expectBaseline("the refused update left the baseline byte-identical", initial);
      expectRun({
        label: "check fails on a parse error (no rule id)",
        args: ["ratchet", "check", "--eslint-json", "parse-error.json"],
        cwd: dir,
        exit: 1,
        includes: ["src/c.ts:4:12 no rule id: Parsing error", "fix: a message without a rule id"],
      });
      expectRun({
        label: "update --init refuses an existing baseline",
        args: ["ratchet", "update", "--init", "--eslint-json", "one-violation.json"],
        cwd: dir,
        exit: 1,
        includes: [".trellis/baseline.json exists"],
      });
      // ESLint writes absolute paths under its working directory, symlinks resolved.
      const real = realpathSync(dir);
      const absolute = (name, outside = "") =>
        JSON.stringify(
          JSON.parse(readFileSync(join(dir, name), "utf8")).map((result) => ({
            ...result,
            filePath: join(outside || real, result.filePath),
          })),
        );
      writeFileSync(join(dir, "absolute-one.json"), absolute("one-violation.json"));
      writeFileSync(join(dir, "outside.json"), absolute("one-violation.json", "/elsewhere"));
      expectRun({
        label: "absolute paths outside the working directory are rejected",
        args: ["ratchet", "check", "--eslint-json", "outside.json"],
        cwd: dir,
        exit: 1,
        includes: ["file(s) outside the working directory", '  "/elsewhere/src/a.ts"'],
      });
      expectRun({
        label: "absolute paths under the working directory count as repo-relative ones",
        args: ["ratchet", "check", "--eslint-json", "absolute-one.json"],
        cwd: dir,
        exit: 0,
        includes: ["1 violation(s) within the baseline", "1 count(s) below it"],
      });
      expectRun({
        label: "update lowers the baseline to the fixed state",
        args: ["ratchet", "update", "--eslint-json", "absolute-one.json"],
        cwd: dir,
        exit: 0,
        includes: ["lowered: src/a.ts: no-unused-vars 1 → 0", "1 count(s) lowered"],
      });
      expectBaseline(
        "the baseline now holds only the remaining violation",
        '{\n  "schema": 1,\n  "counts": {\n    "src/b.ts": {\n      "eqeqeq": 1\n    }\n  }\n}\n',
      );
    }),
};

/**
 * Repairs a workspace link that points out of this repo once the link is removed; a plain
 * `pnpm install` trusts its install state ("Already up to date") and keeps the link.
 */
const LINK_REPAIR = "pnpm install --frozen-lockfile --config.optimistic-repeat-install=false";

/** Names of the workspace packages under `root/packages/*`, read from their `package.json`. */
function workspaceNames(root, packages) {
  const names = [];
  for (const dir of packages) {
    const manifest = join(root, "packages", dir, "package.json");
    if (!existsSync(manifest)) continue;
    try {
      const { name } = JSON.parse(readFileSync(manifest, "utf8"));
      if (typeof name === "string" && name !== "") names.push(name);
    } catch {
      // An unreadable manifest names no workspace package; pnpm install reports it.
    }
  }
  return names;
}

/**
 * Problems with the workspace links in `root`: every `packages/<dir>/node_modules/<name>` whose
 * `<name>` is a workspace package must resolve into `root`. A pnpm install in a copy whose
 * `node_modules` linked here re-points them into the copy, which is then deleted (#102). Returns
 * one message per bad link, then the repair; none when every link resolves into `root`.
 */
export function workspaceLinkProblems(root) {
  const real = realpathSync(root);
  const packages = existsSync(join(root, "packages"))
    ? readdirSync(join(root, "packages"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];
  const names = workspaceNames(root, packages);
  const bad = [];
  const problems = [];
  for (const dir of packages) {
    for (const name of names) {
      const path = `packages/${dir}/node_modules/${name}`;
      const link = join(root, path);
      let stat;
      try {
        stat = lstatSync(link);
      } catch (error) {
        // No such entry, or a file where a directory on the path was expected: no link here.
        if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
        throw error;
      }
      const shown = stat.isSymbolicLink() ? `${path} -> ${readlinkSync(link)}` : path;
      let target;
      try {
        target = realpathSync(link);
      } catch {
        problems.push(`workspace link ${shown}: its target does not exist`);
        bad.push(path);
        continue;
      }
      if (target !== real && !target.startsWith(real + sep)) {
        problems.push(`workspace link ${shown}: resolves to ${target}, outside this repo`);
        bad.push(path);
      }
    }
  }
  if (bad.length > 0)
    problems.push(`repair from the repo root: rm ${bad.join(" ")} && ${LINK_REPAIR}`);
  return problems;
}

function doctor() {
  const problems = [];
  const major = Number(process.versions.node.split(".")[0]);
  if (major < MIN_NODE_MAJOR) {
    problems.push(`Node ${process.versions.node} is too old; install Node >= ${MIN_NODE_MAJOR}`);
  }
  const linkProblems = workspaceLinkProblems(ROOT);
  problems.push(...linkProblems);
  const require = createRequire(join(ROOT, "packages/cli/package.json"));
  // A bad link also fails to resolve; `pnpm install` would not repair it, so skip that advice.
  for (const dep of linkProblems.length > 0 ? [] : ["commander", "@trellis/core"]) {
    try {
      require.resolve(dep);
    } catch {
      problems.push(`dependency "${dep}" is not installed; run \`pnpm install\``);
    }
  }
  if (problems.length === 0) {
    const { code, out } = trellis(["--version"], ROOT);
    if (code === 0) console.log(`trellis --version: ${out.trim()}`);
    else problems.push(`\`trellis --version\` exited ${code}: ${out.trim()}`);
  }
  for (const file of FIXTURE_FILES) {
    if (!existsSync(join(FIXTURES, file))) {
      problems.push(`fixture missing: fixtures/${file}; restore it from git`);
    }
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`✖ ${problem}`);
    return 1;
  }
  console.log("doctor: ready");
  return 0;
}

/** True when `pid` names a running process; EPERM means it runs under another user. */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** A temp dir is a leftover when its owner PID is gone, or it has no marker and is old. */
function isLeftover(dir, now) {
  const marker = join(dir, OWNER_MARKER);
  if (existsSync(marker)) {
    const pid = Number(readFileSync(marker, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0) return !isRunning(pid);
  }
  return now - statSync(dir).mtimeMs > UNMARKED_MAX_AGE_MS;
}

/** Removes leftover `trellis-verify-*` dirs; keeps those of running and just-started runs. */
function cleanup() {
  const now = Date.now();
  const dirs = readdirSync(tmpdir(), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(TEMP_PREFIX))
    .map((entry) => join(tmpdir(), entry.name));
  let removed = 0;
  for (const dir of dirs) {
    try {
      if (!isLeftover(dir, now)) continue;
    } catch (error) {
      if (error.code === "ENOENT") continue; // removed concurrently by its owner
      throw error;
    }
    rmSync(dir, { recursive: true, force: true });
    removed += 1;
  }
  console.log(`cleanup: removed ${removed} temp dir(s), kept ${dirs.length - removed} in use`);
  return 0;
}

function main(argv) {
  const [command] = argv;
  if (command === "doctor") return doctor();
  if (command === "cleanup") return cleanup();
  if (command === "list") {
    console.log(Object.keys(FEATURES).join("\n"));
    return 0;
  }
  const feature = command === undefined ? undefined : FEATURES[command];
  if (feature === undefined) {
    console.error(
      `usage: drive.mjs doctor|cleanup|list|<feature>; features: ${Object.keys(FEATURES).join(", ")}`,
    );
    return 1;
  }
  try {
    feature();
  } catch (error) {
    if (!(error instanceof DriveFailure)) throw error;
    console.error(`✖ ${error.message}`);
    return 1;
  }
  console.log(`drive ${command}: ok`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
