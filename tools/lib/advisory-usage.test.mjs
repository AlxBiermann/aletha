// The rollout of #1124 and #1126 to the readers that judge this repository (#1128): Stage 0's
// `readBundle` and the promoted CLI read a usage file that mixes harness sessions and advisory
// calls, and the promoted `usage record --allow-none` that `ship` runs imports a staged call once.
// Everything runs in scratch repos with synthetic data and an environment of its own: no harness,
// provider or secret of this machine, and nothing written to this checkout.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { bundleDir, readBundle, usagePath } from "./evidence-bundle.mjs";
import { POLICY_FILE, loadPolicy } from "./policy.mjs";

const REPO = join(import.meta.dirname, "../..");
/** The promoted CLI: the bundle `ship`, the gate and the evidence hand-over run. */
const CLI = join(REPO, "tools/vendor/aletha.mjs");
const ISSUE = 7;
const BRANCH = `${loadPolicy(REPO).branchPrefix}${String(ISSUE)}-probe`;
const USAGE = usagePath(ISSUE);
const LOCAL_USAGE = `.aletha/.cache/usage/${String(ISSUE)}.jsonl`;
const PENDING = ".aletha/.cache/usage/pending";
/** When the ticket branch is created; every staged call is later, so in the recording window. */
const CREATED = "2026-12-01T00:00:00Z";
const SINCE = "since 2026-12-01T00:00:00.000Z";
const MERGED = "2026-12-06T09:00:00Z";
/** A value no diagnostic may repeat: every refused line carries it. */
const MARKER = "private-marker";

/** Harness sessions as the stop hook writes them: s1 twice (its last line counts), then s2. */
const SESSIONS = readFileSync(join(REPO, "fixtures/metrics/usage/usage.jsonl"), "utf8");
const SESSION_TOKENS = 9565;
const SESSION_MODELS = "opus=9400;haiku=15;sonnet=150";

/** A measured and an unknown advisory call of #1124, in the key order of the usage-file line. */
const MEASURED = {
  schema: 2,
  callId: "0a000001-0000-4000-8000-000000000001",
  issue: ISSUE,
  at: "2026-12-05T10:00:00Z",
  provider: "local",
  measurement: "measured",
  model: "kev-1",
  input: 6,
  output: 1,
};
const UNKNOWN = {
  schema: 2,
  callId: "0a000002-0000-4000-8000-000000000002",
  issue: ISSUE,
  at: "2026-12-05T10:05:00Z",
  provider: "local",
  measurement: "unknown",
};
const lineOf = (record) => `${JSON.stringify(record)}\n`;

let dirs = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

/**
 * A scratch repository whose `main` holds this repository's policy (merged with `policy`) and
 * ignores the usage cache, and its linked work tree on the ticket branch, created at `CREATED`,
 * with a passing evidence bundle captured by the promoted CLI and `SESSIONS` as its usage file,
 * committed. HOME is an empty folder: no harness is installed.
 */
function ticketTree(policy = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-advisory-usage-")));
  dirs.push(dir);
  const main = join(dir, "main");
  const tree = join(dir, "tree");
  const home = join(dir, "home");
  mkdirSync(main);
  mkdirSync(home);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TZ: "UTC",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
  };
  const git = (args, cwd = tree, date = CREATED) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    }).trim();
  const cli = (args, cwd = tree) => {
    const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env });
    if (result.error) throw result.error;
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  initScratchGit({ cwd: main, env, quiet: true, branch: "main" });
  const base = JSON.parse(readFileSync(join(REPO, POLICY_FILE), "utf8"));
  mkdirSync(join(main, ".aletha"));
  writeFileSync(join(main, POLICY_FILE), `${JSON.stringify({ ...base, ...policy }, null, 2)}\n`);
  writeFileSync(join(main, ".gitignore"), ".aletha/.cache/\n");
  writeFileSync(join(main, "app.txt"), "app\n");
  git(["add", "-A"], main);
  git(["commit", "-q", "-m", "chore: base"], main);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], main);
  git(["worktree", "add", "-q", "-b", BRANCH, tree], main);
  const run = cli(["evidence", "run", "P1", "the probe passes", "--", "true"]);
  if (run.status !== 0) throw new Error(`evidence run: ${run.stdout}${run.stderr}`);
  writeFileSync(join(tree, USAGE), SESSIONS);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "chore: evidence"]);
  const read = (path) =>
    existsSync(join(tree, path)) ? readFileSync(join(tree, path), "utf8") : null;
  return { main, tree, git, cli, read, root: git(["rev-parse", "--show-toplevel"]) };
}

