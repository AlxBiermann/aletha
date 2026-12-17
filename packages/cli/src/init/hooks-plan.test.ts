import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  STOP_HOOK_HARNESSES,
  parseSessionStart,
  planEditHook,
  planStopHook,
  sessionStartPath,
} from "@aletha/core";
import type { StopHookHarness } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
/** The CLI of this checkout as the planned files call it; quoted, so a path with spaces works. */
const CLI = `node ${JSON.stringify(join(REPO_ROOT, "packages/cli/src/bin.ts"))}`;
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
/** A gate whose `no-todo` row has an edit command that reports each edited file with a TODO. */
const EDIT_FIXTURE = join(REPO_ROOT, "fixtures/hook/edit");

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo, and inherited
// ALETHA_* variables would change what the hook does.
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && !key.startsWith("ALETHA_"),
    ),
  ),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * A copy of `fixtures/hook/repo` (policy prefix `bot/`) whose gate (`.aletha/gate.json`) is the
 * fixture's `red.json`, with the stop-hook file planned for `harness`, committed on `main`.
 * Returns the directory and the planned file's absolute path.
 */
function repo(harness: StopHookHarness): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "aletha-init-hooks-"));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  cpSync(join(FIXTURE, "red.json"), join(dir, ".aletha/gate.json"));
  const plan = planStopHook({ harness, cli: CLI, existing: null });
  const file = join(dir, plan.path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, plan.content);
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return { dir, file };
}

interface StopGroup {
  readonly hooks: readonly { readonly command: string }[];
}

/** The command line the harness would run, read back out of the written file. */
function wiredCommand(harness: StopHookHarness, file: string): string {
  const text = readFileSync(file, "utf8");
  if (harness === "omp") {
    const literal = /^const STOP_COMMAND = (.+);$/m.exec(text)?.[1];
    if (literal === undefined) throw new Error(`${file}: no STOP_COMMAND`);
    return JSON.parse(literal) as string;
  }
  if (harness === "cursor") {
    const { hooks } = JSON.parse(text) as { hooks: { stop: readonly { command: string }[] } };
    return hooks.stop.at(-1)?.command ?? "";
  }
  const { hooks } = JSON.parse(text) as { hooks: { Stop: readonly StopGroup[] } };
  return hooks.Stop.at(-1)?.hooks[0]?.command ?? "";
}

function documented(name: string): string {
  return readFileSync(join(REPO_ROOT, "fixtures/hook/input", name), "utf8");
}

/** Per harness: a fresh stop's stdin, the allow verdict's stdout, the key of a block's reason. */
const HARNESS_IO: Readonly<
  Record<StopHookHarness, { stdin: () => string; allow: string; reason: string }>
> = {
  claude: { stdin: () => '{"stop_hook_active":false}', allow: "", reason: "reason" },
  omp: {
    stdin: () => '{"stop_hook_active":false,"session_id":"s1"}',
    allow: '{"block":false}\n',
    reason: "reason",
  },
  cursor: {
    stdin: () => documented("cursor-stop.json"),
    allow: "{}\n",
    reason: "followup_message",
  },
  codex: { stdin: () => documented("codex-stop.json"), allow: "{}\n", reason: "reason" },
};

/** Runs `command` through the shell in `dir`, as a harness runs a hook's command line. */
function runHook(command: string, dir: string, stdin: string) {
  return spawnSync(command, { shell: true, cwd: dir, input: stdin, encoding: "utf8", env: ENV });
}

