// Driver of features/usage-record.md: `aletha usage record` importing staged advisory calls.
// Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { bindAdvisoryUsage } from "../../../../packages/cli/src/usage/index.ts";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  git,
  gitAt,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const REPO = "hook/repo";
const CALLS = "advisory-usage/pending.jsonl";

export const fixtures = [REPO, CALLS];

const BRANCH = "bot/7-probe";
/** When the ticket branch is created: before every call of the fixture, so all are in the window. */
const CREATED = "2026-12-01T00:00:00Z";
const WINDOW = "since 2026-12-01T00:00:00.000Z";
const BUNDLE = ".aletha/evidence/7/usage.jsonl";
const LOCAL = ".aletha/.cache/usage/7.jsonl";
const PENDING = ".aletha/.cache/usage/pending";

/** The fixture's calls as a producer reports them: no ticket, no schema. */
function fixtureCalls() {
  const lines = readFileSync(join(FIXTURES, CALLS), "utf8").trimEnd().split("\n");
  return lines.map((line) => JSON.parse(line));
}

/** The usage-file text ticket 7 must hold for `calls`: #1124's key order, the fixture's values. */
function ledgerOf(calls) {
  return calls
    .map(
      ({ callId, ...fields }) => `${JSON.stringify({ schema: 2, callId, issue: 7, ...fields })}\n`,
    )
    .join("");
}

/**
 * A temp copy of the hook fixture (branch prefix `bot/`) with `policy` merged into its policy,
 * committed on `main`, ignoring the cache as an Aletha repository does, then on the ticket branch
 * created at `CREATED`. No harness is installed: the home folder of the runs is empty.
 */
function ticketRepo(policy) {
  const dir = realpathSync(makeTempDir());
  cpSync(join(FIXTURES, REPO), dir, { recursive: true });
  const path = join(dir, ".aletha/policy.json");
  writeFileSync(
    path,
    `${JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...policy })}\n`,
  );
  initRepo(dir, [OWNER_MARKER, ".aletha/.cache/"]);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "base"], dir);
  gitAt(["switch", "-q", "-c", BRANCH], dir, CREATED);
  return { dir, home: realpathSync(makeTempDir()) };
}

/** The environment of a run: no harness folder of this machine, no local folder. */
function envOf(home) {
  const kept = Object.entries(ENV).filter(
    ([key]) => key !== "CLAUDE_CONFIG_DIR" && key !== "ALETHA_HOME",
  );
  return { ...Object.fromEntries(kept), HOME: home };
}

/** Stages `calls` through the usage entry, as a command that dispatched them would. */
function stage({ dir, home }, calls) {
  const binding = bindAdvisoryUsage({ cwd: dir, home, env: envOf(home) });
  const outcomes = calls.map((call) => binding?.stage(call) ?? "unattached");
  console.log(`staged ${calls.length} calls of fixtures/${CALLS}: ${outcomes.join(", ")}`);
  return outcomes;
}

/** Runs `aletha usage record --allow-none`, prints it, and asserts exit code, stdout and stderr. */
function expectRecord({ label, repo, exit, stdout, stderr }) {
  const result = spawnSync(process.execPath, [BIN, "usage", "record", "--allow-none"], {
    cwd: repo.dir,
    encoding: "utf8",
    env: envOf(repo.home),
  });
  if (result.error) throw result.error;
  console.log(`## ${label}`);
  console.log("$ aletha usage record --allow-none   (cwd: temp repo, HOME: empty temp folder)");
  process.stdout.write(result.stdout + result.stderr);
  console.log(`exit ${result.status}`);
  if (result.status !== exit || result.stdout !== stdout || result.stderr !== stderr) {
    throw new DriveFailure(
      `${label}: expected exit ${exit}, stdout ${JSON.stringify(stdout)} and stderr ${JSON.stringify(stderr)}`,
    );
  }
}

/** The files staged under the repo's pending folder, as `<binding>/<file>`. */
function stagedFiles(dir) {
  const pending = join(dir, PENDING);
  if (!existsSync(pending)) return [];
  return readdirSync(pending).flatMap((binding) =>
    readdirSync(join(pending, binding)).map((file) => `${binding}/${file}`),
  );
}

