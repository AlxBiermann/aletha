import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { EDIT_CODECS, EDIT_HEADER, editHook } from "./edit.ts";
import type { EditHarness } from "./edit.ts";

const FIXTURE = resolve(import.meta.dirname, "../../../../fixtures/hook/edit");
const LOCAL_POLICY = resolve(
  import.meta.dirname,
  "../../../../fixtures/policy/cases/valid/tracker-local-without-board.json",
);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A copy of `fixtures/hook/edit`: a `no-todo` row with `edit`, `src/clean.txt`, `src/todo.txt`. */
function repo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-hook-edit-")));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

/** Claude Code's `PostToolUse` input for `tool` on `input`, as its documentation shows it. */
const claudeInput = (tool: string, input: object, response: unknown = { type: "update" }) =>
  JSON.stringify({
    session_id: "abc123",
    hook_event_name: "PostToolUse",
    tool_name: tool,
    tool_input: input,
    tool_response: response,
  });

/** omp's `tool_result` event as the extension passes it on. */
const ompInput = (toolName: string, input: object, isError = false) =>
  JSON.stringify({ toolName, toolCallId: "t1", input, isError });

const RED = "✖ x\n\n✖ x\nsrc/todo.txt: a TODO\n\ngate: RED (x)";
type Runner = Parameters<typeof editHook>[1];
const red: Runner = () => Promise.resolve({ report: RED, green: false, red: ["x"] });
const green: Runner = () => Promise.resolve({ report: "✔ x\n\ngate: GREEN", green: true, red: [] });
const unreachable: Runner = () => Promise.reject(new Error("the gate must not run"));

async function hook(harness: EditHarness, stdin: string, runner?: Runner, cwd = repo()) {
  return editHook({ harness, stdin, cwd, budgetSeconds: 10 }, runner);
}

