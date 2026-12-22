// Driver of features/hook-edit.md: `aletha hook edit`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  git,
  initRepo,
  makeTempDir,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "hook/edit/.aletha/gate.json",
  "hook/edit/src/clean.txt",
  "hook/edit/src/todo.txt",
  "hook/input/cursor-edit.json",
  "hook/input/codex-edit.json",
  "policy/cases/valid/tracker-local-without-board.json",
];

const LOCAL_POLICY = "policy/cases/valid/tracker-local-without-board.json";

const HEADER = "aletha: format and lint on the files you just edited";
const RED = [
  HEADER,
  "✖ no-todo",
  "",
  "✖ no-todo",
  "src/todo.txt: a TODO",
  "fix: resolve the TODO or file it as a ticket",
  "",
  "gate: RED (no-todo)",
].join("\n");

/**
 * Runs `aletha hook edit <args>` from sources in `dir` with `stdin`, prints the transcript, and
 * fails the drive unless it exits 0 with stdout `out` and stderr `err` (default empty). `env`:
 * the hook's environment (default `ENV`).
 */
function expectEdit({ label, args, dir, stdin, out, err = "", env = ENV }) {
  const result = spawnSync(process.execPath, [BIN, "hook", "edit", ...args], {
    cwd: dir,
    input: stdin,
    encoding: "utf8",
    env,
  });
  if (result.error) throw result.error;
  console.log(
    `## ${label}\n$ printf '${stdin}' | aletha hook edit ${args.join(" ")}   (cwd: temp copy)\n` +
      `${result.stdout}${result.stderr}exit ${String(result.status)}`,
  );
  if (result.status !== 0 || result.stdout !== out || result.stderr !== err) {
    throw new DriveFailure(
      `${label}: expected exit 0, stdout ${JSON.stringify(out)} and stderr ${JSON.stringify(err)}, got exit ${String(result.status)}, ${JSON.stringify(result.stdout)} and ${JSON.stringify(result.stderr)}`,
    );
  }
  console.log("ok\n");
}

const claude = (tool, input, response = { type: "update" }) =>
  JSON.stringify({
    hook_event_name: "PostToolUse",
    tool_name: tool,
    tool_input: input,
    tool_response: response,
  });
const omp = (toolName, input, isError = false) => JSON.stringify({ toolName, input, isError });

export default function drive() {
  withFixtures(["hook/edit"], (dir) => {
    expectEdit({
      label:
        "claude: an edit of a file with a finding hands the report to the agent as additionalContext",
      args: ["--harness", "claude"],
      dir,
      stdin: claude("Edit", { file_path: "src/todo.txt" }),
      out: `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: RED } })}\n`,
    });
    expectEdit({
      label: "claude: an edit of a clean file says nothing",
      args: ["--harness", "claude"],
      dir,
      stdin: claude("Write", { file_path: "src/clean.txt" }),
      out: "",
    });
    expectEdit({
      label: "claude: a failed edit runs nothing",
      args: ["--harness", "claude"],
      dir,
      stdin: claude("Edit", { file_path: "src/todo.txt" }, "Error: old_string not found"),
      out: "",
    });
    expectEdit({
      label: "omp: an edit of both files reports the one with a finding as additionalContext",
      args: ["--harness", "omp"],
      dir,
      stdin: omp("edit", { path: "src/todo.txt", paths: ["src/clean.txt"] }),
      out: `${JSON.stringify({ additionalContext: RED })}\n`,
    });
    expectEdit({
      label: "omp: an edit that failed says nothing",
      args: ["--harness", "omp"],
      dir,
      stdin: omp("edit", { path: "src/todo.txt" }, true),
      out: "{}\n",
    });
    expectEdit({
      label: "omp: a hashline edit without derived paths names its file in the payload's header",
      args: ["--harness", "omp"],
      dir,
      stdin: omp("edit", { input: "[src/todo.txt#1A2B]\nPUT 1.=1:\n+a TODO here\n" }),
      out: `${JSON.stringify({ additionalContext: RED })}\n`,
    });
    expectEdit({
      label: "omp: a relative header path resolves against the session's cwd, a subdirectory",
      args: ["--harness", "omp"],
      dir,
      stdin: JSON.stringify({
        toolName: "edit",
        input: { input: "[todo.txt#1A2B]\nPUT 1.=1:\n+a TODO here\n" },
        isError: false,
        cwd: join(dir, "src"),
      }),
      out: `${JSON.stringify({ additionalContext: RED })}\n`,
    });
    expectEdit({
      label: "omp: stdin that is no JSON says nothing to the agent and names the cause on stderr",
      args: ["--harness", "omp"],
      dir,
      stdin: "nope",
      out: "{}\n",
      err: "aletha hook edit: stdin is no JSON; nothing run\n",
    });
    writeFileSync(
      join(dir, ".aletha/gate.json"),
      JSON.stringify({ schema: 1, checks: [{ id: "full", run: "exit 0" }] }),
    );
    expectEdit({
      label: "omp: a config without an edit row says nothing and names no fault",
      args: ["--harness", "omp"],
      dir,
      stdin: omp("write", { path: "src/todo.txt" }),
      out: "{}\n",
    });
    rmSync(join(dir, ".aletha/gate.json"));
    expectEdit({
      label: "claude: a missing config says nothing to the agent and names the cause on stderr",
      args: ["--harness", "claude"],
      dir,
      stdin: claude("Edit", { file_path: "src/todo.txt" }),
      out: "",
      err: "aletha hook edit: gate: no config at .aletha/gate.json; create it or pass --config\n",
    });
  });
  withFixtures(["hook/edit"], driveCursorCodex);
  withFixtures(["hook/edit"], driveLocal);
  withFixtures(["hook/edit"], driveLocalTracked);
}