/** Asserts the exact files of the repo: git's status, each named file's text, the staged files. */
function expectFiles({ label, dir, status, files, staged }) {
  const result = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: dir,
    encoding: "utf8",
    env: ENV,
  });
  const problems = [];
  if (result.stdout !== status) problems.push(`git status is ${JSON.stringify(result.stdout)}`);
  for (const [path, text] of Object.entries(files)) {
    const found = existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null;
    if (found !== text) problems.push(`${path} is ${JSON.stringify(found)}`);
  }
  const left = stagedFiles(dir);
  if (left.length !== staged) problems.push(`${left.length} files are staged, not ${staged}`);
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log(`files: git status ${JSON.stringify(status)}; ${staged} staged`);
  console.log("ok\n");
}

function expectStaged(outcomes, expected, label) {
  if (outcomes.join() !== expected.join()) {
    throw new DriveFailure(`${label}: expected the outcomes ${expected.join(", ")}`);
  }
}

/** A ticket branch with the default policy: the calls reach the bundle's usage file once. */
function driveCommitted(calls) {
  const repo = ticketRepo({});
  const none = `usage record: no session of ${repo.dir} ${WINDOW}\n`;
  const read = `usage record: 0 sessions ${WINDOW} read into ${BUNDLE}\n`;
  expectStaged(stage(repo, calls), ["staged", "staged", "staged"], "capture on a ticket branch");
  expectFiles({
    label: "capture edits no evidence",
    dir: repo.dir,
    status: "",
    files: {},
    staged: 3,
  });

  const after = { dir: repo.dir, status: `?? ${BUNDLE}\n`, files: { [BUNDLE]: ledgerOf(calls) } };
  expectRecord({
    label: "without a harness, the staged calls are imported and no session is counted",
    repo,
    exit: 0,
    stdout: `${read}usage record: 3 advisory calls imported into ${BUNDLE}\n`,
    stderr: none,
  });
  expectFiles({ label: "the bundle's usage file holds the three calls", ...after, staged: 0 });

  // The producer hands the same calls over again: they are staged anew and must add no line.
  expectStaged(stage(repo, calls), ["staged", "staged", "staged"], "capture of imported calls");
  expectFiles({ label: "the imported calls are staged again", ...after, staged: 3 });
  expectRecord({ label: "a second run adds nothing", repo, exit: 0, stdout: read, stderr: none });
  expectFiles({ label: "the usage file is byte for byte the same", ...after, staged: 0 });
}

/** `"usage": "local"`: the calls stay in the ignored cache, the work tree clean. */
function driveLocal(calls) {
  const repo = ticketRepo({ usage: "local" });
  expectStaged(stage(repo, calls), ["staged", "staged", "staged"], "capture under a local policy");
  expectRecord({
    label: "a local policy keeps the calls in the local usage file",
    repo,
    exit: 0,
    stdout: `usage record: 0 sessions ${WINDOW} read into ${LOCAL}\nusage record: 3 advisory calls imported into ${LOCAL}\n`,
    stderr: `usage record: no session of ${repo.dir} ${WINDOW}\n`,
  });
  expectFiles({
    label: "nothing git would commit changed",
    dir: repo.dir,
    status: "",
    files: { [LOCAL]: ledgerOf(calls), [BUNDLE]: null },
    staged: 0,
  });
}

/** Off a ticket branch nothing is staged, and what the ticket branch staged is not imported. */
function driveRefused(calls) {
  const repo = ticketRepo({});
  expectStaged(stage(repo, calls.slice(0, 1)), ["staged"], "capture on the ticket branch");
  git(["switch", "-q", "main"], repo.dir);
  expectStaged(stage(repo, calls.slice(1)), ["unattached", "unattached"], "capture on main");
  expectRecord({
    label: "off a ticket branch the command refuses",
    repo,
    exit: 1,
    stdout: "",
    stderr: "usage record: main is no ticket branch (bot/<N>-…)\n",
  });
  expectFiles({
    label: "no usage file, and the ticket branch's call still staged",
    dir: repo.dir,
    status: "",
    files: { [BUNDLE]: null, [LOCAL]: null },
    staged: 1,
  });
}

export default function drive() {
  const calls = fixtureCalls();
  driveCommitted(calls);
  driveLocal(calls);
  driveRefused(calls);
}
