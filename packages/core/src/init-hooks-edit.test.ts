import { describe, expect, it } from "vitest";
import { planEditHook, planStopHook, planUserHook, stopHookWired } from "./index.ts";

const CLI = "npx aletha";
type JsonHarness = "claude" | "cursor" | "codex";

/** The entry per harness as its page documents it: event, matcher of the file-writing tools. */
const ENTRY: Record<JsonHarness, { readonly event: string; readonly entry: object }> = {
  claude: {
    event: "PostToolUse",
    entry: {
      matcher: "Write|Edit|MultiEdit|NotebookEdit",
      hooks: [{ type: "command", command: `${CLI} hook edit --harness claude`, timeout: 30 }],
    },
  },
  cursor: {
    event: "postToolUse",
    entry: { command: `${CLI} hook edit --harness cursor`, timeout: 30, matcher: "Write" },
  },
  codex: {
    event: "PostToolUse",
    entry: {
      matcher: "^apply_patch$",
      hooks: [{ type: "command", command: `${CLI} hook edit --harness codex`, timeout: 30 }],
    },
  },
};
const HARNESSES = Object.keys(ENTRY) as JsonHarness[];

interface HookFile {
  version?: number;
  hooks: Record<string, unknown[]>;
}

/** Both hooks of `harness` planned into `existing`, as `aletha init` plans them. */
function both(harness: JsonHarness, existing: string | null, cli = CLI): string {
  const stop = planStopHook({ harness, cli, existing });
  const edit = planEditHook({ harness, cli, existing: stop.content });
  expect(edit.path).toBe(stop.path);
  return edit.content;
}

describe("planEditHook next to the stop hook", () => {
  it.each(HARNESSES)("plans the edit hook of %s next to its stop entry", (harness) => {
    const { event, entry } = ENTRY[harness];
    const content = both(harness, null);
    const file = JSON.parse(content) as HookFile;
    expect(file.hooks[event]).toEqual([entry]);
    expect(stopHookWired(harness, content)).toBe(true);
    expect(file.version).toBe(harness === "cursor" ? 1 : undefined);
    expect(both(harness, content)).toBe(content);
    // Alone it is a whole file too, with the version Cursor requires.
    const alone = JSON.parse(planEditHook({ harness, cli: CLI, existing: null }).content) as object;
    expect(alone).toEqual({
      ...(harness === "cursor" ? { version: 1 } : {}),
      hooks: { [event]: [entry] },
    });
  });

  it.each(HARNESSES)("plans the edit hook of %s after foreign entries, which stay", (harness) => {
    const { event, entry } = ENTRY[harness];
    const foreign = harness === "cursor" ? { command: "own" } : { hooks: [{ command: "own" }] };
    const other = { [event]: [foreign], sessionEnd: [foreign] };
    const file = JSON.parse(both(harness, JSON.stringify({ own: 1, hooks: other }))) as HookFile;
    expect(file).toMatchObject({ own: 1, hooks: { sessionEnd: [foreign] } });
    expect(file.hooks[event]).toEqual([foreign, entry]);
  });

  it.each(HARNESSES)("plans the edit hook of %s again with another CLI line, once", (harness) => {
    const { event, entry } = ENTRY[harness];
    const moved = JSON.parse(both(harness, both(harness, null, "old aletha"))) as HookFile;
    expect(moved.hooks[event]).toEqual([entry]);
  });
});

describe("planUserHook: the edit entry of Cursor and Codex", () => {
  const user = (harness: "cursor" | "codex") =>
    JSON.parse(
      planUserHook({ harness, cli: CLI, path: "/home/me/hooks.json", existing: null }),
    ) as unknown;
  const command = (hook: string, harness: string) =>
    `${CLI} hook ${hook} --harness ${harness} --local`;

  it("plans the edit hook in the user-level file too, Cursor's from the workspace root", () => {
    expect(user("codex")).toEqual({
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: command("stop", "codex"), timeout: 180 }] }],
        PostToolUse: [
          {
            matcher: "^apply_patch$",
            hooks: [{ type: "command", command: command("edit", "codex"), timeout: 30 }],
          },
        ],
      },
    });
    const from = 'cd "$CURSOR_PROJECT_DIR" && ';
    expect(user("cursor")).toEqual({
      version: 1,
      hooks: {
        stop: [{ command: `${from}${command("stop", "cursor")}`, timeout: 180 }],
        postToolUse: [
          { command: `${from}${command("edit", "cursor")}`, timeout: 30, matcher: "Write" },
        ],
      },
    });
  });
});