describe("planStopHook: the planned file calls the real stop hook", () => {
  it.each(STOP_HOOK_HARNESSES)(
    "%s: the wired command line allows a stop on main and blocks one on a ticket branch",
    (harness) => {
      const { dir, file } = repo(harness);
      const io = HARNESS_IO[harness];
      const command = wiredCommand(harness, file);
      expect(command).toBe(`${CLI} hook stop --harness ${harness}`);

      const onMain = runHook(command, dir, io.stdin());
      expect([onMain.status, onMain.stdout]).toEqual([0, io.allow]);

      git(dir, "switch", "-q", "-c", "bot/7-probe");
      const onTicket = runHook(command, dir, io.stdin());
      expect(onTicket.status).toBe(0);
      const verdict = JSON.parse(onTicket.stdout) as Record<string, unknown>;
      expect(String(verdict[io.reason])).toMatch(/^✔ always-green\n✖ always-red\n/);
      expect(String(verdict[io.reason])).toContain("gate: RED (always-red)");
    },
  );
});

/** What the planned omp module returns from its `session_stop` handler. */
type OmpResult = { continue: true; additionalContext: string } | undefined;
type OmpHandler = (
  event: { stop_hook_active: boolean },
  ctx: {
    cwd: string;
    sessionManager: { getSessionId: () => string; getSessionFile: () => string | undefined };
  },
) => OmpResult;
type OmpExtension = (pi: { on: (event: string, handler: OmpHandler) => void }) => void;

/** What the planned omp module's `tool_result` handler takes and returns. */
type OmpEditHandler = (
  event: { toolName: string; input: unknown; isError: boolean },
  ctx: { cwd: string },
) => { additionalContext: string } | undefined;

interface OmpStartContext {
  cwd: string;
  agent: { kind: "main" | "sub" };
  sessionManager: { getSessionId: () => string };
}

function startContext(cwd: string, id: string, kind: "main" | "sub" = "main"): OmpStartContext {
  return { cwd, agent: { kind }, sessionManager: { getSessionId: () => id } };
}

/** What the planned omp module's `session_start` and `session_switch` handlers take and return. */
type OmpStartHandler = (event: object, ctx: OmpStartContext) => unknown;

/** Loads the module at `file` as omp does and returns the handlers it registers, by event. */
async function ompHandlers(file: string): Promise<Map<string, OmpHandler>> {
  // Dynamic on purpose: the module is the file this test wrote, loaded the way omp loads it.
  const module = (await import(pathToFileURL(file).href)) as { default: OmpExtension };
  const registered = new Map<string, OmpHandler>();
  module.default({ on: (event, handler) => registered.set(event, handler) });
  expect([...registered.keys()]).toEqual([
    "session_stop",
    "tool_result",
    "session_start",
    "session_switch",
  ]);
  return registered;
}

/** Loads the module at `file` as omp does and returns the handler it registers for `session_stop`. */
async function ompStopHandler(file: string): Promise<OmpHandler> {
  const handler = (await ompHandlers(file)).get("session_stop");
  if (handler === undefined) throw new Error(`${file}: no session_stop handler`);
  return handler;
}

describe("planStopHook: the planned omp module", () => {
  // The module starts its command with this process's environment, as it does inside omp: the
  // variables `ENV` leaves out must not reach the hook here either.
  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("GIT_") || key.startsWith("ALETHA_")) vi.stubEnv(key, undefined);
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("registers the session_stop and tool_result handlers; stop lets main go and holds a ticket branch", async () => {
    const { dir, file } = repo("omp");
    const handler = await ompStopHandler(file);
    const session = join(REPO_ROOT, "fixtures/usage/omp-session.jsonl");
    const manager = { getSessionId: () => "s1", getSessionFile: () => session };
    const ctx = { cwd: dir, sessionManager: manager };

    expect(handler({ stop_hook_active: false }, ctx)).toBeUndefined();

    git(dir, "switch", "-q", "-c", "bot/7-probe");
    const held = handler({ stop_hook_active: false }, ctx);
    expect(held?.continue).toBe(true);
    expect(held?.additionalContext).toMatch(/^✔ always-green\n✖ always-red\n/);
    // The module sends the session's file: the hook recorded its usage in the ticket's bundle.
    const usage = readFileSync(join(dir, ".aletha/evidence/7/usage.jsonl"), "utf8");
    expect(JSON.parse(usage)).toMatchObject({ session: "s1", harness: "omp" });
  });
});