describe("hook edit: codecs", () => {
  it("claude: reads the path of Write, Edit, MultiEdit and NotebookEdit; nothing for a failed call or another tool", () => {
    const { parse } = EDIT_CODECS.claude;
    for (const tool of ["Write", "Edit", "MultiEdit"]) {
      expect(parse(claudeInput(tool, { file_path: "/r/a.ts" }))).toEqual(["/r/a.ts"]);
    }
    expect(parse(claudeInput("NotebookEdit", { notebook_path: "/r/n.ipynb" }))).toEqual([
      "/r/n.ipynb",
    ]);
    expect(parse(claudeInput("Edit", { file_path: "/r/a.ts" }, "Error: no match"))).toEqual([]);
    expect(parse(claudeInput("Bash", { command: "ls" }))).toEqual([]);
    expect(parse(claudeInput("Edit", { file_path: "" }))).toEqual([]);
    expect(parse("not json")).toEqual([]);
  });

  it("omp: reads input.path and input.paths of edit and write, once each; nothing for ast_edit, on isError or another tool", () => {
    const { parse } = EDIT_CODECS.omp;
    expect(parse(ompInput("edit", { path: "a.ts", paths: ["b.ts", "a.ts", 3] }))).toEqual([
      "a.ts",
      "b.ts",
    ]);
    expect(parse(ompInput("write", { path: "c.ts" }))).toEqual(["c.ts"]);
    // A staged preview: the files change only through a later `resolve`.
    expect(parse(ompInput("ast_edit", { paths: ["d.ts"] }))).toEqual([]);
    expect(parse(ompInput("edit", { path: "a.ts" }, true))).toEqual([]);
    expect(parse(ompInput("bash", { command: "ls" }))).toEqual([]);
    expect(parse("[]")).toEqual([]);
  });

  it("omp: without derived paths, reads the file headers of a hashline or apply_patch payload", () => {
    const { parse } = EDIT_CODECS.omp;
    const hashline = "[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n[src/b.ts#C3D4]\nCUT 2.=3\n";
    expect(parse(ompInput("edit", { input: hashline }))).toEqual(["src/a.ts", "src/b.ts"]);
    const patch =
      "*** Begin Patch\n*** Update File: src/c.ts\n@@\n-a\n+b\n*** Add File: d.ts\n+x\n*** End Patch\n";
    expect(parse(ompInput("edit", { input: patch }))).toEqual(["src/c.ts", "d.ts"]);
    const moved = "*** Begin Patch\n*** Update File: old.ts\n*** Move to: src/new.ts\n@@\n-a\n+b\n";
    expect(parse(ompInput("edit", { input: moved }))).toEqual(["old.ts", "src/new.ts"]);
    expect(parse(ompInput("edit", { input: "*** Edit File: src/f.ts\n-a\n+b\n" }))).toEqual([
      "src/f.ts",
    ]);
    // Derived paths win over the payload.
    expect(parse(ompInput("edit", { path: "e.ts", input: hashline }))).toEqual(["e.ts"]);
    expect(parse(ompInput("edit", { input: "PUT 1.=1:\n+[not#ABCD] a header\n" }))).toEqual([]);
  });

  it("omp: resolves relative header and derived paths against an absolute cwd; ignores a cwd that is no absolute path", () => {
    const { parse } = EDIT_CODECS.omp;
    const event = (input: object, cwd: unknown) =>
      JSON.stringify({ toolName: "edit", input, isError: false, cwd });
    const hashline = "[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n[/abs/b.ts#C3D4]\nCUT 2.=3\n";
    expect(parse(event({ input: hashline }, "/r/pkg"))).toEqual(["/r/pkg/src/a.ts", "/abs/b.ts"]);
    expect(parse(event({ path: "a.ts", paths: ["/x/b.ts"] }, "/r"))).toEqual([
      "/r/a.ts",
      "/x/b.ts",
    ]);
    for (const cwd of ["pkg", "", 3, null, ["/r"]]) {
      expect(parse(event({ input: hashline }, cwd))).toEqual(["src/a.ts", "/abs/b.ts"]);
    }
  });

  it("omp: a relative path and the same absolute path under cwd count once", () => {
    const event = JSON.stringify({
      toolName: "edit",
      input: { path: "a.ts", paths: ["/r/a.ts"] },
      isError: false,
      cwd: "/r",
    });
    expect(EDIT_CODECS.omp.parse(event)).toEqual(["/r/a.ts"]);
  });

  it("renders context in each harness's field, and silence as its empty answer", () => {
    expect(EDIT_CODECS.claude.render("ctx")).toBe(
      '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"ctx"}}\n',
    );
    expect(EDIT_CODECS.claude.render(null)).toBe("");
    expect(EDIT_CODECS.omp.render("ctx")).toBe('{"additionalContext":"ctx"}\n');
    expect(EDIT_CODECS.omp.render(null)).toBe("{}\n");
  });
});

