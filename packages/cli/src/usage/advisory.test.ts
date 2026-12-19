import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseUsageRecords } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { bindAdvisoryUsage } from "./index.ts";
import type { AdvisoryCall } from "./index.ts";
import { recordSessions } from "./record.ts";
import type { RecordSessionsOptions, RecordSessionsOutput } from "./record.ts";
import { claudeProjectDir } from "./sessions.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
const CLAUDE = readFileSync(join(REPO_ROOT, "fixtures/usage/claude-transcript.jsonl"), "utf8");
/** Two equal measurements under different IDs, then a call without a measurement. */
const [FIRST, TWIN, UNKNOWN] = readFileSync(
  join(REPO_ROOT, "fixtures/advisory-usage/pending.jsonl"),
  "utf8",
)
  .trimEnd()
  .split("\n")
  .map((line) => JSON.parse(line) as AdvisoryCall) as [AdvisoryCall, AdvisoryCall, AdvisoryCall];
const BRANCH = "bot/7-probe";
const LEDGER = ".aletha/evidence/7/usage.jsonl";
const LOCAL_LEDGER = ".aletha/.cache/usage/7.jsonl";
const PENDING = ".aletha/.cache/usage/pending";
/** When git creates the tests' branches unless a test says otherwise: before every fixture call. */
const CREATED = "2026-12-01T00:00:00Z";
const WINDOW = "since 2026-12-01T00:00:00.000Z";
const NOW = new Date("2026-12-06T12:00:00.000Z");
/** Shaped like a model ID, so only its place can keep it out of a usage file or a diagnostic. */
const MARKER = "PRIVATE-MARKER-1126";
const INVALID =
  "usage record: 1 pending advisory call refused: not staged as this ticket branch stages a call\n";
/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo.
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith("GIT_") && key !== "CLAUDE_CONFIG_DIR" && key !== "ALETHA_HOME",
  ),
);

const dirs: string[] = [];
/** The isolated home folder of the test. */
let home = "";
beforeEach(() => {
  home = temp("aletha-home-");
});
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** Runs git at `date`: the time of the commits and of the reflog entries it writes. */
function git(cwd: string, args: readonly string[], date = CREATED): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...ENV,
      GIT_AUTHOR_NAME: "aletha-test",
      GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: "aletha-test",
      GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
      GIT_COMMITTER_DATE: date,
    },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function setPolicy(root: string, change: Record<string, unknown>): void {
  const path = join(root, ".aletha/policy.json");
  const base = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, `${JSON.stringify({ ...base, ...change })}\n`);
}

/** A copy of `fixtures/hook/repo` (prefix `bot/`) that ignores the cache, on a new `branch`. */
function repo(policy: Record<string, unknown> = {}, branch = BRANCH): string {
  const dir = temp("aletha-usage-advisory-");
  cpSync(FIXTURE, dir, { recursive: true });
  setPolicy(dir, policy);
  writeFileSync(join(dir, ".gitignore"), ".aletha/.cache/\n");
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  git(dir, ["switch", "-q", "-c", branch]);
  return dir;
}

/** A Claude Code session that ran in `cwd`: the fixture transcript. */
function claudeSession(cwd: string): void {
  const first = { type: "user", cwd, timestamp: NOW.toISOString() };
  const dir = join(home, ".claude/projects", claudeProjectDir(cwd));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s-claude.jsonl"), `${JSON.stringify(first)}\n${CLAUDE}`);
}

/** Stages `calls` as a command run in `cwd` would: the outcome of each, `unattached` without a binding. */
function stage(cwd: string, ...calls: AdvisoryCall[]): string[] {
  const binding = bindAdvisoryUsage({ cwd, home, env: ENV });
  return calls.map((call) => binding?.stage(call) ?? "unattached");
}

function record(cwd: string, options: Partial<RecordSessionsOptions> = {}) {
  return recordSessions({ cwd, home, env: ENV, now: NOW, allowNone: true, ...options });
}

/** Expects a run that failed and says `line` on stderr. */
function expectFailed(output: RecordSessionsOutput, line: string): void {
  expect(output.exitCode).toBe(1);
  expect(output.stderr).toContain(line);
}

const read = (root: string, path = LEDGER): string => readFileSync(join(root, path), "utf8");

