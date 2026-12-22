import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { EDIT_CODECS, EDIT_HEADER, editHook } from "./edit.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/hook");
const DIR = realpathSync(mkdtempSync(join(tmpdir(), "aletha-edit-codecs-")));
cpSync(join(FIXTURES, "edit"), DIR, { recursive: true });
afterAll(() => {
  rmSync(DIR, { recursive: true, force: true });
});

type Event = Record<string, unknown>;

/** The event as the harness's page documents it, with `fields` over it. */
const event = (harness: "cursor" | "codex", fields: Event = {}): Event => ({
  ...(JSON.parse(readFileSync(join(FIXTURES, `input/${harness}-edit.json`), "utf8")) as Event),
  ...fields,
});
const { cursor, codex } = EDIT_CODECS;
const patch = (...lines: string[]) => ({
  tool_input: { command: ["*** Begin Patch", ...lines, "*** End Patch", ""].join("\n") },
});

describe("the edit codecs of Cursor and Codex", () => {
  it("cursor: reads the edited files of a Write, against the event's cwd", () => {
    expect(cursor.parse(event("cursor"))).toEqual(["/workspace/src/todo.txt"]);
    const relative = { tool_input: { file_path: "a.ts" }, cwd: "/workspace/pkg" };
    expect(cursor.parse(event("cursor", relative))).toEqual(["/workspace/pkg/a.ts"]);
  });

  it("cursor: reads the edited files of no other tool and of no failed one", () => {
    for (const fields of [
      { tool_name: "Shell", tool_input: { command: "ls" } },
      { tool_name: "Read" },
      { tool_name: "MCP:files" },
      { hook_event_name: "postToolUseFailure", error_message: "no match" },
      { hook_event_name: "stop" },
    ]) {
      expect(cursor.parse(event("cursor", fields))).toEqual([]);
    }
  });

  it("codex: reads the edited files from the patch, against the session's cwd", () => {
    expect(codex.parse(event("codex"))).toEqual([
      "/workspace/src/todo.txt",
      "/workspace/src/new.txt",
    ]);
    const moved = patch("*** Update File: a.ts", "*** Move to: b/a.ts", "@@", "-x", "+*** not");
    expect(codex.parse(event("codex", { ...moved, cwd: "/w" }))).toEqual(["/w/a.ts", "/w/b/a.ts"]);
    expect(codex.parse(event("codex", patch("*** Delete File: a.ts")))).toEqual([]);
  });

  it("codex: reads the edited files of no other tool and of no failed patch", () => {
    for (const fields of [
      { tool_name: "Bash", tool_input: { command: "*** Update File: a.ts" } },
      { tool_name: "mcp__fs__write" },
      { tool_response: "apply_patch verification failed: Failed to find expected lines" },
      { tool_response: "Exit code: 1\nWall time: 0 seconds\nOutput:\n" },
      { tool_input: null },
    ]) {
      expect(codex.parse(event("codex", fields))).toEqual([]);
    }
  });

  it("answers with context in each harness's own shape, never with a block", async () => {
    const run = (harness: "cursor" | "codex", input: Event) =>
      editHook({ harness, stdin: JSON.stringify(input), cwd: DIR, budgetSeconds: 10 });
    const onCursor = (file: string) =>
      run("cursor", event("cursor", { cwd: DIR, tool_input: { file_path: file } }));
    const onCodex = (file: string) =>
      run("codex", event("codex", { cwd: DIR, ...patch(`*** Update File: ${file}`) }));
    const found = expect.stringMatching(
      new RegExp(`^${EDIT_HEADER}\\n[^]*src/todo.txt: a TODO`),
    ) as string;

    const fromCursor = await onCursor("src/todo.txt");
    expect(JSON.parse(fromCursor.stdout)).toEqual({ additional_context: found });
    const fromCodex = await onCodex("src/todo.txt");
    expect(JSON.parse(fromCodex.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: found },
    });
    expect(await onCursor("src/clean.txt")).toEqual({ stdout: "{}\n", stderr: "" });
    expect(await onCodex("src/clean.txt")).toEqual({ stdout: "", stderr: "" });
  });

  it("answers with context for nothing when Cursor names no file, and says so on stderr", async () => {
    const stdin = JSON.stringify(event("cursor", { tool_input: { contents: "x" } }));
    expect(await editHook({ harness: "cursor", stdin, cwd: DIR })).toEqual({
      stdout: "{}\n",
      stderr: "aletha hook edit: Cursor's Write event names no file_path; nothing run\n",
    });
  });
});
