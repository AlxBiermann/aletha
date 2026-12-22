// The omp extension `.omp/hooks/pre/aletha.ts` as omp loads it: its handlers registered on a fake
// `pi`, run against temp git repos. The launchers judge their own checkout, so each repo holds
// copies of the extension, the start, stop and edit launchers and the vendored bundle; the
// bundle's `hook start`, `hook stop` and `hook edit` run for real over the repo's own
// `.aletha/gate.json`.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { rmSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { POLICY_FILE, loadPolicy } from "../lib/policy.mjs";
import { ROOT } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";

const LAUNCHER = "tools/hooks/stop.mjs";
const EDIT_LAUNCHER = "tools/hooks/edit.mjs";
const START_LAUNCHER = "tools/hooks/start.mjs";
const COPIED = [
  ".omp/hooks/pre/aletha.ts",
  LAUNCHER,
  EDIT_LAUNCHER,
  START_LAUNCHER,
  "tools/hooks/command-guard.mjs",
  "tools/hooks/command-guard-git.mjs",
  "tools/hooks/command-guard-gh.mjs",
  "tools/hooks/command-guard-parse.mjs",
  "tools/hooks/command-guard-rules.mjs",
  "tools/lib/bundle.mjs",
  "tools/lib/sh.mjs",
  "tools/promote.mjs",
  "tools/promote-parse.mjs",
  "tools/promote-code.mjs",
  "tools/promote-lagging.mjs",
  BUNDLE,
  POLICY_FILE,
];
const STATE = ".aletha/.cache/stop-state.json";
/** An omp session file with two models' calls; omp names none for a session it keeps in memory. */
const SESSION_FILE = join(ROOT, "fixtures/usage/omp-session.jsonl");
const USAGE = ".aletha/evidence/7/usage.jsonl";
const SESSION = "omp-session-1";
const NEXT = "Fix it, then ship #{issue}.";
const ISSUE = 7;
const TICKET_BRANCH = `${loadPolicy().branchPrefix}${String(ISSUE)}-probe`;
const GIT_ENV = {
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "test@aletha.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "test@aletha.invalid",
};

// The extension spawns the launcher with this process's environment: no inherited git variable
// may point the bundle's git at another repository.
const inherited = {};
beforeAll(() => {
  for (const key of Object.keys(process.env).filter((name) => name.startsWith("GIT_"))) {
    inherited[key] = process.env[key];
    delete process.env[key];
  }
});
afterAll(() => {
  Object.assign(process.env, inherited);
});

let root;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function git(...args) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * Writes a gate config whose only check runs `command`, with this test's `stop.next`; per edit
 * it reports each edited file that holds a TODO.
 */
function gateConfig(command) {
  const todo =
    "node -e \"const fs = require('node:fs'); let red = 0; for (const file of process.argv.slice(1)) if (fs.readFileSync(file, 'utf8').includes('TODO')) { console.log(file + ': a TODO'); red = 1; } process.exit(red)\" {files}";
  const config = {
    schema: 1,
    budgetSeconds: 60,
    checks: [{ id: "probe", phase: "static", run: command, edit: todo }],
    stop: { next: NEXT },
  };
  writeFileSync(join(root, ".aletha/gate.json"), `${JSON.stringify(config)}\n`);
}

/**
 * A repo with the copied files and a gate whose check runs `command`, committed on `main` (also
 * its `origin/main`), checked out on `branch`; the handlers of its copied extension.
 */
async function repo({ command = "false", branch = TICKET_BRANCH, omit = [] } = {}) {
  root = mkdtempSync(join(tmpdir(), "aletha-omp-"));
  for (const file of COPIED.filter((path) => !omit.includes(path))) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(root, file));
  }
  gateConfig(command);
  initScratchGit({ cwd: root, env: { ...process.env, ...GIT_ENV }, quiet: true, branch: "main" });
  git("add", "-A");
  git("commit", "-q", "-m", "probe");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  if (branch !== "main") git("checkout", "-q", "-b", branch);
  const handlers = {};
  const pi = { on: (event, handler) => (handlers[event] = handler) };
  const extension = await import(pathToFileURL(join(root, ".omp/hooks/pre/aletha.ts")).href);
  extension.default(pi);
  return handlers;
}

const ctx = (sessionFile, kind = "main") => ({
  cwd: root,
  agent: {
    kind,
    id: kind === "main" ? "main" : "Sub1",
    name: kind,
    depth: kind === "main" ? 0 : 1,
  },
  sessionManager: { getSessionId: () => SESSION, getSessionFile: () => sessionFile },
});
const stop = (handlers, active, sessionFile) =>
  handlers.session_stop({ stop_hook_active: active }, ctx(sessionFile));

