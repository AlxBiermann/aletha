// Driver of features/hook-edit.md: `aletha hook edit`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BIN, DriveFailure, ENV, withFixtures } from "../scripts/drive.mjs";

export const fixtures = [
  "hook/edit/.aletha/gate.json",
  "hook/edit/src/clean.txt",
  "hook/edit/src/todo.txt",
];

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
 * fails the drive unless it exits 0 with stdout `out` and stderr `err` (default empty).
 */
function expectEdit({ label, args, dir, stdin, out, err = "" }) {
  const result = spawnSync(process.execPath, [BIN, "hook", "edit", ...args], {
    cwd: dir,
    input: stdin,
    encoding: "utf8",
    env: ENV,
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
}