/** More than a pipe holds: a command that never reads its stdin leaves the write to fail (EPIPE). */
const LARGE = "x".repeat(1 << 20);

/**
 * The omp module planned for `cli`, written to a fresh directory; `limit` cuts the named timeout
 * to a few milliseconds so a run that outlasts it ends without a status. Returns its handlers.
 */
async function plannedHandlers(
  cli: string,
  limit?: "TIMEOUT_MS" | "EDIT_TIMEOUT_MS" | "START_TIMEOUT_MS",
): Promise<{ dir: string; stop: OmpHandler; edit: OmpEditHandler; start: OmpStartHandler }> {
  const dir = mkdtempSync(join(tmpdir(), "aletha-init-hooks-"));
  dirs.push(dir);
  let content = planStopHook({ harness: "omp", cli, existing: null }).content;
  if (limit !== undefined) {
    const line = new RegExp(`^const ${limit} = \\d+;$`, "m");
    expect(content).toMatch(line);
    content = content.replace(line, `const ${limit} = 200;`);
  }
  const file = join(dir, "aletha.ts");
  writeFileSync(file, content);
  const handlers = await ompHandlers(file);
  const stop = handlers.get("session_stop");
  const edit = handlers.get("tool_result");
  const start = handlers.get("session_start");
  if (stop === undefined || edit === undefined || start === undefined) {
    throw new Error(`${file}: a handler is missing`);
  }
  return {
    dir,
    stop,
    edit: edit as unknown as OmpEditHandler,
    start: start as unknown as OmpStartHandler,
  };
}

describe("the planned omp module: a run that gives no verdict", () => {
  const session = (dir: string, file = LARGE) => ({
    cwd: dir,
    sessionManager: { getSessionId: () => "s1", getSessionFile: () => file },
  });
  const gate = (cli: string) =>
    `The Aletha stop gate (${cli} hook stop --harness omp) gave no verdict: `;
  const editHook = (cli: string) =>
    `The Aletha edit hook (${cli} hook edit --harness omp) gave no answer: `;

  it("stop without a verdict: a fresh stop is held with the exit code and output, never EPIPE; a continued one ends", async () => {
    const cli = "echo broken >&2; exit 3 #";
    const { dir, stop } = await plannedHandlers(cli);
    // The command exits without reading the megabyte of input: writing the rest of it fails.
    expect(stop({ stop_hook_active: false }, session(dir))).toEqual({
      continue: true,
      additionalContext: `${gate(cli)}exit 3\nbroken`,
    });
    expect(stop({ stop_hook_active: true }, session(dir))).toBeUndefined();
    const quiet = await plannedHandlers("exit 3 #");
    expect(quiet.stop({ stop_hook_active: false }, session(quiet.dir, "s.jsonl"))).toEqual({
      continue: true,
      additionalContext: `${gate("exit 3 #")}exit 3\n(no output)`,
    });
  });

  it("stop without a verdict and without a status: the error of a timeout or a failed spawn, the signal of a kill", async () => {
    const slow = await plannedHandlers("exec sleep 5 #", "TIMEOUT_MS");
    expect(slow.stop({ stop_hook_active: false }, session(slow.dir))?.additionalContext).toBe(
      `${gate("exec sleep 5 #")}spawnSync /bin/sh ETIMEDOUT`,
    );
    const { dir, stop } = await plannedHandlers("exit 3 #");
    expect(
      stop({ stop_hook_active: false }, session(join(dir, "missing")))?.additionalContext,
    ).toBe(`${gate("exit 3 #")}spawnSync /bin/sh ENOENT`);
  });

  it("stop without a verdict, killed while its input is written: the signal, not the EPIPE beside it", async () => {
    const { dir, stop } = await plannedHandlers("kill -9 $$ #");
    expect(stop({ stop_hook_active: false }, session(dir))?.additionalContext).toBe(
      `${gate("kill -9 $$ #")}killed by SIGKILL`,
    );
  });

  it("edit and stop without a verdict: the cause keeps the last 20 lines and 2000 characters of the output", async () => {
    const lines = "seq 30; exit 3 #";
    const many = await plannedHandlers(lines);
    const event = { toolName: "edit", input: { path: "a.ts" }, isError: false };
    const last = Array.from({ length: 20 }, (_, i) => String(i + 11)).join("\n");
    expect(many.edit(event, { cwd: many.dir })?.additionalContext).toBe(
      `${editHook(lines)}exit 3\n[earlier output cut]\n${last}`,
    );
    const wide = "printf '%3000s' | tr ' ' y; exit 3 #";
    const long = await plannedHandlers(wide);
    expect(long.stop({ stop_hook_active: false }, session(long.dir))?.additionalContext).toBe(
      `${gate(wide)}exit 3\n[earlier output cut]\n${"y".repeat(2000)}`,
    );
  });

  it("edit without a verdict: the exit code and output, never EPIPE; a timeout's error; nothing for exit 0", async () => {
    const cli = "echo broken >&2; exit 3 #";
    const { dir, edit } = await plannedHandlers(cli);
    const event = { toolName: "edit", input: { path: LARGE }, isError: false };
    expect(edit(event, { cwd: dir })).toEqual({
      additionalContext: `${editHook(cli)}exit 3\nbroken`,
    });
    const slow = await plannedHandlers("exec sleep 5 #", "EDIT_TIMEOUT_MS");
    expect(slow.edit(event, { cwd: slow.dir })).toEqual({
      additionalContext: `${editHook("exec sleep 5 #")}spawnSync /bin/sh ETIMEDOUT`,
    });
    const clean = await plannedHandlers("true #");
    expect(clean.edit(event, { cwd: clean.dir })).toBeUndefined();
  });
});