/** `call` as the line the usage file of `issue` holds for it. */
const charged = (call: AdvisoryCall, issue = 7) => ({ schema: 2, issue, ...call });

function callsIn(root: string, path = LEDGER, issue = 7) {
  return parseUsageRecords(read(root, path), issue).calls;
}

/** The staged files under the state root `state`, as paths below the pending folder. */
function staged(state: string): string[] {
  const dir = join(state, PENDING);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() || entry.isSymbolicLink())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

/** Where a call is staged: its file, the folder of its binding and its binding line. */
interface Slot {
  readonly file: string;
  readonly dir: string;
  readonly head: string;
}

function slot(state: string, call: AdvisoryCall): Slot {
  const path = staged(state).find((name) => basename(name) === `${call.callId}.json`);
  if (path === undefined) throw new Error(`${call.callId} is not staged`);
  const file = join(state, PENDING, path);
  return { file, dir: dirname(file), head: readFileSync(file, "utf8").split("\n")[0] ?? "" };
}

/** A staged file's text for `FIRST` with `change`, under the binding line `head`. */
function forged(head: string, change: Record<string, unknown> = {}): string {
  const fields = Object.entries(FIRST).filter(([key]) => key !== "callId");
  const call = { schema: 2, callId: FIRST.callId, issue: 7, ...Object.fromEntries(fields) };
  return `${head}\n${JSON.stringify({ ...call, ...change })}\n`;
}

describe("pending call identity", () => {
  it(
    "imports equal measurements under their IDs and an unknown call next to a session",
    SLOW,
    () => {
      const root = repo();
      claudeSession(root);
      expect(stage(root, UNKNOWN, TWIN, FIRST)).toEqual(["staged", "staged", "staged"]);
      expect(existsSync(join(root, ".aletha/evidence"))).toBe(false);

      expect(record(root)).toEqual({
        exitCode: 0,
        stdout: `usage record: 1 session ${WINDOW} read into ${LEDGER}\nusage record: 3 advisory calls imported into ${LEDGER}\n`,
        stderr: "",
      });
      const { sessions, calls } = parseUsageRecords(read(root), 7);
      expect(sessions.map(({ session }) => session)).toEqual(["s-claude"]);
      expect(calls).toEqual([charged(FIRST), charged(TWIN), charged(UNKNOWN)]);
      expect(staged(root)).toEqual([]);
    },
  );

  it(
    "a replay after an interrupted cleanup leaves the usage file's bytes as they are",
    SLOW,
    () => {
      const root = repo();
      claudeSession(root);
      stage(root, FIRST, TWIN, UNKNOWN);
      const kept = temp("aletha-kept-");
      cpSync(join(root, PENDING), kept, { recursive: true });
      record(root);
      const ledger = read(root);

      // The import ended after its append and before it removed the staged files.
      cpSync(kept, join(root, PENDING), { recursive: true });
      expect(staged(root)).toHaveLength(3);
      expect(record(root)).toEqual({
        exitCode: 0,
        stdout: `usage record: 1 session ${WINDOW} read into ${LEDGER}\n`,
        stderr: "",
      });
      expect(read(root)).toBe(ledger);
      expect(staged(root)).toEqual([]);

      // The producer hands an imported call over again.
      expect(stage(root, FIRST)).toEqual(["staged"]);
      expect(record(root).exitCode).toBe(0);
      expect(read(root)).toBe(ledger);
      expect(staged(root)).toEqual([]);
    },
  );

  it(
    "concurrent producers of distinct calls lose none, and a shared call counts once",
    SLOW,
    async () => {
      const root = repo();
      stage(root, FIRST);
      record(root);
      const ledger = read(root);
      const entry = pathToFileURL(join(import.meta.dirname, "index.ts")).href;
      const script = `
      import { bindAdvisoryUsage } from ${JSON.stringify(entry)};
      const [cwd, home, producer] = process.argv.slice(1);
      const binding = bindAdvisoryUsage({ cwd, home });
      const call = { at: "2026-12-05T11:00:00.000Z", provider: "local", measurement: "unknown" };
      const ids = ["0c000000-0000-4000-8000-000000000000"];
      for (let n = 0; n < 5; n++) ids.push(\`0b00000\${producer}-0000-4000-8000-00000000000\${n}\`);
      for (const callId of ids) {
        if (binding?.stage({ ...call, callId }) !== "staged") process.exit(1);
      }`;
      const producers = [1, 2, 3, 4].map(async (producer) => {
        const args = ["--input-type=module", "-e", script, root, home, String(producer)];
        const child = spawn(process.execPath, args, { env: ENV, stdio: "ignore" });
        const [code] = (await once(child, "exit")) as [number | null];
        return code;
      });
      expect(await Promise.all(producers)).toEqual([0, 0, 0, 0]);
      expect(staged(root)).toHaveLength(21);

      expect(record(root).stdout).toContain(
        `usage record: 21 advisory calls imported into ${LEDGER}\n`,
      );
      expect(read(root).startsWith(ledger)).toBe(true);
      const ids = callsIn(root).map(({ callId }) => callId);
      expect(new Set(ids).size).toBe(22);
      expect(read(root).trimEnd().split("\n")).toHaveLength(22);
      expect(staged(root)).toEqual([]);
    },
  );
});