describe("session_stop", () => {
  it("holds a red ticket branch with the report and the configured next step", async () => {
    const handlers = await repo();
    const result = stop(handlers, false);
    expect(result).toEqual({ continue: true, additionalContext: expect.any(String) });
    expect(result.additionalContext).toMatch(/^✖ probe\n/);
    expect(result.additionalContext).toMatch(/gate: RED \(probe\)\n\nFix it, then ship #7\.$/);
    const state = JSON.parse(readFileSync(join(root, STATE), "utf8"));
    expect(state).toEqual({ session: SESSION, hash: null, blocks: 1, handoff: false });
    expect(existsSync(join(root, USAGE))).toBe(false);
  });

  it("records the token usage of the session file on a red ticket branch", async () => {
    const handlers = await repo();
    expect(stop(handlers, false, SESSION_FILE)?.continue).toBe(true);
    const lines = readFileSync(join(root, USAGE), "utf8").trimEnd().split("\n");
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        schema: 1,
        session: SESSION,
        harness: "omp",
        at: expect.any(String),
        models: [
          {
            model: "claude-opus-5-5",
            input: 4,
            output: 227,
            cacheRead: 32150,
            cacheWrite: 11494,
            cost: 0.102938,
          },
          {
            model: "claude-haiku-4-5",
            input: 911,
            output: 6,
            cacheRead: 0,
            cacheWrite: 0,
            cost: 0.000941,
          },
        ],
      },
    ]);
  });

  it("lets a session go off a ticket branch, with the blocked marker, and on a green gate", async () => {
    expect(stop(await repo({ branch: "main" }), false)).toBeUndefined();
    rmSync(root, { recursive: true, force: true });

    const blocked = await repo();
    mkdirSync(join(root, ".aletha/.cache"), { recursive: true });
    writeFileSync(join(root, `.aletha/.cache/blocked-${String(ISSUE)}`), "");
    expect(stop(blocked, false)).toBeUndefined();
    rmSync(root, { recursive: true, force: true });

    const green = await repo({ command: "true" });
    expect(stop(green, false)).toBeUndefined();
    expect(existsSync(join(root, STATE))).toBe(false);
  });

  it("hands over on the third red stop and releases the fourth", async () => {
    const handlers = await repo();
    expect(stop(handlers, false)?.additionalContext).toMatch(/\n\nFix it, then ship #7\.$/);
    expect(stop(handlers, true)?.additionalContext).toMatch(/\n\nFix it, then ship #7\.$/);
    expect(stop(handlers, true)?.additionalContext).toMatch(
      /\n\nRound 3 and the gate is still red: stop fixing\. Hand over to a human: .*`\.aletha\/\.cache\/blocked-7` lets the session stop\)\.$/,
    );
    expect(stop(handlers, true)).toBeUndefined();
    expect(existsSync(join(root, STATE))).toBe(false);
  });

  it("holds a fresh stop when the checkout has no bundle, and lets the continuation go", async () => {
    const handlers = await repo({ omit: [BUNDLE] });
    const result = stop(handlers, false);
    expect(result?.continue).toBe(true);
    expect(result?.additionalContext).toContain(
      "tools/vendor/aletha.mjs is missing; restore it with `git checkout origin/main -- tools/vendor/aletha.mjs`",
    );
    expect(stop(handlers, true)).toBeUndefined();
  });

  it("holds a fresh stop itself when the launcher gives no verdict, and lets the continuation go", async () => {
    const handlers = await repo({ omit: [LAUNCHER] });
    const result = stop(handlers, false);
    expect(result?.continue).toBe(true);
    expect(result?.additionalContext).toMatch(
      /^The Aletha stop gate \(tools\/hooks\/stop\.mjs\) gave no verdict: exit 1\n[\s\S]*Cannot find module/,
    );
    expect(stop(handlers, true)).toBeUndefined();
  });
});