/**
 * A copy of `fixtures/hook/edit` with the stop and edit hooks of `harness` planned into its hook
 * file as `aletha init` plans them, the stop plan first. Returns the directory and the file.
 */
function editRepo(harness: "claude" | "omp"): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "aletha-init-edit-"));
  dirs.push(dir);
  cpSync(EDIT_FIXTURE, dir, { recursive: true });
  const stop = planStopHook({ harness, cli: CLI, existing: null });
  const plan = planEditHook({ harness, cli: CLI, existing: stop.content });
  const file = join(dir, plan.path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, plan.content);
  return { dir, file };
}

interface EditGroup {
  readonly matcher: string;
  readonly hooks: readonly { readonly command: string; readonly timeout: number }[];
}

describe("planEditHook: the planned edit hook calls the real hook edit", () => {
  it("claude: the PostToolUse command hands back the findings of an edited file, nothing for a clean one", () => {
    const { dir, file } = editRepo("claude");
    const { hooks } = JSON.parse(readFileSync(file, "utf8")) as {
      hooks: { Stop: unknown[]; PostToolUse: readonly EditGroup[] };
    };
    expect(hooks.Stop).toHaveLength(1);
    const [group] = hooks.PostToolUse;
    expect(group?.matcher).toBe("Write|Edit|MultiEdit|NotebookEdit");
    const command = group?.hooks[0]?.command ?? "";
    expect(command).toBe(`${CLI} hook edit --harness claude`);
    const payload = (path: string) =>
      JSON.stringify({
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: join(dir, path) },
        tool_response: { success: true },
      });
    const red = runHook(command, dir, payload("src/todo.txt"));
    expect(red.status).toBe(0);
    const output = JSON.parse(red.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(output.hookSpecificOutput.additionalContext).toContain("src/todo.txt: a TODO");
    const clean = runHook(command, dir, payload("src/clean.txt"));
    expect([clean.status, clean.stdout]).toEqual([0, ""]);
  });
});