describe("hook edit: the case table", () => {
  it("a red run hands the header and the report to the agent as context", async () => {
    const out = await hook("omp", ompInput("edit", { path: "src/todo.txt" }), red);
    expect(out).toEqual({
      stdout: `${JSON.stringify({ additionalContext: `${EDIT_HEADER}\n${RED}` })}\n`,
      stderr: "",
    });
  });

  it("a green run, an event without a file and an unknown tool say nothing", async () => {
    expect(
      await hook("claude", claudeInput("Edit", { file_path: "src/clean.txt" }), green),
    ).toEqual({ stdout: "", stderr: "" });
    expect(await hook("omp", ompInput("edit", {}), unreachable)).toEqual({
      stdout: "{}\n",
      stderr: "",
    });
    expect(await hook("claude", claudeInput("Read", { file_path: "a" }), unreachable)).toEqual({
      stdout: "",
      stderr: "",
    });
  });

  it("unreadable stdin and a failure that is no gate refusal say nothing to the agent and name the cause on stderr", async () => {
    expect(await hook("omp", "nope", unreachable)).toEqual({
      stdout: "{}\n",
      stderr: "aletha hook edit: stdin is no JSON; nothing run\n",
    });
    expect(await hook("claude", "[1]", unreachable)).toEqual({
      stdout: "",
      stderr: "aletha hook edit: stdin is no JSON object; nothing run\n",
    });
    const crash: Runner = () => Promise.reject(new Error("spawn failed\n  at somewhere"));
    expect(await hook("omp", ompInput("edit", { path: "src/todo.txt" }), crash)).toEqual({
      stdout: "{}\n",
      stderr: "aletha hook edit: Error: spawn failed\n",
    });
  });

  it("a config without an edit row says nothing and runs nothing, with no stderr line", async () => {
    const dir = repo();
    writeFileSync(
      join(dir, ".aletha/gate.json"),
      JSON.stringify({ schema: 1, checks: [{ id: "full", run: "exit 0" }] }),
    );
    expect(await hook("omp", ompInput("edit", { path: "src/todo.txt" }), unreachable, dir)).toEqual(
      { stdout: "{}\n", stderr: "" },
    );
  });

  it("a missing or invalid config says nothing to the agent and names the cause on stderr", async () => {
    const dir = repo();
    rmSync(join(dir, ".aletha/gate.json"));
    const missing = await hook("claude", claudeInput("Edit", { file_path: "a" }), unreachable, dir);
    expect(missing).toEqual({
      stdout: "",
      stderr:
        "aletha hook edit: gate: no config at .aletha/gate.json; create it or pass --config\n",
    });
    writeFileSync(join(dir, ".aletha/gate.json"), "{ broken");
    const invalid = await hook("omp", ompInput("edit", { path: "a" }), unreachable, dir);
    expect(invalid.stdout).toBe("{}\n");
    expect(invalid.stderr).toMatch(
      /^aletha hook edit: gate config invalid: \.aletha\/gate\.json\n/,
    );
  });

  it("a run the budget cut off says which rows did not finish", async () => {
    const cut: Runner = () =>
      Promise.resolve({
        report: "✖ x\n\n✖ x\ntimed out\n\ngate: RED (x)",
        green: false,
        red: ["x"],
        outOfBudget: ["x"],
      });
    const out = await hook("omp", ompInput("edit", { path: "src/todo.txt" }), cut);
    expect(JSON.parse(out.stdout)).toEqual({
      additionalContext: `${EDIT_HEADER}\n✖ x\n\n✖ x\ntimed out\n\ngate: RED (x)\nnot finished within the budget: x`,
    });
  });

  it("runs the edit rows of the real gate over the edited files, a file outside the tree dropped", async () => {
    const dir = repo();
    const stdin = ompInput("edit", { paths: [join(dir, "src/todo.txt"), "/etc/hosts"] });
    const out = await hook("omp", stdin, undefined, dir);
    expect(JSON.parse(out.stdout)).toEqual({
      additionalContext: [
        EDIT_HEADER,
        "✖ no-todo",
        "",
        "✖ no-todo",
        "src/todo.txt: a TODO",
        "fix: resolve the TODO or file it as a ticket",
        "",
        "gate: RED (no-todo)",
      ].join("\n"),
    });
    expect(
      await hook("claude", claudeInput("Write", { file_path: "src/clean.txt" }), undefined, dir),
    ).toEqual({
      stdout: "",
      stderr: "",
    });
  });

  it("omp: a relative header path with a subdirectory cwd gets the findings of the file in that subdirectory", async () => {
    const dir = repo();
    const edit = (cwd: unknown) =>
      JSON.stringify({
        toolName: "edit",
        input: { input: "[todo.txt#1A2B]\nPUT 1.=1:\n+x\n" },
        isError: false,
        cwd,
      });
    const out = await hook("omp", edit(join(dir, "src")), undefined, dir);
    expect(out.stdout).toContain("src/todo.txt: a TODO");
    // A relative cwd is ignored: `todo.txt` names no file under the hook's directory.
    expect(await hook("omp", edit("src"), undefined, dir)).toEqual({ stdout: "{}\n", stderr: "" });
  });
});