describe("pending call ownership", () => {
  it("binds under another branch prefix and from a subdirectory", SLOW, () => {
    const root = repo({ branchPrefix: "wip/" }, "wip/7-probe");
    const deep = join(root, "src/deep");
    mkdirSync(deep, { recursive: true });
    expect(bindAdvisoryUsage({ cwd: deep, home, env: ENV })?.issue).toBe(7);
    expect(stage(deep, FIRST)).toEqual(["staged"]);
    expect(staged(root)).toHaveLength(1);

    expect(record(deep).stdout).toContain(
      `usage record: 1 advisory call imported into ${LEDGER}\n`,
    );
    expect(callsIn(root)).toEqual([charged(FIRST)]);
  });

  it("a detached HEAD and an ordinary branch stage nothing and import nothing", SLOW, () => {
    const root = repo();
    stage(root, FIRST);
    for (const elsewhere of [["--detach"], ["main"]]) {
      git(root, ["switch", "-q", ...elsewhere]);
      expect(stage(root, TWIN)).toEqual(["unattached"]);
      expect(record(root)).toMatchObject({ exitCode: 1, stdout: "" });
    }
    expect(existsSync(join(root, ".aletha/evidence"))).toBe(false);
    expect(staged(root)).toHaveLength(1);

    git(root, ["switch", "-q", BRANCH]);
    expect(record(root).exitCode).toBe(0);
    expect(callsIn(root)).toEqual([charged(FIRST)]);
  });

  it("another ticket's branch in the same work tree is not charged", SLOW, () => {
    const root = repo();
    stage(root, FIRST);
    git(root, ["switch", "-q", "-c", "bot/8-other"]);
    expect(record(root).stdout).toBe(
      `usage record: 0 sessions ${WINDOW} read into .aletha/evidence/8/usage.jsonl\n`,
    );
    expect(existsSync(join(root, ".aletha/evidence"))).toBe(false);

    // Ticket 7's staged file, copied among ticket 8's own.
    stage(root, TWIN);
    const theirs = slot(root, FIRST);
    cpSync(theirs.file, join(slot(root, TWIN).dir, basename(theirs.file)));
    expectFailed(record(root), INVALID);
    expect(callsIn(root, ".aletha/evidence/8/usage.jsonl", 8)).toEqual([charged(TWIN, 8)]);

    git(root, ["switch", "-q", BRANCH]);
    expect(record(root).exitCode).toBe(0);
    expect(callsIn(root)).toEqual([charged(FIRST)]);
  });

  it("another work tree of the same ticket number is not charged", SLOW, () => {
    const root = repo();
    const twin = join(temp("aletha-twin-"), "tree");
    git(root, ["worktree", "add", "-q", "-b", "bot/7-twin", twin]);
    expect(stage(twin, FIRST)).toEqual(["staged"]);
    expect(record(root).stdout).toBe(`usage record: 0 sessions ${WINDOW} read into ${LEDGER}\n`);
    expect(existsSync(join(root, ".aletha/evidence"))).toBe(false);

    stage(root, TWIN);
    const theirs = slot(twin, FIRST);
    cpSync(theirs.file, join(slot(root, TWIN).dir, basename(theirs.file)));
    expectFailed(record(root), INVALID);
    expect(callsIn(root)).toEqual([charged(TWIN)]);
    expect(record(twin).exitCode).toBe(0);
    expect(callsIn(twin)).toEqual([charged(FIRST)]);
  });

  it("a branch created again does not inherit the calls of the one it replaces", SLOW, () => {
    const root = repo();
    stage(root, FIRST);
    const old = slot(root, FIRST);
    git(root, ["switch", "-q", "main"]);
    git(root, ["branch", "-q", "-D", BRANCH]);
    git(root, ["switch", "-q", "-c", BRANCH], "2026-12-02T00:00:00Z");
    expect(record(root).stdout).toBe(
      `usage record: 0 sessions since 2026-12-02T00:00:00.000Z read into ${LEDGER}\n`,
    );
    expect(existsSync(join(root, ".aletha/evidence"))).toBe(false);

    stage(root, TWIN);
    cpSync(old.file, join(slot(root, TWIN).dir, basename(old.file)));
    expectFailed(record(root), INVALID);
    expect(callsIn(root)).toEqual([charged(TWIN)]);
  });

  it("a call from before the recording window is left staged", SLOW, () => {
    const root = repo();
    const early = { ...FIRST, at: "2026-11-30T23:59:59.000Z" };
    stage(root, early, TWIN);
    const output = record(root);
    expect(output.exitCode).toBe(0);
    expect(output.stderr).toContain(
      "usage record: 1 pending advisory call from before the recording window left staged\n",
    );
    expect(callsIn(root)).toEqual([charged(TWIN)]);
    expect(staged(root)).toHaveLength(1);

    expect(record(root, { since: new Date("2026-12-05T10:00:01Z") }).exitCode).toBe(0);
    expect(callsIn(root)).toEqual([charged(TWIN)]);
    expect(record(root, { since: new Date("2026-11-30T00:00:00Z") }).exitCode).toBe(0);
    expect(callsIn(root)).toEqual([charged(TWIN), charged(early)]);
  });

  it("local at capture stays local when the policy commits usage at the import", SLOW, () => {
    const root = repo({ usage: "local" });
    stage(root, FIRST);
    setPolicy(root, { usage: "commit" });
    expect(record(root).stdout).toBe(
      `usage record: 0 sessions ${WINDOW} read into ${LEDGER}\nusage record: 1 advisory call imported into ${LOCAL_LEDGER}\n`,
    );
    expect(callsIn(root, LOCAL_LEDGER)).toEqual([charged(FIRST)]);
    expect(record(root).exitCode).toBe(0);
    expect(existsSync(join(root, ".aletha/evidence"))).toBe(false);
  });

  it("local at import is not promoted once the policy commits usage again", SLOW, () => {
    const root = repo();
    stage(root, FIRST);
    const kept = temp("aletha-kept-");
    cpSync(join(root, PENDING), kept, { recursive: true });
    setPolicy(root, { usage: "local" });
    expect(record(root).exitCode).toBe(0);
    const local = read(root, LOCAL_LEDGER);
    expect(callsIn(root, LOCAL_LEDGER)).toEqual([charged(FIRST)]);

    // Back to committed usage, and the local import had ended before its cleanup.
    setPolicy(root, { usage: "commit" });
    cpSync(kept, join(root, PENDING), { recursive: true });
    expect(record(root)).toMatchObject({ exitCode: 0 });
    expect(staged(root)).toEqual([]);
    expect(read(root, LOCAL_LEDGER)).toBe(local);
    expect(existsSync(join(root, ".aletha/evidence"))).toBe(false);
  });

  it("a local state root keeps staged and imported calls in the local folder", SLOW, () => {
    const root = repo();
    const hash = createHash("sha256").update(join(root, ".git")).digest("hex").slice(0, 8);
    const folder = join(home, ".aletha", `${basename(root)}-${hash}`);
    mkdirSync(folder, { recursive: true });
    renameSync(join(root, ".aletha"), join(folder, ".aletha"));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "no Aletha files"]);
    const twin = join(temp("aletha-twin-"), "tree");
    git(root, ["worktree", "add", "-q", "-b", "bot/7-twin", twin]);

    expect(stage(root, FIRST)).toEqual(["staged"]);
    expect(stage(twin, TWIN)).toEqual(["staged"]);
    expect(staged(folder)).toHaveLength(2);
    expect(record(root).stdout).toContain(
      `usage record: 1 advisory call imported into ${join(folder, LEDGER)}\n`,
    );
    // The other work tree shares the folder, not the binding: its call stays staged.
    expect(callsIn(folder)).toEqual([charged(FIRST)]);
    expect(staged(folder)).toEqual([relative(join(folder, PENDING), slot(folder, TWIN).file)]);
    expect(git(root, ["status", "--porcelain"]) + git(twin, ["status", "--porcelain"])).toBe("");
  });
});

