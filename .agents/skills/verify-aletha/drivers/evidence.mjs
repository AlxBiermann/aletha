// Driver of features/evidence.md: `aletha evidence run|check|rerun|summary|artifacts|page`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  ROOT,
  commitChange,
  expectExact,
  expectRun,
  git,
  initGitRepo,
  makeTempDir,
  node,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "evidence/repo/src/app.js",
  "evidence/repo/src/notes.txt",
  "evidence/repo/.aletha/policy.json",
  "evidence/media/demo.mjs",
];

/**
 * Reads a bundle with the Stage 0 modules; runs in a child process with `ENV`, so an inherited
 * GIT_DIR cannot point Stage 0's git calls at this repo. Prints `{ errors, runs, change }` as
 * JSON: `change` is Stage 0's change key (`changeKey`). A run's `sourceHash` is the product's
 * alone since #402: Stage 0 neither writes nor compares it, its reader checks only its format.
 */
const STAGE0_READ = `
const [bundleModule, changeModule, dir, issue] = process.argv.slice(1);
const { readBundle } = await import(bundleModule);
const { changeKey } = await import(changeModule);
const { bundle, errors } = readBundle(dir, Number(issue));
const runs = bundle === null ? null : bundle.runs.map((r) => ({ id: r.id, sourceHash: r.sourceHash, changeHash: r.changeHash, artifacts: r.artifacts }));
process.stdout.write(JSON.stringify({ errors, runs, change: changeKey(dir) }));
`;

/**
 * Throws unless every run's `changeHash` is Stage 0's change key now (with `current: false`: is
 * not, so Stage 0 judges the run stale too).
 */
function expectStage0Keys(read, { current }) {
  const relation = current ? "=" : "≠";
  const wrong = read.runs
    .filter((r) => (r.changeHash === read.change) !== current)
    .map((r) => r.id);
  if (wrong.length > 0) {
    throw new DriveFailure(
      `changeHash of ${wrong} is not ${relation} tools/lib/change-key.mjs's ${read.change}`,
    );
  }
  console.log(`tools/lib/change-key.mjs: ${read.change} ${relation} changeHash of every run`);
}

/**
 * Asserts that the Stage 0 reader (`tools/lib/evidence-bundle.mjs`) accepts the bundle the CLI
 * wrote for `issue` in `dir` and that every run's `changeHash` is Stage 0's change key
 * (`expectStage0Keys`; `current: false` expects Stage 0's change key to differ from it).
 * Returns what Stage 0 read: `{ errors, runs: [{ id, sourceHash, changeHash, artifacts }], … }`.
 */
