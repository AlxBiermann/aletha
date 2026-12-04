import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { STOP_HOOK_HARNESSES, planEditHook, planStopHook } from "@aletha/core";
import type { StopHookHarness } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  git(dir, "init", "-q", "-b", "main");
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

/** Loads the module at `file` as omp does and returns the handlers it registers, by event. */
async function ompHandlers(file: string): Promise<Map<string, OmpHandler>> {
  // Dynamic on purpose: the module is the file this test wrote, loaded the way omp loads it.
  const module = (await import(pathToFileURL(file).href)) as { default: OmpExtension };
  const registered = new Map<string, OmpHandler>();
  module.default({ on: (event, handler) => registered.set(event, handler) });
  expect([...registered.keys()]).toEqual(["session_stop", "tool_result"]);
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

  it("holds a fresh stop when the command gives no verdict, and lets a continued one end", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-init-hooks-"));
    dirs.push(dir);
    const plan = planStopHook({ harness: "omp", cli: "exit 3 #", existing: null });
    const file = join(dir, "aletha.ts");
    writeFileSync(file, plan.content);
    const handler = await ompStopHandler(file);
    const ctx = {
      cwd: dir,
      sessionManager: { getSessionId: () => "s1", getSessionFile: () => undefined },
    };

    expect(handler({ stop_hook_active: false }, ctx)).toEqual({
      continue: true,
      additionalContext:
        "The Aletha stop gate (exit 3 # hook stop --harness omp) gave no verdict: exit 3\n(no output)",
    });
    expect(handler({ stop_hook_active: true }, ctx)).toBeUndefined();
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
    const handler = (await ompHandlers(file)).get("tool_result") as unknown as (
      event: { toolName: string; input: unknown; isError: boolean },
      ctx: { cwd: string },
    ) => { additionalContext: string } | undefined;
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
