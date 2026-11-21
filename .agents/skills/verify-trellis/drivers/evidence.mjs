// Driver of features/evidence.md: `trellis evidence run|rerun|summary`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DriveFailure,
  ENV,
  ROOT,
  commitChange,
  expectRun,
  git,
  initGitRepo,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = ["evidence/repo/src/app.js", "evidence/repo/.trellis/policy.json"];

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

export default function drive() {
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
  });
}