describe("hook edit --local", () => {
  // Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo.
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith("GIT_") && key !== "ALETHA_HOME" && key !== "ALETHA_GATE_JUDGE",
      ),
    ),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
  };

  function git(dir: string, ...args: string[]): void {
    const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd: dir,
      env,
      encoding: "utf8",
    });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }

  /**
   * `fixtures/hook/edit` as a git work tree `app` whose `.aletha/` is in its local folder under the
   * returned `ALETHA_HOME` (with a local policy when `withFolder`), committed on `main`.
   */
  function localRepo(withFolder: boolean) {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "aletha-hook-edit-local-")));
    dirs.push(base);
    const tree = join(base, "app");
    cpSync(FIXTURE, tree, { recursive: true });
    const home = join(base, "home");
    const hash = createHash("sha256").update(join(tree, ".git")).digest("hex").slice(0, 8);
    const folder = join(home, `app-${hash}`);
    if (withFolder) {
      mkdirSync(folder, { recursive: true });
      renameSync(join(tree, ".aletha"), join(folder, ".aletha"));
      cpSync(LOCAL_POLICY, join(folder, ".aletha/policy.json"));
    } else {
      rmSync(join(tree, ".aletha"), { recursive: true });
    }
    initScratchGit({ cwd: tree, env, quiet: true, branch: "main" });
    git(tree, "add", "-A");
    git(tree, "commit", "-q", "-m", "base");
    return { tree, folder, home, env: { ...env, ALETHA_HOME: home } };
  }

  const local = (harness: EditHarness, stdin: string, cwd: string, hookEnv: NodeJS.ProcessEnv) =>
    editHook({ harness, stdin, cwd, env: hookEnv, local: true, budgetSeconds: 10 });

  it("local: reports a finding of the local folder's edit row over the work tree's file", async () => {
    const { tree, env: hookEnv } = localRepo(true);
    const stdin = ompInput("edit", { path: join(tree, "src/todo.txt") });
    const out = await local("omp", stdin, tree, hookEnv);
    expect(JSON.parse(out.stdout)).toEqual({
      additionalContext: [
        EDIT_HEADER,
        "✖ no-todo",
        "",
        "✖ no-todo",
        "src/todo.txt: a TODO",
        "fix: resolve the TODO or file it as a ticket",
        "",
        "gate: RED (no-todo)",
      ].join("\n"),
    });
    const clean = claudeInput("Write", { file_path: join(tree, "src/clean.txt") });
    expect(await local("claude", clean, tree, hookEnv)).toEqual({ stdout: "", stderr: "" });
    const status = spawnSync("git", ["status", "--porcelain"], {
      cwd: tree,
      env,
      encoding: "utf8",
    });
    expect(status.stdout).toBe("");
  });

  it("local: says nothing, not even on stderr, without a local folder, with tracked files and outside git", async () => {
    const stdin = (tree: string) => ompInput("edit", { path: join(tree, "src/todo.txt") });
    const none = localRepo(false);
    expect(await local("omp", stdin(none.tree), none.tree, none.env)).toEqual({
      stdout: "{}\n",
      stderr: "",
    });
    expect(existsSync(none.home)).toBe(false);
    // Tracked: the fixture's own gate config and a policy in the work tree; its project hook runs.
    const tracked = repo();
    initScratchGit({ cwd: tracked, env, quiet: true, branch: "main" });
    cpSync(LOCAL_POLICY, join(tracked, ".aletha/policy.json"));
    expect(
      await local(
        "claude",
        claudeInput("Edit", { file_path: join(tracked, "src/todo.txt") }),
        tracked,
        none.env,
      ),
    ).toEqual({
      stdout: "",
      stderr: "",
    });
    // Outside git, even unreadable stdin says nothing.
    const outside = repo();
    expect(await local("omp", "not json", outside, none.env)).toEqual({
      stdout: "{}\n",
      stderr: "",
    });
  });

  it("local: a relative ALETHA_HOME names the cause on stderr and runs nothing", async () => {
    const { tree, env: hookEnv } = localRepo(true);
    const stdin = ompInput("edit", { path: join(tree, "src/todo.txt") });
    const out = await local("omp", stdin, tree, { ...hookEnv, ALETHA_HOME: "relative" });
    expect(out.stdout).toBe("{}\n");
    expect(out.stderr).toMatch(/^aletha hook edit: ALETHA_HOME must be an absolute path/);
  });
});