/**
 * The binding folder of `usage record` for `issue` (docs/architecture/usage.md, #1126): the
 * sha256 of the work tree, the branch, its oldest reflog entry and the ticket.
 */
function bindingOf(t, issue) {
  const reflog = ["reflog", "show", "--date=unix", "--format=%gd %H", `refs/heads/${BRANCH}`];
  const oldest = t.git(reflog).split("\n").at(-1);
  const [, seconds, commit] = /@\{([0-9]+)\} ([0-9a-f]+)$/.exec(oldest);
  const bound = JSON.stringify([t.root, BRANCH, `${seconds} ${commit}`, issue]);
  return createHash("sha256").update(bound).digest("hex");
}

/**
 * Stages `record` as a dispatching command does: one private file named after its call ID in the
 * folder of the binding of `issue`, first the binding line with the policy's `usage` at capture.
 */
function stage(t, record, { issue = ISSUE, usage = "commit" } = {}) {
  const binding = bindingOf(t, issue);
  const dir = join(t.tree, PENDING, binding);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const text = `${JSON.stringify({ binding, usage })}\n${lineOf(record)}`;
  writeFileSync(join(dir, `${record.callId}.json`), text, { mode: 0o600 });
}

/** The files staged under the pending folder, as `<binding>/<file>`. */
function staged(t) {
  const pending = join(t.tree, PENDING);
  if (!existsSync(pending)) return [];
  return readdirSync(pending).flatMap((binding) =>
    readdirSync(join(pending, binding)).map((file) => `${binding.slice(0, 8)}/${file}`),
  );
}

const record = (t) => t.cli(["usage", "record", "--allow-none"]);
const sessionsRead = (path) => `usage record: 0 sessions ${SINCE} read into ${path}\n`;
const noSession = (t) => `usage record: no session of ${t.root} ${SINCE}\n`;

describe("promoted usage readers", () => {
  /** Writes the usage file of the bundle: the sessions, then `calls`. */
  const writeUsage = (t, calls) =>
    writeFileSync(join(t.tree, USAGE), SESSIONS + calls.map(lineOf).join(""));

  it("Stage 0 admits the regular mixed file but no directory, link or sidecar in its place", () => {
    const t = ticketTree();
    const { bundle } = readBundle(t.tree, ISSUE);
    expect(bundle.runs.map((run) => run.id)).toEqual(["P1"]);
    writeUsage(t, [MEASURED, UNKNOWN]);
    expect(readBundle(t.tree, ISSUE)).toEqual({ bundle, errors: [] });
    // Stage 0 checks the folder, not the lines: the product validates every line (#637).
    writeUsage(t, [{ ...MEASURED, input: -6, model: MARKER }]);
    expect(readBundle(t.tree, ISSUE)).toEqual({ bundle, errors: [] });

    const path = join(t.tree, USAGE);
    const entry = {
      bundle: null,
      errors: [expect.stringContaining(`${USAGE}: unexpected entry;`)],
    };
    rmSync(path);
    mkdirSync(path);
    expect(readBundle(t.tree, ISSUE)).toEqual(entry);
    rmSync(path, { recursive: true });
    symlinkSync("P1.txt", path);
    expect(readBundle(t.tree, ISSUE)).toEqual(entry);
    rmSync(path);

    writeUsage(t, [MEASURED]);
    const sidecar = `${bundleDir(ISSUE)}usage.pending.jsonl`;
    writeFileSync(join(t.tree, sidecar), lineOf(UNKNOWN));
    expect(readBundle(t.tree, ISSUE)).toEqual({
      bundle: null,
      errors: [expect.stringContaining(`${sidecar}: unexpected file;`)],
    });
  });

  it("evidence summary accepts the legacy and the mixed usage file, unknown usage included", () => {
    const t = ticketTree();
    for (const calls of [[], [MEASURED, UNKNOWN], [UNKNOWN]]) {
      writeUsage(t, calls);
      const summary = t.cli(["evidence", "summary"]);
      expect(summary).toMatchObject({ status: 0, stderr: "" });
      expect(summary.stdout).toContain("| P1 | the probe passes | `true` | ✔ exit 0 |");
    }
  });

  it.each([
    ["a bad count", { input: -6 }, "invalid advisory usage"],
    ["a fractional count", { output: 1.5 }, "invalid advisory usage"],
    ["the wrong ticket", { issue: ISSUE + 1 }, "advisory usage belongs to another ticket"],
    ["a private extra field", { prompt: MARKER }, "invalid advisory usage"],
  ])("evidence summary refuses %s by file and line, echoing nothing of it", (_, patch, message) => {
    const t = ticketTree();
    writeUsage(t, [UNKNOWN, { ...MEASURED, model: MARKER, ...patch }]);
    const summary = t.cli(["evidence", "summary"]);
    expect(summary).toEqual({
      status: 1,
      stdout: "",
      stderr:
        `evidence summary: the evidence bundle is invalid:\n  ${USAGE}: line 5: ${message}\n` +
        "fix or remove the named entries, then capture again\n",
    });
  });
});