/** A documented post-edit event of `harness` with `fields` changed, about a file of `dir`. */
function documented(harness, dir, fields) {
  const text = readFileSync(join(FIXTURES, "hook/input", `${harness}-edit.json`), "utf8");
  return JSON.stringify({ ...JSON.parse(text.replaceAll("/workspace", dir)), ...fields });
}

/**
 * Cursor's `postToolUse` of a `Write` and Codex's `PostToolUse` of an `apply_patch`: a finding
 * comes back in the harness's own context field, never as a block; a clean file and a failed patch
 * say nothing.
 */
function driveCursorCodex(dir) {
  const cursor = (file) => ({ tool_input: { file_path: join(dir, file), content: "x" } });
  const patch = (file) => ({
    tool_input: {
      command: `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch\n`,
    },
  });
  const context = { hookEventName: "PostToolUse", additionalContext: RED };
  const report = {
    cursor: `${JSON.stringify({ additional_context: RED })}\n`,
    codex: `${JSON.stringify({ hookSpecificOutput: context })}\n`,
  };
  for (const [label, harness, fields, out] of [
    ["a Write with a finding", "cursor", cursor("src/todo.txt"), report.cursor],
    ["a Write of a clean file says nothing", "cursor", cursor("src/clean.txt"), "{}\n"],
    ["a patch with a finding", "codex", patch("src/todo.txt"), report.codex],
    ["a patch of a clean file says nothing", "codex", patch("src/clean.txt"), ""],
    [
      "a patch that failed runs nothing",
      "codex",
      { ...patch("src/todo.txt"), tool_response: "apply_patch verification failed: no such line" },
      "",
    ],
  ]) {
    const stdin = documented(harness, dir, fields);
    expectEdit({ label: `${harness}: ${label}`, args: ["--harness", harness], dir, stdin, out });
  }
}

/** `git status --porcelain` of `dir` is empty: the hook wrote nothing into the work tree. */
function expectClean(dir, label) {
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: dir,
    encoding: "utf8",
    env: ENV,
  });
  if (status.status !== 0 || status.stdout !== "") {
    throw new DriveFailure(`${label}: the work tree changed: ${status.stdout}${status.stderr}`);
  }
  console.log("git status --porcelain: empty\nok\n");
}

/**
 * `--local` (local mode): the fixture as a work tree without Aletha files, its gate config and a
 * local policy in the local folder that `aletha local path` names under a temp `ALETHA_HOME`. The
 * local folder's `edit` row reports the work tree's file with a finding and says nothing for a
 * clean one; `--config` with `--local` is a usage error. Silent, even on stderr: outside git and in
 * a repository without a local folder. The work tree stays clean.
 */