describe("pending call refusals", () => {
  /**
   * A ticket branch with a session and one valid staged call; `inject` puts the bad input next to
   * it. Whatever it is, the session and the valid call are recorded and no marker gets out.
   */
  function refused(inject: (good: Slot) => void) {
    const root = repo();
    claudeSession(root);
    stage(root, TWIN);
    inject(slot(root, TWIN));
    const output = record(root);
    expect(parseUsageRecords(read(root), 7)).toMatchObject({
      sessions: [{ session: "s-claude" }],
      calls: [charged(TWIN)],
    });
    expect(output.stdout + output.stderr + read(root)).not.toContain(MARKER);
    return { root, output };
  }

  it.each([
    ["a negative count", { input: -1, model: MARKER }],
    ["a count that is no integer", { output: 1.5, model: MARKER }],
    ["another ticket's number", { issue: 8, model: MARKER }],
    ["an extra private key", { note: MARKER }],
  ])("%s stays staged and out of the usage file", SLOW, (_name, change) => {
    const { root, output } = refused(({ dir, head }) => {
      writeFileSync(join(dir, `${FIRST.callId}.json`), forged(head, change));
    });
    expect(output).toMatchObject({ exitCode: 1, stderr: INVALID });
    expect(staged(root)).toHaveLength(1);
  });

  it("capture stores a call's metadata only, privately, under the binding's ticket", SLOW, () => {
    const root = repo();
    // What a producer hands over is not typed at run time.
    const handed = (call: object) => call as AdvisoryCall;
    const extra = handed({ ...FIRST, note: MARKER });
    const endpoint = handed({ ...TWIN, model: `https://example.invalid/${MARKER}` });
    expect(stage(root, extra, endpoint)).toEqual(["invalid", "invalid"]);
    expect(existsSync(join(root, PENDING))).toBe(false);

    // The caller names another ticket and schema: the binding's count.
    expect(stage(root, handed({ ...FIRST, issue: 8, schema: 1 }))).toEqual(["staged"]);
    const { file, dir } = slot(root, FIRST);
    expect(basename(dir)).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(file, "utf8")).toBe(
      forged(`{"binding":"${basename(dir)}","usage":"commit"}`),
    );
    expect([file, dir, dirname(dir)].map((path) => statSync(path).mode & 0o777)).toEqual([
      0o600, 0o700, 0o700,
    ]);
    expect(record(root).exitCode).toBe(0);
    expect(callsIn(root)).toEqual([charged(FIRST)]);
  });

  it("a reused call ID with other data keeps the first data", SLOW, () => {
    const root = repo();
    stage(root, FIRST, TWIN);
    record(root);
    const ledger = read(root);

    // At capture the staged call keeps its place; at import the recorded one does.
    const changed = { ...UNKNOWN, provider: "typesafe" } as const;
    expect(stage(root, UNKNOWN, changed, UNKNOWN)).toEqual(["staged", "conflict", "staged"]);
    const other = { ...FIRST, input: 7, model: MARKER } as AdvisoryCall;
    expect(stage(root, other)).toEqual(["staged"]);
    const output = record(root);
    expect(output.exitCode).toBe(1);
    expect(output.stderr).toContain(
      "usage record: 1 pending advisory call refused: the call ID is recorded with other data\n",
    );
    expect(read(root).startsWith(ledger)).toBe(true);
    expect(callsIn(root)).toEqual([charged(FIRST), charged(TWIN), charged(UNKNOWN)]);
    expect(output.stdout + output.stderr + read(root)).not.toContain(MARKER);
    expect(staged(root)).toHaveLength(1);
  });

  it("a symlink in place of a staged file is not read", SLOW, () => {
    const outside = join(temp("aletha-outside-"), "record");
    const { output } = refused(({ dir, head }) => {
      writeFileSync(outside, forged(head));
      symlinkSync(outside, join(dir, `${FIRST.callId}.json`));
    });
    expect(output).toMatchObject({ exitCode: 1, stderr: INVALID });
    expect(readFileSync(outside, "utf8")).toContain(FIRST.callId);
  });

  it("a symlink in place of the staging folder is neither read nor written through", SLOW, () => {
    const root = repo();
    claudeSession(root);
    stage(root, FIRST);
    const { dir } = slot(root, FIRST);
    const outside = join(temp("aletha-outside-"), "staged");
    renameSync(dir, outside);
    symlinkSync(outside, dir);

    const output = record(root);
    expect(output).toMatchObject({
      exitCode: 1,
      stderr:
        "usage record: pending advisory calls not imported: their folder cannot be used safely\n",
    });
    expect(parseUsageRecords(read(root), 7)).toMatchObject({
      sessions: [{ session: "s-claude" }],
      calls: [],
    });
    expect(stage(root, TWIN)).toEqual(["failed"]);
    expect(readdirSync(outside)).toEqual([`${FIRST.callId}.json`]);
  });

  it("a symlink in place of the usage file or its folder is not written through", SLOW, () => {
    const root = repo();
    stage(root, FIRST);
    const outside = temp("aletha-outside-");
    writeFileSync(join(outside, "usage.jsonl"), "");
    const bundle = join(root, ".aletha/evidence/7");
    const refusal = `usage record: 1 pending advisory call not imported: ${LEDGER} is no usage file to check them against\n`;

    mkdirSync(bundle, { recursive: true });
    symlinkSync(join(outside, "usage.jsonl"), join(root, LEDGER));
    expectFailed(record(root), refusal);
    rmSync(bundle, { recursive: true });
    symlinkSync(outside, bundle);
    expectFailed(record(root), refusal);
    expect(readdirSync(outside)).toEqual(["usage.jsonl"]);
    expect(readFileSync(join(outside, "usage.jsonl"), "utf8")).toBe("");
    expect(staged(root)).toHaveLength(1);

    rmSync(bundle);
    expect(record(root).exitCode).toBe(0);
    expect(callsIn(root)).toEqual([charged(FIRST)]);
    expect(staged(root)).toEqual([]);
  });

  it("an invalid usage file gets no call, and the call waits for a valid one", SLOW, () => {
    const root = repo();
    stage(root, FIRST);
    mkdirSync(join(root, ".aletha/evidence/7"), { recursive: true });
    writeFileSync(join(root, LEDGER), `${MARKER}\n`);
    const output = record(root);
    expect(output.exitCode).toBe(1);
    expect(output.stdout + output.stderr).not.toContain(MARKER);
    expect(read(root)).toBe(`${MARKER}\n`);
    expect(staged(root)).toHaveLength(1);

    rmSync(join(root, LEDGER));
    expect(record(root).exitCode).toBe(0);
    expect(callsIn(root)).toEqual([charged(FIRST)]);
  });

  it.skipIf(process.getuid?.() === 0)(
    "a failed append keeps the call staged for a retry that succeeds",
    SLOW,
    () => {
      const root = repo();
      stage(root, FIRST, UNKNOWN);
      const bundle = join(root, ".aletha/evidence/7");
      mkdirSync(bundle, { recursive: true });
      chmodSync(bundle, 0o555);
      const output = record(root);
      chmodSync(bundle, 0o755);
      expect(output.exitCode).toBe(1);
      expect(output.stderr).toContain(
        `usage record: 2 pending advisory calls not imported: ${LEDGER} cannot be appended to\n`,
      );
      expect(existsSync(join(root, LEDGER))).toBe(false);
      expect(staged(root)).toHaveLength(2);

      expect(record(root).exitCode).toBe(0);
      expect(callsIn(root)).toEqual([charged(FIRST), charged(UNKNOWN)]);
      expect(staged(root)).toEqual([]);
    },
  );
});