describe("promoted usage recording", () => {
  it("imports a staged call once beside the harness totals, and metrics changes reads it merged", () => {
    const t = ticketTree();
    stage(t, MEASURED);
    stage(t, UNKNOWN);
    expect(t.git(["status", "--porcelain", "--untracked-files=all"])).toBe("");
    const imported = `usage record: 2 advisory calls imported into ${USAGE}\n`;
    expect(record(t)).toEqual({
      status: 0,
      stdout: sessionsRead(USAGE) + imported,
      stderr: noSession(t),
    });
    const ledger = SESSIONS + lineOf(MEASURED) + lineOf(UNKNOWN);
    expect(t.read(USAGE)).toBe(ledger);
    expect(staged(t)).toEqual([]);

    // The producer hands the same calls over again: the replay adds no line and is retired.
    stage(t, MEASURED);
    stage(t, UNKNOWN);
    expect(record(t)).toEqual({ status: 0, stdout: sessionsRead(USAGE), stderr: noSession(t) });
    expect(t.read(USAGE)).toBe(ledger);
    expect(staged(t)).toEqual([]);
    expect(t.cli(["evidence", "check"])).toMatchObject({ status: 0 });

    t.git(["add", "-A"]);
    t.git(["commit", "-q", "-m", `chore(evidence): #${String(ISSUE)}`]);
    // A squash merge, as the PR's merge on GitHub: one commit carries the whole bundle.
    t.git(["merge", "-q", "--squash", BRANCH], t.main, MERGED);
    t.git(["commit", "-q", "-m", `feat: probe (#${String(ISSUE)})`], t.main, MERGED);
    expect(t.git(["show", `HEAD:${USAGE}`], t.main)).toBe(ledger.trimEnd());
    const sha = t.git(["rev-parse", "HEAD"], t.main);
    const metrics = t.cli(["metrics", "changes", "--format", "csv"], t.main);
    const tokens = `${String(SESSION_TOKENS + 7)},${SESSION_MODELS};kev-1=7`;
    expect(metrics).toMatchObject({ status: 0, stderr: "" });
    expect(metrics.stdout.split("\n").slice(1)).toEqual([
      `${MERGED},${sha},${String(ISSUE)},change,yes,${String(ISSUE)},no,,,,,,,,${tokens},,,,`,
      "",
    ]);
  });

  it.each([
    ["a local policy", { usage: "local" }, "local", LOCAL_USAGE],
    ["a local policy at capture and commit at import", {}, "local", USAGE],
  ])("under %s, keeps the call out of the committed bundle", (_, policy, usage, sessionFile) => {
    const t = ticketTree(policy);
    stage(t, MEASURED, { usage });
    expect(record(t)).toEqual({
      status: 0,
      stdout:
        sessionsRead(sessionFile) + `usage record: 1 advisory call imported into ${LOCAL_USAGE}\n`,
      stderr: noSession(t),
    });
    expect(t.read(LOCAL_USAGE)).toBe(lineOf(MEASURED));
    expect(t.read(USAGE)).toBe(SESSIONS);
    expect(t.git(["status", "--porcelain", "--untracked-files=all"])).toBe("");
    expect(staged(t)).toEqual([]);
  });

  it("never imports a call of another ticket, staged in this binding or in its own", () => {
    const t = ticketTree();
    const foreign = { ...MEASURED, issue: ISSUE + 1, model: MARKER };
    stage(t, foreign);
    const refused = record(t);
    expect(refused).toEqual({
      status: 1,
      stdout: sessionsRead(USAGE),
      stderr: `${noSession(t)}usage record: 1 pending advisory call refused: not staged as this ticket branch stages a call\n`,
    });
    expect(JSON.stringify(refused)).not.toContain(MARKER);
    expect(t.read(USAGE)).toBe(SESSIONS);
    expect(staged(t)).toHaveLength(1);

    rmSync(join(t.tree, PENDING), { recursive: true });
    stage(t, foreign, { issue: ISSUE + 1 });
    expect(record(t)).toEqual({ status: 0, stdout: sessionsRead(USAGE), stderr: noSession(t) });
    expect(t.read(USAGE)).toBe(SESSIONS);
    expect(t.read(LOCAL_USAGE)).toBeNull();
    expect(staged(t)).toHaveLength(1);
    expect(t.git(["status", "--porcelain", "--untracked-files=all"])).toBe("");
  });
});