function driveLocal(dir) {
  const env = { ...ENV, ALETHA_HOME: join(makeTempDir(), "home") };
  const away = join(makeTempDir(), "aletha");
  cpSync(join(dir, ".aletha"), away, { recursive: true });
  rmSync(join(dir, ".aletha"), { recursive: true });
  initRepo(dir, [OWNER_MARKER]);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "base"], dir);
  const named = spawnSync(process.execPath, [BIN, "local", "path"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  const folder = named.stderr.match(/no local folder \((.+)\);/)?.[1];
  if (folder === undefined) throw new DriveFailure(`aletha local path: ${named.stderr}`);
  cpSync(away, join(folder, ".aletha"), { recursive: true });
  copyFileSync(join(FIXTURES, LOCAL_POLICY), join(folder, ".aletha/policy.json"));
  console.log(`local folder: ${folder}\n`);

  expectEdit({
    label: "--local, omp: the local folder's edit row reports the work tree's file",
    args: ["--harness", "omp", "--local"],
    dir,
    env,
    stdin: omp("edit", { path: "src/todo.txt" }),
    out: `${JSON.stringify({ additionalContext: RED })}\n`,
  });
  expectEdit({
    label: "--local, claude: an edit of a clean file says nothing",
    args: ["--harness", "claude", "--local"],
    dir,
    env,
    stdin: claude("Write", { file_path: "src/clean.txt" }),
    out: "",
  });
  expectClean(dir, "--local in the repository with a local folder");
  const clash = spawnSync(
    process.execPath,
    [BIN, "hook", "edit", "--harness", "omp", "--local", "--config", "x.json"],
    { cwd: dir, input: "{}", encoding: "utf8", env },
  );
  console.log(`## --local with --config\n${clash.stderr}exit ${String(clash.status)}`);
  if (clash.status !== 1 || !clash.stderr.includes("option '--local' cannot be used with")) {
    throw new DriveFailure("--local with --config: expected a usage error");
  }
  console.log("ok\n");

  const outside = makeTempDir();
  expectEdit({
    label: "--local outside a git work tree: silent, even for stdin that is no JSON",
    args: ["--harness", "omp", "--local"],
    dir: outside,
    env,
    stdin: "nope",
    out: "{}\n",
  });
  if (readdirSync(outside).join(",") !== OWNER_MARKER) {
    throw new DriveFailure("--local wrote outside git");
  }
  const bare = makeTempDir();
  writeFileSync(join(bare, "todo.txt"), "a TODO\n");
  initRepo(bare, [OWNER_MARKER]);
  git(["add", "-A"], bare);
  git(["commit", "-q", "-m", "base"], bare);
  expectEdit({
    label: "--local in a repository without a local folder: silent",
    args: ["--harness", "omp", "--local"],
    dir: bare,
    env,
    stdin: omp("edit", { path: "todo.txt" }),
    out: "{}\n",
  });
  expectClean(bare, "--local without a local folder");
}

/** `--local` in a work tree with tracked Aletha files: silent, where the hook without it reports. */
function driveLocalTracked(dir) {
  const env = { ...ENV, ALETHA_HOME: join(makeTempDir(), "home") };
  copyFileSync(join(FIXTURES, LOCAL_POLICY), join(dir, ".aletha/policy.json"));
  initRepo(dir, [OWNER_MARKER]);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "base"], dir);
  const stdin = omp("edit", { path: "src/todo.txt" });
  expectEdit({
    label: "tracked Aletha files, without --local: the edit row reports",
    args: ["--harness", "omp"],
    dir,
    env,
    stdin,
    out: `${JSON.stringify({ additionalContext: RED })}\n`,
  });
  expectEdit({
    label: "tracked Aletha files, with --local: silent, the project-level hook reports",
    args: ["--harness", "omp", "--local"],
    dir,
    env,
    stdin,
    out: "{}\n",
  });
  expectClean(dir, "--local in a work tree with tracked Aletha files");
}