function expectStage0Accepts(dir, issue, { current = true } = {}) {
  console.log(`## Stage 0 reads the bundle the CLI wrote`);
  const modules = ["tools/lib/evidence-bundle.mjs", "tools/lib/change-key.mjs"].map(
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
  console.log(`tools/lib/evidence-bundle.mjs: ${read.runs.length} run(s) valid`);
  expectStage0Keys(read, { current });
  console.log("ok\n");
  return read;
}

const POLICY_FILE = ".aletha/policy.json";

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

const evidenceTranscript = (id) => `→ .aletha/evidence/1/${id}.txt`;

/** The lines of the three runs `driveEvidenceCapture` records, each with `(<note>)` after it. */
const runLines = (note) =>
  [
    `✔ P1 exit 0 ${evidenceTranscript("P1")}`,
    `✔ P2 exit 1 ${evidenceTranscript("P2")}`,
    `✔ P3 exit 0, output matches /^hello$/ ${evidenceTranscript("P3")}`,
  ].map((line) => `${line} (${note})`);

const CHANGE_DIFFERS = "transcript rewritten: the branch's change differs";

const RECORD = ".aletha/evidence/1/evidence.json";

/** `evidence check` in `repo`: its exit code and the text its output must hold. */
function expectCheck(repo, label, exit, includes) {
  expectRun({ label, args: ["evidence", "check"], cwd: repo, exit, includes });
}

/** On a ticket branch of issue 1: captures runs, then checks, summarizes and reads them back. */
function driveEvidenceCapture(repo) {
  expectRun({
    label: "run records a passing run and its transcript",
    args: ["evidence", "run", "P1", "true succeeds", "--", "true"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P1 exit 0 ${evidenceTranscript("P1")}`],
  });
  if (!existsSync(join(repo, ".aletha/evidence/1/P1.txt"))) {
    throw new DriveFailure("run: transcript .aletha/evidence/1/P1.txt was not written");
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
  expectCheck(repo, "check names the record, the failed run and its capture", 1, [
    `${RECORD}: P3: output does not match /^bye$/; capture it again: aletha evidence run P3 "<claim>" -- <command>`,
  ]);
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
  expectCheck(repo, "check passes: every run passed and is current", 0, [
    "evidence ok: 3 run(s) of #1",
  ]);
  expectRun({
    label: "summary lists every run",
    args: ["evidence", "summary"],
    cwd: repo,
    exit: 0,
    includes: ["| P1 | true succeeds |", "| P2 | false fails |", "| P3 | greets |"],
  });
}

/** Exercise the on-disk contract independently of the serializer, only in the fixture copy. */
function driveMixedUsage(repo) {
  const path = ".aletha/evidence/1/usage.jsonl";
  const file = join(repo, path);
  const at = "2026-12-01T10:00:00Z";
  const session = { schema: 1, session: "s", harness: "omp", at, models: [] };
  const unknown = {
    schema: 2,
    callId: "12345678-9abc-4def-8123-456789abcdef",
    issue: 1,
    at,
    provider: "local",
    measurement: "unknown",
  };
  const measured = {
    ...unknown,
    callId: "12345678-9abc-4def-8123-456789abcdee",
    measurement: "measured",
    model: "kev-1",
    input: 6,
    output: 1,
  };
  function write(call) {
    const lines = [session, unknown, call].map((line) => JSON.stringify(line));
    writeFileSync(file, `${lines.join("\n")}\n`);
  }
  write(measured);
  expectCheck(repo, "check accepts sessions, measured calls and unknown usage", 0, [
    "evidence ok: 3 run(s) of #1",
  ]);
  for (const [label, patch, message] of [
    ["foreign ticket", { issue: 2 }, "advisory usage belongs to another ticket"],
    ["malformed count", { output: "private-marker" }, "invalid advisory usage"],
  ]) {
    write({ ...measured, ...patch });
    expectExact({
      label: `check refuses ${label} without reflecting the line`,
      args: ["evidence", "check"],
      cwd: repo,
      exit: 1,
      out:
        `evidence check: the evidence bundle is invalid:\n  ${path}: line 3: ${message}\n` +
        "fix or remove the named entries, then capture again\n",
    });
  }
  rmSync(file);
}

/** After the branch changes a file: every run is stale until `rerun` captures it again. */
function driveEvidenceStale(repo) {
  commitChange(repo, ["src/app.js"]);
  expectRun({
    label: "rerun --check after the branch changes a file reports every run as stale",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 1,
    includes: ["stale: P1", "stale: P2", "stale: P3", "3 run(s) stale"],
  });
  expectCheck(repo, "check reports every run as stale, without running a proof", 1, [
    ...["P1", "P2", "P3"].map((id) => `${RECORD}: ${id}: stale, the branch's own change differs`),
    "re-run: aletha evidence rerun",
  ]);
  expectRun({
    label: "rerun captures again on the current sources, naming the reason",
    args: ["evidence", "rerun"],
    cwd: repo,
    exit: 0,
    includes: runLines(CHANGE_DIFFERS),
  });
  expectRun({
    label: "rerun --check passes again",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 0,
  });
  expectCheck(repo, "check passes again", 0, ["evidence ok: 3 run(s) of #1"]);
  expectStage0Accepts(repo, 1);
}

/**
 * The roots no key covers hold only what their writers put there (#915): a stray file at
 * `.aletha/evidence/` and one under `.delos/receipts/` are refused by name with the command that
 * removes them; a receipt pair is accepted and leaves the record current.
 */
function driveEvidenceStrays(repo) {
  mkdirSync(join(repo, ".delos/receipts"), { recursive: true });
  for (const name of ["1.json", "1.bundle.json"]) {
    writeFileSync(join(repo, ".delos/receipts", name), "{}\n");
  }
  expectCheck(repo, "check accepts a Delos receipt pair, unkeyed", 0, [
    "evidence ok: 3 run(s) of #1",
  ]);
  writeFileSync(join(repo, ".aletha/evidence/evil.mjs"), "export default 1;\n");
  writeFileSync(join(repo, ".delos/receipts/evil.mjs"), "export default 1;\n");
  expectCheck(repo, "check refuses a stray file at either unkeyed root", 1, [
    ".aletha/evidence/evil.mjs: unexpected file; .aletha/evidence/ holds only the ticket folders <N>/, each a directory. Fix: remove it: rm .aletha/evidence/evil.mjs",
    ".delos/receipts/evil.mjs: unexpected file; .delos/receipts/ holds only the Delos receipts <N>.json and <N>.bundle.json, each a regular file. Fix: remove it: rm .delos/receipts/evil.mjs",
  ]);
  rmSync(join(repo, ".aletha/evidence/evil.mjs"));
  rmSync(join(repo, ".delos"), { recursive: true });
  expectCheck(repo, "check passes once the strays are gone", 0, ["evidence ok: 3 run(s) of #1"]);
}

const NOTES = "src/notes.txt";

/** Replaces line `at` (1-based) of `src/notes.txt` in `repo` with `row`. */
function replaceNote(repo, at, row) {
  const lines = readFileSync(join(repo, NOTES), "utf8").split("\n");
  lines[at - 1] = row;
  writeFileSync(join(repo, NOTES), lines.join("\n"));
}

/** `main` edits line `at` of `src/notes.txt`, origin/main follows, `branch` merges it (as `ship`). */
function mainEditsNote(repo, branch, at) {
  git(["switch", "-q", "main"], repo);
  replaceNote(repo, at, `main's note ${at}`);
  git(["commit", "-qam", `main edits note ${at}`], repo);
  git(["update-ref", "refs/remotes/origin/main", "main"], repo);
  git(["switch", "-q", branch], repo);
  git(["merge", "-q", "--no-edit", "refs/remotes/origin/main"], repo);
  console.log(`## main edits line ${at} of ${NOTES}; ${branch} merges origin/main\n`);
}

/**
 * The change key across merges of `main`: the branch edits line 15 of `src/notes.txt`; a merge of
 * `main` that edits line 2 (12 unchanged lines away) keeps every run current, Stage 0 computes
 * the same key and `rerun` keeps every run; one that edits line 12 (two unchanged lines between)
 * makes every run stale.
 */
function driveEvidenceMerges(repo, branch) {
  replaceNote(repo, 15, "branch's note 15");
  git(["commit", "-qam", "branch edits note 15"], repo);
  expectRun({
    label: "rerun captures the branch's edit",
    args: ["evidence", "rerun"],
    cwd: repo,
    exit: 0,
    includes: runLines(CHANGE_DIFFERS),
  });
  git(["add", "-A"], repo);
  git(["commit", "-qm", "chore(evidence): the runs, as ship commits them"], repo);
  mainEditsNote(repo, branch, 2);
  expectRun({
    label: "rerun --check stays green after a merge of main far from the branch's hunk",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 0,
    includes: ["✔ P1", "✔ P2", "✔ P3"],
  });
  expectStage0Accepts(repo, 1);
  expectRerunKeeps(repo);
  mainEditsNote(repo, branch, 12);
  expectRun({
    label: "rerun --check reports every run stale after a merge of main next to the branch's hunk",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 1,
    includes: [
      "stale: P1, the branch's own change differs from when it ran (its edit, or a merge of main inside or within 3 lines of its hunks; changeHash differs)",
      "stale: P2",
      "stale: P3",
      "3 run(s) stale",
    ],
  });
  expectStage0Accepts(repo, 1, { current: false });
}

/**
 * After a merge of `main` far from the branch's hunk: `rerun` keeps every run byte-identical, so
 * the committed evidence has nothing to commit.
 */
function expectRerunKeeps(repo) {
  expectRun({
    label: "rerun keeps every run after a merge of main far from the branch's hunk",
    args: ["evidence", "rerun"],
    cwd: repo,
    exit: 0,
    includes: runLines("transcript kept"),
  });
  const status = spawnSync("git", ["status", "--porcelain", "--", ".aletha/evidence"], {
    cwd: repo,
    encoding: "utf8",
    env: ENV,
  });
  if (status.status !== 0 || status.stdout !== "") {
    throw new DriveFailure(`rerun wrote the evidence it kept:\n${status.stdout}${status.stderr}`);
  }
  console.log("$ git status --porcelain -- .aletha/evidence\n(empty)\nok\n");
}

/**
 * After the merge of `main` next to the branch's hunk: `rerun` rewrites every run and names the
 * reason, `rerun --refresh` rewrites every run again, and `--check` with `--refresh` is refused.
 */
function driveEvidenceRewrites(repo) {
  expectRun({
    label: "rerun rewrites every run after a merge of main next to the branch's hunk",
    args: ["evidence", "rerun"],
    cwd: repo,
    exit: 0,
    includes: runLines(CHANGE_DIFFERS),
  });
  expectRun({
    label: "rerun --refresh rewrites every run, also the current ones",
    args: ["evidence", "rerun", "--refresh"],
    cwd: repo,
    exit: 0,
    includes: runLines("transcript rewritten: --refresh"),
  });
  expectRun({
    label: "rerun --check --refresh is refused",
    args: ["evidence", "rerun", "--check", "--refresh"],
    cwd: repo,
    exit: 1,
    includes: [
      "evidence rerun: --refresh rewrites transcripts and --check writes nothing; pass one",
    ],
  });
}

/**
 * Two runs that overlap (#542), by event, not by sleeping: P4's proof signals through a FIFO once
 * its run has read the bundle, then waits on a second FIFO that the script opens only after P5's
 * whole run ended, so P5 writes the bundle while P4's proof runs. `$1` is node, `$2` the CLI.
 */
const OVERLAP = `d=$(mktemp -d); mkfifo "$d/ready" "$d/go"
"$1" "$2" evidence run P4 "first of two overlapping runs" -- "echo > $d/ready; read x < $d/go" > "$d/p4.out" 2>&1 &
read x < "$d/ready"
"$1" "$2" evidence run P5 "second of two overlapping runs" -- true
echo > "$d/go"; wait $!; code=$?; cat "$d/p4.out"; rm -rf "$d"; exit $code`;

/** Both overlapping runs are kept, no lock or temp file stays, and Stage 0 accepts the bundle. */
function driveEvidenceOverlap(repo) {
  console.log("## two overlapping runs: P5 runs and writes while P4's proof runs");
  console.log("$ aletha evidence run P4 … -- <waits for P5> & aletha evidence run P5 … -- true");
  const result = spawnSync("bash", ["-c", OVERLAP, "overlap", process.execPath, BIN], {
    cwd: repo,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
  process.stdout.write(result.stdout + result.stderr);
  console.log(`exit ${result.status}`);
  const both = ["P4", "P5"].every((id) => result.stdout.includes(`✔ ${id} exit 0`));
  if (result.status !== 0 || !both)
    throw new DriveFailure("the overlapping runs did not both pass");
  const ids = JSON.parse(readFileSync(join(repo, RECORD), "utf8")).runs.map((r) => r.id);
  console.log(`${RECORD}: ${ids.join(",")}`);
  if (ids.join(",") !== "P1,P2,P3,P4,P5") throw new DriveFailure("a run of the two was lost");
  const cache = join(repo, ".aletha/.cache/evidence/1");
  const left = existsSync(cache) ? readdirSync(cache) : [];
  console.log(`.aletha/.cache/evidence/1: ${left.length === 0 ? "empty" : left.join(", ")}`);
  if (left.length > 0) throw new DriveFailure("the lock or a temp file was left behind");
  console.log("ok\n");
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
  expectCheck(dir, "check off a ticket branch passes and says why", 0, [
    `evidence ok: branch "feature" is not ${prefix}<N>-…`,
  ]);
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

const MEDIA = ".aletha/.cache/drive/demo";
/** What `fixtures/evidence/media/demo.mjs` prints, in its order: the list P1 must register. */
const MEDIA_ARTIFACTS = [
  { kind: "screenshot", path: `${MEDIA}/home.png` },
  { kind: "video", path: `${MEDIA}/walk.webm` },
  { kind: "trace", path: `${MEDIA}/flow.zip` },
];

/** Throws unless run `id` of the bundle of issue 1 in `dir` lists `expected`; `who` wrote it. */
function expectArtifacts(dir, id, expected, who) {
  const bundle = JSON.parse(readFileSync(join(dir, ".aletha/evidence/1/evidence.json"), "utf8"));
  const actual = JSON.stringify(bundle.runs.find((r) => r.id === id)?.artifacts);
  if (actual !== JSON.stringify(expected)) {
    throw new DriveFailure(`${who}: ${id} lists ${actual}, expected ${JSON.stringify(expected)}`);
  }
  console.log(`evidence.json: ${id} lists ${(expected ?? []).length} artifact(s) after ${who}`);
}

/**
 * Makes `repo` a git repo for the media proof: the fixture script at `media/demo.mjs`, an
 * unchanged copy of this repo's `tools/` (Stage 0 works on the repo it sits in) and
 * `.aletha/.cache/` both git-ignored, so the product's `sourceHash` does not see them, `origin/main`
 * at the base commit for Stage 0's `changeHash`, and branch `<prefix>1-probe` checked out.
 */
function prepareMediaRepo(repo, prefix) {
  cpSync(join(FIXTURES, "evidence/media"), join(repo, "media"), { recursive: true });
  initGitRepo(repo);
  appendFileSync(join(repo, ".git/info/exclude"), "/.aletha/.cache/\n/tools/\n");
  cpSync(join(ROOT, "tools"), join(repo, "tools"), { recursive: true });
  git(["update-ref", "refs/remotes/origin/main", "main"], repo);
  git(["switch", "-q", "-c", `${prefix}1-probe`], repo);
}

/**
 * `node tools/evidence.mjs rerun --refresh` in `repo` rewrites P1 (whose `changeHash` the product
 * wrote, so a plain `rerun` would keep it byte-identical) and keeps its list.
 */
function expectStage0RerunKeeps(repo) {
  console.log("## Stage 0's rerun --refresh rewrites P1 and keeps its artifacts");
  console.log(
    "$ node tools/evidence.mjs rerun --refresh   (cwd: temp copy, tools/ copied from this repo)",
  );
  const { code, stdout, stderr } = node(["tools/evidence.mjs", "rerun", "--refresh"], repo);
  process.stdout.write(stdout + stderr);
  console.log(`exit ${code}`);
  if (code !== 0) throw new DriveFailure(`node tools/evidence.mjs rerun --refresh: exit ${code}`);
  if (!stdout.includes("P1") || !stdout.includes("transcript rewritten: --refresh")) {
    throw new DriveFailure(
      "node tools/evidence.mjs rerun --refresh did not rewrite P1, which proves nothing",
    );
  }
  expectArtifacts(repo, "P1", MEDIA_ARTIFACTS, "node tools/evidence.mjs rerun --refresh");
  console.log("ok\n");
}

/**
 * Proof `id` (`claim`, `command`) passes, `evidence artifacts <id>` is refused with `refusal`
 * (the line after `evidence artifacts: `), and `evidence.json` stays as it was.
 */
function expectArtifactsRefused(repo, { id, claim, command, label, refusal }) {
  expectRun({
    label: `a proof ${claim}`,
    args: ["evidence", "run", id, claim, "--", command],
    cwd: repo,
    exit: 0,
  });
  const file = join(repo, ".aletha/evidence/1/evidence.json");
  const before = readFileSync(file, "utf8");
  expectRun({
    label,
    args: ["evidence", "artifacts", id],
    cwd: repo,
    exit: 1,
    includes: [`evidence artifacts: ${refusal}`],
  });
  if (readFileSync(file, "utf8") !== before) {
    throw new DriveFailure(`evidence artifacts ${id}: the refusal changed evidence.json`);
  }
  console.log("evidence.json: unchanged by the refusal\n");
}

const EVIDENCE_FOLDER_REFUSAL =
  "the evidence folder .aletha/evidence/, which holds only the record and its transcripts; let the proof write the file under .aletha/.cache/drive/ (the aletha drive web default) or another folder";

/**
 * A proof that prints `screenshot-1.png` is refused; so is one that prints a path inside the
 * evidence folder in mixed case (`./.Aletha/Evidence/1/home.png`, normalised first; refused
 * before the file is looked for, so it need not exist), and one whose path reaches the folder
 * through a symlinked directory (`media/ev` → `../.aletha/evidence/2`, another ticket's folder,
 * so the root and the bundle of issue 1 stay valid); each leaves `evidence.json` as it was.
 */
function expectArtifactRefusals(repo) {
  expectArtifactsRefused(repo, {
    id: "P2",
    claim: "prints screenshot-1.png",
    command: "node media/demo.mjs --auto-numbered",
    label: "artifacts refuses the auto-numbered name",
    refusal: `P2 prints screenshot ${MEDIA}/screenshot-1.png, an auto-numbered name`,
  });
  expectArtifactsRefused(repo, {
    id: "P4",
    claim: "prints a path in the evidence folder",
    command: "echo 'artifact: screenshot ./.Aletha/Evidence/1/home.png'",
    label: "artifacts refuses a path inside the evidence folder, in any case",
    refusal: `P4 prints ./.Aletha/Evidence/1/home.png, inside ${EVIDENCE_FOLDER_REFUSAL}`,
  });
  expectArtifactsRefused(repo, {
    id: "P5",
    claim: "prints a path that reaches the evidence folder through a symlink",
    command:
      "mkdir -p .aletha/evidence/2 && printf x > .aletha/evidence/2/home.png && ln -sfn ../.aletha/evidence/2 media/ev && echo 'artifact: screenshot media/ev/home.png'",
    label: "artifacts refuses a path that resolves into the evidence folder through a symlink",
    refusal: `P5 prints screenshot media/ev/home.png, which resolves through a symbolic link inside ${EVIDENCE_FOLDER_REFUSAL}`,
  });
}

/** The exact output of `evidence artifacts P1` for the media proof's three files. */
const MEDIA_REPORT = [
  `artifact: P1 screenshot ${MEDIA}/home.png`,
  `artifact: P1 video ${MEDIA}/walk.webm (2 chapters)`,
  `artifact: P1 trace ${MEDIA}/flow.zip`,
  "",
].join("\n");

/**
 * On the bundle Stage 0's `rerun` just wrote (P1 now has its `changeHash`): `artifacts P1`
 * registers again and keeps `changeHash`, the product's `rerun` keeps the list, and a new `run`
 * of P1 drops it.
 */
function expectProductKeepsAndRunDrops(repo) {
  expectExact({
    label: "artifacts registers again on the bundle Stage 0 wrote",
    args: ["evidence", "artifacts", "P1"],
    cwd: repo,
    exit: 0,
    out: MEDIA_REPORT,
  });
  const bundle = JSON.parse(readFileSync(join(repo, ".aletha/evidence/1/evidence.json"), "utf8"));
  if (typeof bundle.runs[0]?.changeHash !== "string") {
    throw new DriveFailure("evidence artifacts dropped the changeHash Stage 0 wrote for P1");
  }
  console.log("evidence.json: P1 keeps the changeHash Stage 0 wrote\n");
  expectRun({
    label: "the product's rerun keeps the list",
    args: ["evidence", "rerun"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P1 exit 0 ${evidenceTranscript("P1")}`],
  });
  expectArtifacts(repo, "P1", MEDIA_ARTIFACTS, "aletha evidence rerun");
  expectRun({
    label: "a new run of P1 drops the list",
    args: ["evidence", "run", "P1", "prints its media", "--", "node media/demo.mjs"],
    cwd: repo,
    exit: 0,
  });
  expectArtifacts(repo, "P1", undefined, "aletha evidence run P1");
  console.log("");
}

/**
 * The media proof's files become P1's `artifacts`, which both writers keep; numbered names and
 * paths inside the evidence folder fail.
 */
function driveEvidenceArtifacts(repo, prefix) {
  prepareMediaRepo(repo, prefix);
  expectRun({
    label: "a proof writes three media files and prints their artifact lines",
    args: ["evidence", "run", "P1", "prints its media", "--", "node media/demo.mjs"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P1 exit 0 ${evidenceTranscript("P1")}`],
  });
  expectExact({
    label: "artifacts registers the three files in transcript order",
    args: ["evidence", "artifacts", "P1"],
    cwd: repo,
    exit: 0,
    out: MEDIA_REPORT,
  });
  expectArtifacts(repo, "P1", MEDIA_ARTIFACTS, "aletha evidence artifacts P1");
  const read = expectStage0Accepts(repo, 1);
  if (JSON.stringify(read.runs[0]?.artifacts) !== JSON.stringify(MEDIA_ARTIFACTS)) {
    throw new DriveFailure("tools/lib/evidence-bundle.mjs does not read P1's artifacts as written");
  }
  console.log("tools/lib/evidence-bundle.mjs: reads P1's artifacts as written\n");
  expectStage0RerunKeeps(repo);
  expectProductKeepsAndRunDrops(repo);
  expectArtifactRefusals(repo);
}

const PAGE = ".aletha/.cache/evidence/1/evidence-1.html";
const PAGE_CSP = "default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'";

/** Throws unless the page `html` shows P3's fixture media and nothing that runs or fetches. */
function expectPageContent(html) {
  const problems = [];
  const count = (text) => html.split(text).length - 1;
  if (count("<video") !== 1) problems.push(`${count("<video")} <video, expected 1`);
  if (count("<img") !== 1) problems.push(`${count("<img")} <img, expected 1`);
  if (count("download=") !== 1) problems.push(`${count("download=")} download=, expected 1`);
  const first = html.indexOf("open the page");
  if (first === -1 || html.indexOf("submit the form") < first) {
    problems.push("the chapter titles are missing or out of order");
  }
  if (!html.includes(`<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`)) {
    problems.push("no Content-Security-Policy meta tag");
  }
  if (!html.includes("&lt;b&gt;the&lt;/b&gt;") || html.includes("<b>")) {
    problems.push("the claim's <b> is not escaped");
  }
  if (html.includes("<script")) problems.push("a <script");
  // `http-equiv` of the CSP meta tag is an attribute name, not a URL.
  if (/https?:/.test(html)) problems.push("an http: or https: URL");
  const values = [...html.matchAll(/\s(?:src|href)="([^"]*)"/g)].map((m) => m[1]);
  if (values.some((value) => !value.startsWith("data:"))) problems.push("a non-data: src or href");
  if (problems.length > 0) throw new DriveFailure(`${PAGE}: ${problems.join("; ")}`);
  console.log(
    `${PAGE}: 1 <video>, 1 <img>, 1 download link, chapters in order, CSP, claim escaped, no <script>, no http: or https:, ${values.length} src/href all data:\nok\n`,
  );
}

/** Builds the page again and compares it with `cmp` to the first build. */
function expectSameBytes(repo) {
  writeFileSync(join(repo, "first.html"), readFileSync(join(repo, PAGE)));
  expectExact({
    label: "a second build",
    args: ["evidence", "page"],
    cwd: repo,
    exit: 0,
    out: `page: ${PAGE}\n`,
  });
  const result = spawnSync("cmp", ["first.html", PAGE], { cwd: repo, encoding: "utf8" });
  console.log(`$ cmp first.html ${PAGE}\n${result.stdout}${result.stderr}exit ${result.status}`);
  if (result.status !== 0) throw new DriveFailure("the second build is not byte-identical");
  rmSync(join(repo, "first.html"));
  console.log("ok\n");
}

/**
 * On the media repo after the artifacts drive (no run lists artifacts): `page: none`; then a proof
 * P3 whose claim holds `<b>` registers the fixture media, the page shows them, a second build is
 * byte-identical, and with the PNG deleted the build is refused and the earlier page is gone.
 */
function driveEvidencePage(repo) {
  expectExact({
    label: "page without registered artifacts writes nothing",
    args: ["evidence", "page"],
    cwd: repo,
    exit: 0,
    out: "page: none (no run registered artifacts)\n",
  });
  expectRun({
    label: "a proof whose claim holds markup prints the media again",
    args: ["evidence", "run", "P3", "shows <b>the</b> media", "--", "node media/demo.mjs"],
    cwd: repo,
    exit: 0,
  });
  expectRun({
    label: "artifacts registers them for P3",
    args: ["evidence", "artifacts", "P3"],
    cwd: repo,
    exit: 0,
  });
  expectExact({
    label: "page writes the page and prints its path",
    args: ["evidence", "page"],
    cwd: repo,
    exit: 0,
    out: `page: ${PAGE}\n`,
  });
  expectPageContent(readFileSync(join(repo, PAGE), "utf8"));
  expectSameBytes(repo);
  rmSync(join(repo, MEDIA, "home.png"));
  expectRun({
    label: "with the registered PNG deleted, page is refused naming run and path",
    args: ["evidence", "page"],
    cwd: repo,
    exit: 1,
    includes: [`evidence page: P3 screenshot ${MEDIA}/home.png does not exist; re-run the proof`],
  });
  if (existsSync(join(repo, PAGE))) throw new DriveFailure(`${PAGE} was left by the refused build`);
  console.log(`${PAGE}: removed by the refused build\n`);
}

function driveCopies() {
  withFixtures(["evidence/repo", "evidence/repo", "evidence/repo"], (repo, offBranch, media) => {
    const prefix = branchPrefixOf(repo, `fixtures/evidence/repo/${POLICY_FILE}`);
    const ownPrefix = branchPrefixOf(ROOT, POLICY_FILE);
    if (prefix === ownPrefix) {
      throw new DriveFailure(
        `fixtures/evidence/repo/.aletha/policy.json: branchPrefix must differ from this repo's ` +
          `(${JSON.stringify(ownPrefix)}), or the drive cannot tell that the CLI reads it`,
      );
    }
    console.log(`## the fixture's branchPrefix is ${prefix}, this repo's ${ownPrefix}\n`);
    initGitRepo(repo);
    git(["update-ref", "refs/remotes/origin/main", "main"], repo);
    git(["switch", "-q", "-c", `${prefix}1-probe`], repo);
    expectCheck(repo, "check on a ticket branch without a record is red", 1, [
      `${RECORD} is missing; capture each proof criterion: aletha evidence run <P-id>`,
    ]);
    driveEvidenceCapture(repo);
    driveMixedUsage(repo);
    driveEvidenceStale(repo);
    driveEvidenceStrays(repo);
    driveEvidenceMerges(repo, `${prefix}1-probe`);
    driveEvidenceRewrites(repo);
    driveEvidenceOverlap(repo);
    initGitRepo(offBranch);
    driveEvidenceRefusals(offBranch, prefix, ownPrefix);
    driveEvidenceArtifacts(media, prefix);
    driveEvidencePage(media);
    driveLocalFolder(prefix);
  });
}

/**
 * Runs `aletha <args>` in the work tree `cwd` with `ALETHA_HOME=home` and prints it, the temp home
 * shown as `<home>`; fails unless it exits `exit` and its output is `out` (a string) or matches
 * it (a RegExp).
 */
function expectLocal({ label, args, cwd, home, exit, out: expected }) {
  const env = { ...ENV, ALETHA_HOME: home };
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env });
  if (result.error) throw result.error;
  const code = result.status ?? 1;
  const out = result.stdout + result.stderr;
  const masked = (text) => text.replaceAll(home, "<home>").replaceAll(ROOT, "<repo>");
  console.log(`## ${label}`);
  console.log(`$ ALETHA_HOME=<home> aletha ${masked(args.join(" "))}   (cwd: temp work tree)`);
  process.stdout.write(masked(out));
  console.log(`exit ${code}`);
  const matches = expected instanceof RegExp ? expected.test(out) : out === expected;
  if (code !== exit || !matches) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and output ${expected instanceof RegExp ? String(expected) : JSON.stringify(expected)}, got exit ${code} and ${JSON.stringify(out)}`,
    );
  }
  console.log("ok\n");
}

/** Fails the drive unless the work tree's `git status --porcelain` is empty and it has no `.aletha/`. */
function expectCleanTree(tree) {
  const result = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0 || result.stdout !== "" || existsSync(join(tree, ".aletha"))) {
    throw new DriveFailure(`the work tree is not clean: ${result.stdout}${result.stderr}`);
  }
  console.log("work tree: git status --porcelain empty, no .aletha/\nok\n");
}

/**
 * Local mode (#925): a copy of `fixtures/evidence/repo` without its `.aletha/`, a git repository
 * on `trunk` without a remote, and its local folder under a temp `ALETHA_HOME`, made by hand:
 * the fixture's policy with `base: refs/heads/trunk`. On `<prefix>1-probe`, `run`, `check`,
 * `rerun --check`, `summary`, `artifacts` and `page` keep bundle, transcripts and page in the
 * local folder, each named by its absolute path, and the work tree stays clean. The media proof
 * writes into the local folder (`aletha local path`), as `aletha drive web` does there.
 */
function driveLocalFolder(prefix) {
  const tree = join(makeTempDir(), "app");
  cpSync(join(FIXTURES, "evidence/repo"), tree, { recursive: true });
  const policy = JSON.parse(readFileSync(join(tree, POLICY_FILE), "utf8"));
  rmSync(join(tree, ".aletha"), { recursive: true });
  git(["init", "-q", "-b", "trunk"], tree);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  git(["switch", "-q", "-c", `${prefix}1-probe`], tree);
  const home = join(makeTempDir(), "home");
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${key.slice(0, 8)}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  writeFileSync(
    join(folder, POLICY_FILE),
    `${JSON.stringify({ ...policy, base: "refs/heads/trunk" }, null, 2)}\n`,
  );
  const record = join(folder, RECORD);
  const at = (path) => join(folder, path);
  const local = (label, args, exit, out) =>
    expectLocal({ label, args, cwd: tree, home, exit, out });
  local(
    "local mode: check names the missing record in the local folder",
    ["evidence", "check"],
    1,
    `${record} is missing; capture each proof criterion: aletha evidence run <P-id> "<claim>" -- <command>\n`,
  );
  local(
    "local mode: run records a proof run in the work tree, its transcript in the local folder",
    [
      "evidence",
      "run",
      "P1",
      "the app greets",
      "--expect-output",
      "^1$",
      "--",
      "grep -c hello src/app.js",
    ],
    0,
    `✔ P1 exit 0, output matches /^1$/ → ${at(".aletha/evidence/1/P1.txt")}\n`,
  );
  const demo = `cd "$(node ${BIN} local path)" && node ${join(FIXTURES, "evidence/media/demo.mjs")}`;
  local(
    "local mode: a proof writes media into the local folder, as drive web does",
    ["evidence", "run", "P2", "shows <b>the</b> media", "--", demo],
    0,
    `✔ P2 exit 0 → ${at(".aletha/evidence/1/P2.txt")}\n`,
  );
  expectCleanTree(tree);
  local(
    "local mode: check judges the record in the local folder",
    ["evidence", "check"],
    0,
    "evidence ok: 2 run(s) of #1\n",
  );
  local(
    "local mode: rerun --check runs both proofs again",
    ["evidence", "rerun", "--check"],
    0,
    /evidence: 2 proofs pass, 0 fail\n$/,
  );
  local(
    "local mode: summary reads the transcripts in the local folder",
    ["evidence", "summary"],
    0,
    /\| P1 \| the app greets \|[\s\S]*\| P2 \| shows <b>the<\/b> media \|/,
  );
  local(
    "local mode: artifacts looks the .aletha/ paths up in the local folder",
    ["evidence", "artifacts", "P2"],
    0,
    MEDIA_REPORT.replaceAll("P1", "P2"),
  );
  const page = at(PAGE);
  local(
    "local mode: page writes the page into the local folder and names it",
    ["evidence", "page"],
    0,
    `page: ${page}\n`,
  );
  expectPageContent(readFileSync(page, "utf8"));
  expectCleanTree(tree);
}

/**
 * What `evidence check` reads from its environment: the marker of a proof run (it passes unread)
 * and the gate's judge (its policy names the ticket branch).
 */
const CHECK_VARS = ["ALETHA_EVIDENCE_RUN", "ALETHA_GATE_JUDGE"];

/**
 * Drives the copies with `CHECK_VARS` out of the CLI's environment and puts them back: the proof
 * that drives this feature is itself a proof run, and the CLI under test must not take the temp
 * copy for one.
 */
export default function drive() {
  const inherited = CHECK_VARS.map((name) => [name, ENV[name]]);
  for (const name of CHECK_VARS) delete ENV[name];
  try {
    driveCopies();
  } finally {
    for (const [name, value] of inherited) if (value !== undefined) ENV[name] = value;
  }
}