describe("planEditHook: the planned omp module's edit handler", () => {
  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("GIT_") || key.startsWith("ALETHA_")) vi.stubEnv(key, undefined);
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hands back the findings of an edit or write, nothing for a clean file, a failed edit or another tool", async () => {
    const { dir, file } = editRepo("omp");
    const handler = (await ompHandlers(file)).get("tool_result") as unknown as OmpEditHandler;
    const ctx = { cwd: dir };
    const edited = (toolName: string, path: string, isError = false) =>
      handler({ toolName, input: { path }, isError }, ctx);
    expect(edited("edit", "src/todo.txt")?.additionalContext).toContain("src/todo.txt: a TODO");
    expect(edited("write", "src/todo.txt")?.additionalContext).toContain("src/todo.txt: a TODO");
    expect(edited("edit", "src/clean.txt")).toBeUndefined();
    expect(edited("edit", "src/todo.txt", true)).toBeUndefined();
    expect(edited("ast_edit", "src/todo.txt")).toBeUndefined();
  });
});

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The start record of `session` in the work tree `dir`, as the stop hook will read it. */
function startRecord(dir: string, session: string) {
  return parseSessionStart(
    readFileSync(join(dir, sessionStartPath(session, sha256)), "utf8"),
    session,
  );
}

describe("the planned session-start hook writes the session's start record", () => {
  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("GIT_") || key.startsWith("ALETHA_")) vi.stubEnv(key, undefined);
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("claude: the SessionStart command records the work tree and prints nothing", () => {
    const { dir, file } = repo("claude");
    const { hooks } = JSON.parse(readFileSync(file, "utf8")) as {
      hooks: { SessionStart: readonly { matcher?: string; hooks: { command: string }[] }[] };
    };
    const [group] = hooks.SessionStart;
    expect(group?.matcher).toBeUndefined();
    const command = group?.hooks[0]?.command ?? "";
    expect(command).toBe(`${CLI} hook start --harness claude`);
    const input = {
      session_id: "c1",
      hook_event_name: "SessionStart",
      source: "startup",
      cwd: dir,
    };
    const ran = runHook(command, dir, JSON.stringify(input));
    expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, "", ""]);
    // A record that parses holds the id and a fingerprint of 64 hex characters.
    expect(startRecord(dir, "c1")?.session).toBe("c1");
  });

  it("omp: session_start and session_switch skip a subagent and record the main session synchronously", async () => {
    const { dir, file } = repo("omp");
    const handlers = await ompHandlers(file);
    for (const [event, id] of [
      ["session_start", "o1"],
      ["session_switch", "o2"],
    ] as const) {
      const handler = handlers.get(event) as unknown as OmpStartHandler;
      const child = `${id}-sub`;
      expect(handler({ type: event }, startContext(dir, child, "sub"))).toBeUndefined();
      expect(existsSync(join(dir, sessionStartPath(child, sha256)))).toBe(false);

      expect(handler({ type: event }, startContext(dir, id))).toBeUndefined();
      expect(startRecord(dir, id)?.session).toBe(id);
    }
    // Both sessions start on the same tree.
    expect(startRecord(dir, "o2")?.fingerprint).toBe(startRecord(dir, "o1")?.fingerprint);
  });

  it("omp: a start command that fails, times out or cannot spawn still lets the session start", async () => {
    const event = { type: "session_start" };
    const broken = await plannedHandlers("echo broken; exit 3 #");
    expect(broken.start(event, startContext(broken.dir, "o1"))).toBeUndefined();
    expect(broken.start(event, startContext(join(broken.dir, "missing"), "o1"))).toBeUndefined();
    const slow = await plannedHandlers("exec sleep 5 #", "START_TIMEOUT_MS");
    expect(slow.start(event, startContext(slow.dir, "o1"))).toBeUndefined();
  });
});