describe("session_start and session_switch", () => {
  const SESSIONS = ".aletha/.cache/sessions";
  const records = () => (existsSync(join(root, SESSIONS)) ? readdirSync(join(root, SESSIONS)) : []);

  it("record the work tree, so a session that changed nothing stops on a red ticket branch", async () => {
    const handlers = await repo();
    expect(handlers.session_start({ type: "session_start" }, ctx())).toBeUndefined();
    expect(records()).toHaveLength(1);
    expect(stop(handlers, false)).toBeUndefined();
    // A file the session writes makes it one that changed the tree: the gate holds it again.
    writeFileSync(join(root, "new.txt"), "x\n");
    expect(stop(handlers, false)?.additionalContext).toMatch(/gate: RED \(probe\)/);
  });

  it("record a session omp switches to under its own id", async () => {
    const handlers = await repo();
    const switched = {
      ...ctx(),
      sessionManager: { getSessionId: () => "omp-session-2", getSessionFile: () => undefined },
    };
    handlers.session_start({ type: "session_start" }, ctx());
    expect(handlers.session_switch({ type: "session_switch" }, switched)).toBeUndefined();
    expect(records()).toHaveLength(2);
  });

  it("record nothing for a subagent session, which never stops through session_stop", async () => {
    const handlers = await repo();
    expect(
      handlers.session_start({ type: "session_start" }, ctx(undefined, "sub")),
    ).toBeUndefined();
    expect(
      handlers.session_switch({ type: "session_switch" }, ctx(undefined, "sub")),
    ).toBeUndefined();
    expect(records()).toEqual([]);
  });

  it("ignore a launcher that fails or is missing", async () => {
    const broken = await repo({ omit: [BUNDLE] });
    expect(broken.session_start({ type: "session_start" }, ctx())).toBeUndefined();
    expect(records()).toEqual([]);
    rmSync(root, { recursive: true, force: true });

    const missing = await repo({ omit: [START_LAUNCHER] });
    expect(missing.session_switch({ type: "session_switch" }, ctx())).toBeUndefined();
    expect(records()).toEqual([]);
  });
});

describe("tool_call", () => {
  it("still blocks a force-push and lets other commands run", async () => {
    const handlers = await repo({ branch: "main" });
    const push = { toolName: "bash", input: { command: "git push --force origin main" } };
    expect(handlers.tool_call(push)).toEqual({ block: true, reason: expect.any(String) });
    expect(
      handlers.tool_call({ toolName: "bash", input: { command: "git status" } }),
    ).toBeUndefined();
  });
});

describe("tool_result", () => {
  const edited = (handlers, toolName, input, isError = false) =>
    handlers.tool_result({ toolName, toolCallId: "c1", input, content: [], isError }, ctx());

  it("hands the agent the edit findings of an edited or written file", async () => {
    const handlers = await repo({ branch: "main" });
    writeFileSync(join(root, "todo.txt"), "TODO: later\n");
    const result = edited(handlers, "edit", { path: "todo.txt", edits: [] });
    expect(result).toEqual({ additionalContext: expect.any(String) });
    expect(result.additionalContext).toMatch(
      /^aletha: format and lint on the files you just edited\n/,
    );
    expect(result.additionalContext).toContain("todo.txt: a TODO");
    const written = edited(handlers, "write", { path: "todo.txt", content: "TODO" });
    expect(written?.additionalContext).toContain("todo.txt: a TODO");
  });

  it("says nothing for a clean file, a failed edit, another tool, or ast_edit", async () => {
    const handlers = await repo({ branch: "main" });
    writeFileSync(join(root, "clean.txt"), "done\n");
    writeFileSync(join(root, "todo.txt"), "TODO\n");
    expect(edited(handlers, "edit", { path: "clean.txt" })).toBeUndefined();
    expect(edited(handlers, "edit", { path: "todo.txt" }, true)).toBeUndefined();
    expect(edited(handlers, "read", { path: "todo.txt" })).toBeUndefined();
    expect(edited(handlers, "ast_edit", { path: "todo.txt" })).toBeUndefined();
  });

  it("says nothing when the checkout has no edit launcher", async () => {
    const handlers = await repo({ branch: "main", omit: [EDIT_LAUNCHER] });
    writeFileSync(join(root, "todo.txt"), "TODO\n");
    expect(edited(handlers, "edit", { path: "todo.txt" })).toBeUndefined();
  });

  it("resolves the edited paths against the session's cwd, also below the top level", async () => {
    const handlers = await repo({ branch: "main" });
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub/todo.txt"), "TODO\n");
    const event = { toolName: "edit", input: { path: "todo.txt", paths: ["todo.txt"] } };
    const result = handlers.tool_result(
      { ...event, toolCallId: "c1", content: [], isError: false },
      { ...ctx(), cwd: join(root, "sub") },
    );
    expect(result?.additionalContext).toContain("sub/todo.txt: a TODO");
  });
});
