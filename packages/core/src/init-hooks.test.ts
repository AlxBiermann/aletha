import { describe, expect, it } from "vitest";
import {
  EDIT_HOOK_HARNESSES,
  InitHookError,
  STOP_HOOK_HARNESSES,
  hasEditHook,
  planEditHook,
  planStopHook,
  planUserHook,
  stopHookPath,
  stopHookWired,
  userHookCommands,
} from "./index.ts";
import type { StopHookHarness } from "./index.ts";

const CLI = "npx aletha";
/** `DEFAULT_BUDGET_SECONDS` (120) plus 60. */
const TIMEOUT = 180;

type JsonHarness = Exclude<StopHookHarness, "omp">;

function plan(harness: StopHookHarness, existing: string | null, cli = CLI): string {
  return planStopHook({ harness, cli, existing }).content;
}

function issuesOf(harness: StopHookHarness, existing: string | null, cli = CLI): readonly string[] {
  try {
    planStopHook({ harness, cli, existing });
  } catch (error) {
    if (error instanceof InitHookError) return error.issues;
    throw error;
  }
  throw new Error("expected planStopHook to throw");
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** One JSON harness: its file, its stop list's key, and how a command sits in that list. */
interface Shape {
  readonly path: string;
  readonly event: string;
  /** The stop-list item for `command`, with a timeout unless `timeout` is null. */
  readonly item: (command: string, timeout?: number | null) => object;
  /** The file with only that harness's Aletha entries. */
  readonly fresh: (command: string) => object;
  /** The hook lists besides the stop list that the planner adds with `CLI`, by event. */
  readonly rest: object;
}

function handler(command: string, timeout: number | null, typed: boolean): object {
  return {
    ...(typed ? { type: "command" } : {}),
    command,
    ...(timeout === null ? {} : { timeout }),
  };
}

/** The `SessionStart` group `planStopHook` writes for Claude Code with `cli`. */
const startGroup = (cli = CLI, timeout = 30) => ({
  hooks: [{ type: "command", command: `${cli} hook start --harness claude`, timeout }],
});

function grouped(path: string, rest: object): Shape {
  const item = (command: string, timeout: number | null = TIMEOUT) => ({
    hooks: [handler(command, timeout, true)],
  });
  const fresh = (command: string) => ({ hooks: { Stop: [item(command)], ...rest } });
  return { path, event: "Stop", item, fresh, rest };
}

const cursorItem = (command: string, timeout: number | null = TIMEOUT) =>
  handler(command, timeout, false);

const SHAPES: Readonly<Record<JsonHarness, Shape>> = {
  claude: grouped(".claude/settings.json", { SessionStart: [startGroup()] }),
  codex: grouped(".codex/hooks.json", {}),
  cursor: {
    path: ".cursor/hooks.json",
    event: "stop",
    item: cursorItem,
    fresh: (command) => ({ version: 1, hooks: { stop: [cursorItem(command)] } }),
    rest: {},
  },
};

const JSON_HARNESSES = ["claude", "codex", "cursor"] as const;

describe("STOP_HOOK_HARNESSES", () => {
  it("names the four harnesses hook stop speaks to", () => {
    expect(STOP_HOOK_HARNESSES).toEqual(["claude", "omp", "cursor", "codex"]);
  });
});

describe.each(JSON_HARNESSES)("planStopHook: %s", (harness) => {
  const shape = SHAPES[harness];
  const command = `${CLI} hook stop --harness ${harness}`;
  const foreign = shape.item("./scripts/notify.sh", null);
  /** A file whose stop list is `list`, with the planner's other entries already there. */
  const withList = (list: object[]) =>
    json({ version: 1, hooks: { [shape.event]: list, ...shape.rest } });

  it("new file: only the Aletha entry, two-space JSON with a final newline", () => {
    expect(planStopHook({ harness, cli: CLI, existing: null })).toEqual({
      path: shape.path,
      content: json(shape.fresh(command)),
    });
  });

  it("same entry: the file comes back byte for byte, whatever its layout", () => {
    const first = plan(harness, null);
    expect(plan(harness, first)).toBe(first);
    const compact = JSON.stringify({ other: [1.5, "x"], ...shape.fresh(command) });
    expect(plan(harness, compact)).toBe(compact);
    const tabbed = `${JSON.stringify(shape.fresh(command), null, "\t")}\r\n\r\n`;
    expect(plan(harness, tabbed)).toBe(tabbed);
  });

  it("other command line: only the command and the timeout of that entry are replaced", () => {
    const old = shape.item(`pnpm exec aletha hook stop --harness ${harness}`, 30);
    const kept = { statusMessage: "Gate", loop_limit: 9 };
    const [first] = Object.values(old) as unknown[];
    // The earlier entry carries keys of its own: on the handler, and where grouped on the group.
    const earlier = Array.isArray(first)
      ? { matcher: "", hooks: [{ ...(first[0] as object), ...kept }] }
      : { ...old, ...kept };
    const existing = json({
      hooks: { [shape.event]: [foreign, earlier], ...shape.rest },
      version: 1,
    });
    const expected = existing
      .replace(`pnpm exec aletha hook stop --harness ${harness}`, command)
      .replace('"timeout": 30', `"timeout": ${String(TIMEOUT)}`);
    expect(expected).not.toBe(existing);
    expect(plan(harness, existing)).toBe(expected);
    expect(plan(harness, expected)).toBe(expected);
  });

  it("an earlier entry without a timeout gets one, after its other keys", () => {
    const planned = plan(harness, withList([shape.item(command, null)]));
    expect(planned).toBe(withList([shape.item(command)]));
  });

  it("a larger timeout set by hand stays, with the same and with another command line", () => {
    const raised = withList([shape.item(command, 600)]);
    expect(plan(harness, raised)).toBe(raised);
    const earlier = withList([shape.item(`yarn aletha hook stop --harness ${harness}`, 600)]);
    expect(plan(harness, earlier)).toBe(raised);
  });

  it("several earlier entries are all set and none is added", () => {
    const old = (cli: string) => shape.item(`${cli} hook stop --harness ${harness}`, 30);
    const planned = plan(harness, withList([old("yarn aletha"), foreign, old("bunx aletha")]));
    expect(planned).toBe(withList([shape.item(command), foreign, shape.item(command)]));
  });

  it("foreign hooks: every key, group and hook stays in its order, ours goes last", () => {
    const existing = {
      zeta: { nested: [1, 2, { deep: null }] },
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./guard.sh" }] }],
        [shape.event]: [foreign, "not an object", { hooks: "not a list" }],
        afterFileEdit: [{ command: "./format.sh" }],
      },
      alpha: true,
      version: 7,
    };
    const expected = structuredClone(existing);
    (expected.hooks[shape.event] as unknown[]).push(shape.item(command));
    Object.assign(expected.hooks, shape.rest);
    const planned = plan(harness, JSON.stringify(existing));
    expect(planned).toBe(json(expected));
    expect(plan(harness, planned)).toBe(planned);
  });

  it("a stop hook that calls something else stays and ours is added after it", () => {
    const stopScript = shape.item(`node tools/hooks/stop.mjs --harness ${harness}`, 180);
    expect(plan(harness, withList([stopScript]))).toBe(withList([stopScript, shape.item(command)]));
  });

  it("a file without hooks, or without a stop list, gets them after its other keys", () => {
    const fresh = shape.fresh(command) as { hooks: object };
    expect(plan(harness, '{"version":1,"model":"x"}')).toBe(
      json({ version: 1, model: "x", hooks: fresh.hooks }),
    );
    expect(plan(harness, '{"version":1,"hooks":{"other":[]}}')).toBe(
      json({ version: 1, hooks: { other: [], ...fresh.hooks } }),
    );
  });

  it.each([
    ["text that is no JSON", "{ nope", "is not valid JSON ("],
    ["JSON with a comment", '{\n  // mine\n  "hooks": {}\n}\n', "is not valid JSON ("],
    ["an empty file", "", "is not valid JSON ("],
    ["an array", "[]", "holds an array, not a JSON object; "],
    ["null", "null", "holds null, not a JSON object; "],
    ["a string", '"x"', "holds a string, not a JSON object; "],
    ["hooks as a list", '{"hooks":[]}', '"hooks" is an array, not an object; '],
    ["hooks as null", '{"hooks":null}', '"hooks" is null, not an object; '],
    [
      "a stop list that is an object",
      `{"hooks":{"${shape.event}":{}}}`,
      `"hooks.${shape.event}" is an object, not a list; `,
    ],
    [
      "a stop list that is a string",
      `{"hooks":{"${shape.event}":"x"}}`,
      `"hooks.${shape.event}" is a string, not a list; `,
    ],
  ])("refuses %s, naming the file and the fix", (_name, existing, problem) => {
    const issues = issuesOf(harness, existing);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.startsWith(`${shape.path}: ${problem}`)).toBe(true);
    expect(issues[0]).toMatch(/, then run again$/);
  });
});

describe("planStopHook: cursor", () => {
  it("adds the required version to a file that has none, and then changes nothing", () => {
    const command = `${CLI} hook stop --harness cursor`;
    const existing = json({ hooks: { stop: [cursorItem(command)] } });
    const planned = plan("cursor", existing);
    expect(planned).toBe(json({ hooks: { stop: [cursorItem(command)] }, version: 1 }));
    expect(plan("cursor", planned)).toBe(planned);
  });

  it("keeps a version other than 1", () => {
    expect(JSON.parse(plan("cursor", '{"version":2}'))).toMatchObject({ version: 2 });
  });
});

describe("planStopHook: the session-start hook of claude", () => {
  const stopGroup = SHAPES.claude.item(`${CLI} hook stop --harness claude`);

  it("new file: a SessionStart group without a matcher, after the Stop list", () => {
    expect(plan("claude", null)).toBe(
      json({ hooks: { Stop: [stopGroup], SessionStart: [startGroup()] } }),
    );
  });

  it("existing file: the group goes after the SessionStart groups there, every other key stays", () => {
    const setup = { matcher: "startup", hooks: [{ type: "command", command: "./setup.sh" }] };
    const settings = (start: object[]) =>
      json({
        permissions: { allow: ["Bash(npm test)"] },
        hooks: { SessionStart: start, PreToolUse: [{ matcher: "Bash", hooks: [] }] },
        model: "x",
      });
    const planned = plan("claude", settings([setup]));
    const expected = JSON.parse(settings([setup, startGroup()])) as { hooks: object };
    Object.assign(expected.hooks, { Stop: [stopGroup] });
    expect(planned).toBe(json(expected));
    expect(plan("claude", planned)).toBe(planned);
  });

  it("a file that has the entry comes back byte for byte, a larger timeout set by hand too", () => {
    const compact = JSON.stringify({
      hooks: { SessionStart: [startGroup(CLI, 90)], Stop: [stopGroup] },
    });
    expect(plan("claude", compact)).toBe(compact);
  });

  it("an earlier entry gets the new command line and the timeout; its matcher and keys stay", () => {
    const earlier = (cli: string, timeout: number) => ({
      matcher: "startup|resume",
      hooks: [{ ...startGroup(cli, timeout).hooks[0], statusMessage: "Recording" }],
    });
    const file = (cli: string, timeout: number) =>
      json({ hooks: { Stop: [stopGroup], SessionStart: [earlier(cli, timeout)] } });
    expect(plan("claude", file("pnpm exec aletha", 5))).toBe(file(CLI, 30));
    const rerun = plan("claude", plan("claude", null), "pnpm exec aletha");
    expect(rerun).toContain('"pnpm exec aletha hook start --harness claude"');
    expect(rerun).not.toContain("npx aletha");
  });

  it.each([
    ["an object", "{}"],
    ["a string", '"x"'],
  ])("refuses a SessionStart that is %s, naming the file and the fix", (name, list) => {
    expect(issuesOf("claude", `{"hooks":{"SessionStart":${list}}}`)).toEqual([
      `.claude/settings.json: "hooks.SessionStart" is ${name}, not a list; make it a list of hooks, then run again`,
    ]);
  });

  it("cursor and codex get no start entry", () => {
    for (const harness of ["cursor", "codex"] as const) {
      expect(plan(harness, null)).not.toContain("hook start");
      expect(plan(harness, '{"hooks":{"SessionStart":{}}}')).not.toContain("hook start");
    }
  });
});

describe("planStopHook: the session-start handlers of omp", () => {
  it.each([true, false])(
    "withEdit %s: session_start and session_switch run the start command with the session id",
    (withEdit) => {
      const { content } = planStopHook({ harness: "omp", cli: CLI, existing: null, withEdit });
      expect(content).toContain('\nconst START_COMMAND = "npx aletha hook start --harness omp";\n');
      expect(content).toContain("\nconst START_TIMEOUT_MS = 30000;\n");
      const handlers = content.slice(content.indexOf("const recordStart"));
      expect(handlers).toContain("spawnSync(START_COMMAND, {");
      expect(handlers).toContain("cwd: ctx.cwd,");
      expect(handlers).toContain(
        "input: JSON.stringify({ session_id: ctx.sessionManager.getSessionId() }),",
      );
      expect(handlers).toContain("timeout: START_TIMEOUT_MS,");
      expect(handlers).toContain('pi.on("session_start", (_event, ctx) => {');
      expect(handlers).toContain('pi.on("session_switch", (_event, ctx) => {');
    },
  );
});

describe("planStopHook: omp", () => {
  const command = `${CLI} hook stop --harness omp`;

  it("new file: the extension module with the command line and the gate's limit", () => {
    const { path, content } = planStopHook({ harness: "omp", cli: CLI, existing: null });
    expect(path).toBe(".omp/hooks/pre/aletha.ts");
    expect(content).toContain(`\nconst STOP_COMMAND = ${JSON.stringify(command)};\n`);
    expect(content).toContain("\nconst TIMEOUT_MS = 180000;\n");
    expect(content).toContain('pi.on("session_stop", (event, ctx) => {');
    expect(content).toContain("stop_hook_active: event.stop_hook_active,");
    expect(content).toContain("session_id: ctx.sessionManager.getSessionId(),");
    expect(content).toContain("session_file: ctx.sessionManager.getSessionFile(),");
    expect(content).toContain("return { continue: true, additionalContext: verdict.reason };");
    expect(content).not.toContain("tools/");
    expect(content).not.toContain("tool_call");
    expect(content.endsWith("}\n")).toBe(true);
  });

  it("withEdit false: the module without the edit hook's constants, parser and handler", () => {
    const { content } = planStopHook({ harness: "omp", cli: CLI, existing: null, withEdit: false });
    expect(content).toContain(`\nconst STOP_COMMAND = ${JSON.stringify(command)};\n`);
    expect(content).toContain('pi.on("session_stop", (event, ctx) => {');
    expect(content).not.toMatch(/EDIT_|parseContext|tool_result|hook edit/);
    expect(content.endsWith("  });\n}\n")).toBe(true);
    expect(planStopHook({ harness: "omp", cli: CLI, existing: null, withEdit: true }).content).toBe(
      planStopHook({ harness: "omp", cli: CLI, existing: null }).content,
    );
  });

  it("same entry: planning over its own text changes nothing", () => {
    const first = plan("omp", null);
    expect(plan("omp", first)).toBe(first);
  });

  it("other command line, or any other content: the module is written whole", () => {
    const fresh = plan("omp", null);
    expect(plan("omp", plan("omp", null, "pnpm exec aletha"))).toBe(fresh);
    expect(plan("omp", "export default function other() {}\n")).toBe(fresh);
    expect(plan("omp", "{ not a module")).toBe(fresh);
  });

  it("writes a command line with quotes and backslashes as one string literal", () => {
    const cli = 'node "C:\\tools\\aletha.mjs"';
    const literal = /^const STOP_COMMAND = (.+);$/m.exec(plan("omp", null, cli))?.[1] ?? "";
    expect(JSON.parse(literal)).toBe(`${cli} hook stop --harness omp`);
  });
});

describe("planStopHook: the CLI command line", () => {
  it.each(STOP_HOOK_HARNESSES)("%s: refuses a blank or multi-line cli, naming the file", (name) => {
    const path = name === "omp" ? ".omp/hooks/pre/aletha.ts" : SHAPES[name].path;
    for (const cli of ["", "  \t\n", "npx aletha\nrm -rf x", "npx\raletha"]) {
      const issues = issuesOf(name, null, cli);
      expect(issues).toHaveLength(1);
      expect(issues[0]?.startsWith(`${path}: the CLI command line ${JSON.stringify(cli)} `)).toBe(
        true,
      );
      expect(issues[0]).toContain("; pass the one line that runs the CLI");
    }
  });

  it("refuses the cli before it reads an existing file", () => {
    expect(issuesOf("claude", "{ nope", "")[0]).toContain("the CLI command line");
  });

  it("uses the cli without the blanks around it", () => {
    expect(plan("cursor", null, "  npx aletha \t")).toBe(plan("cursor", null));
    expect(plan("omp", null, " npx aletha ")).toBe(plan("omp", null));
  });

  it.each(["constructor", "__proto__", "vim", ""])("refuses the unknown harness %j", (name) => {
    const issues = issuesOf(name as StopHookHarness, null);
    expect(issues).toEqual([
      `harness: ${JSON.stringify(name)} is not a harness a stop hook is planned for; pass one of claude, omp, cursor, codex`,
    ]);
  });

  it("puts the error's issues into its message and names itself", () => {
    const error = (() => {
      try {
        planStopHook({ harness: "codex", cli: CLI, existing: "[]" });
      } catch (caught) {
        return caught;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(InitHookError);
    expect((error as InitHookError).name).toBe("InitHookError");
    expect((error as InitHookError).message).toBe((error as InitHookError).issues.join("\n"));
  });
});

describe("stopHookPath", () => {
  it.each(STOP_HOOK_HARNESSES)("%s: the file planStopHook writes", (harness) => {
    expect(stopHookPath(harness)).toBe(planStopHook({ harness, cli: CLI, existing: null }).path);
  });
});

describe.each(JSON_HARNESSES)("stopHookWired: %s", (harness) => {
  const shape = SHAPES[harness];
  const command = `${CLI} hook stop --harness ${harness}`;

  it("is true for what planStopHook writes, new or merged, whatever the CLI and the timeout", () => {
    expect(stopHookWired(harness, plan(harness, null))).toBe(true);
    expect(stopHookWired(harness, plan(harness, null, 'node "C:\\tools\\aletha.mjs"'))).toBe(true);
    const foreign = { model: "x", hooks: { [shape.event]: [shape.item("./notify.sh", null)] } };
    expect(stopHookWired(harness, plan(harness, json(foreign)))).toBe(true);
    const short = { version: 1, hooks: { [shape.event]: [shape.item(command, 5)] } };
    expect(stopHookWired(harness, JSON.stringify(short))).toBe(true);
  });

  it("is false for a stop hook that runs another command", () => {
    const commands = [
      `node "$CLAUDE_PROJECT_DIR/tools/hooks/stop.mjs" --harness ${harness}`,
      `${command} --verbose`,
      `${command}x`,
      `${CLI} hook stop`,
      `${CLI} hookstop --harness ${harness}`,
    ];
    for (const other of commands) {
      expect(stopHookWired(harness, json(shape.fresh(other)))).toBe(false);
    }
  });

  it("is false for the command of another harness", () => {
    const other = harness === "cursor" ? "claude" : "cursor";
    const fresh = shape.fresh(`${CLI} hook stop --harness ${other}`);
    expect(stopHookWired(harness, json(fresh))).toBe(false);
  });

  it("is false for the command outside the stop list", () => {
    const elsewhere = { version: 1, hooks: { PreToolUse: [shape.item(command)] } };
    expect(stopHookWired(harness, json(elsewhere))).toBe(false);
    const top = { version: 1, [shape.event]: [shape.item(command)], hooks: {} };
    expect(stopHookWired(harness, json(top))).toBe(false);
    const noCommand = { version: 1, hooks: { [shape.event]: [{ note: command }, command] } };
    expect(stopHookWired(harness, json(noCommand))).toBe(false);
  });

  it("is false, without throwing, for text that is no JSON object or has another shape", () => {
    const wired = plan(harness, null);
    const texts = ["", "{ nope", `// note\n${wired}`, "null", "[]", '"text"', "7", `[${wired}]`];
    const shapes = [
      {},
      { version: 1, hooks: null },
      { version: 1, hooks: [] },
      { version: 1, hooks: {} },
      { version: 1, hooks: { [shape.event]: null } },
      { version: 1, hooks: { [shape.event]: { command } } },
      { version: 1, hooks: { [shape.event]: [null, 7, [], { hooks: "x" }, { command: 7 }] } },
    ];
    for (const text of [...texts, ...shapes.map(json)]) {
      expect(stopHookWired(harness, text)).toBe(false);
    }
  });
});

describe("stopHookWired: the harnesses' own layouts", () => {
  it("claude and codex: a handler directly in the stop list, outside a group, is not wired", () => {
    for (const harness of ["claude", "codex"] as const) {
      const command = `${CLI} hook stop --harness ${harness}`;
      const flat = { hooks: { Stop: [{ type: "command", command }] } };
      expect(stopHookWired(harness, json(flat))).toBe(false);
    }
  });

  it("cursor: a file without the version planStopHook would add is not wired", () => {
    const command = `${CLI} hook stop --harness cursor`;
    const unversioned = json({ hooks: { stop: [cursorItem(command)] } });
    expect(stopHookWired("cursor", unversioned)).toBe(false);
    expect(stopHookWired("cursor", plan("cursor", unversioned))).toBe(true);
    const other = json({ version: 2, hooks: { stop: [cursorItem(command)] } });
    expect(stopHookWired("cursor", other)).toBe(true);
  });

  it("cursor: the key of Claude Code's stop list is not its own", () => {
    const command = `${CLI} hook stop --harness cursor`;
    const capital = { version: 1, hooks: { Stop: [cursorItem(command)] } };
    expect(stopHookWired("cursor", json(capital))).toBe(false);
  });
});

describe("stopHookWired: omp", () => {
  const planned = plan("omp", null);
  const line = `const STOP_COMMAND = ${JSON.stringify(`${CLI} hook stop --harness omp`)};`;

  it("is true for the module planStopHook writes, also with CRLF and another CLI", () => {
    expect(planned).toContain(`\n${line}\n`);
    expect(stopHookWired("omp", planned)).toBe(true);
    expect(stopHookWired("omp", planned.replaceAll("\n", "\r\n"))).toBe(true);
    expect(stopHookWired("omp", plan("omp", null, 'node "C:\\tools\\aletha.mjs"'))).toBe(true);
  });

  it("is true when the CLI holds a Unicode line separator, which the planner accepts", () => {
    for (const cli of ["npx\u2028aletha", "npx\u2029aletha"]) {
      expect(stopHookWired("omp", plan("omp", null, cli))).toBe(true);
    }
  });

  it("reads the first STOP_COMMAND line only", () => {
    const other = 'const STOP_COMMAND = "node tools/hooks/stop.mjs --harness omp";';
    expect(stopHookWired("omp", `${other}\n${planned}`)).toBe(false);
    expect(stopHookWired("omp", `${planned}${other}\n`)).toBe(true);
  });

  it.each([
    ["another command", 'const STOP_COMMAND = "node tools/hooks/stop.mjs --harness omp";'],
    ["another harness's command", 'const STOP_COMMAND = "npx aletha hook stop --harness claude";'],
    ["a commented line", `// ${line}`],
    ["an indented line", `  ${line}`],
    ["another name", line.replace("STOP_COMMAND", "COMMAND")],
    ["no JSON string", 'const STOP_COMMAND = "npx aletha\\q hook stop --harness omp";'],
    ["a template string", "const STOP_COMMAND = `npx aletha hook stop --harness omp`;"],
    ["text after the command", 'const STOP_COMMAND = "npx aletha hook stop --harness omp --dry";'],
  ])("is false for %s", (_name, replacement) => {
    expect(stopHookWired("omp", planned.replace(line, replacement))).toBe(false);
  });

  it("is false, without throwing, for text that is no such module", () => {
    for (const text of ["", "{}", "export default function other() {}\n", plan("claude", null)]) {
      expect(stopHookWired("omp", text)).toBe(false);
    }
  });
});

/** The `PostToolUse` group `planEditHook` writes for Claude Code with `cli`. */
const editGroup = (cli = CLI) => ({
  matcher: "Write|Edit|MultiEdit|NotebookEdit",
  hooks: [{ type: "command", command: `${cli} hook edit --harness claude`, timeout: 30 }],
});

function editPlan(harness: "claude" | "omp", existing: string | null, cli = CLI): string {
  return planEditHook({ harness, cli, existing }).content;
}

function editIssues(existing: string | null, harness = "claude", cli = CLI): readonly string[] {
  try {
    planEditHook({ harness: harness as "claude", cli, existing });
  } catch (error) {
    if (error instanceof InitHookError) return error.issues;
    throw error;
  }
  throw new Error("expected planEditHook to throw");
}

describe("planEditHook: the edit hook of claude", () => {
  it("new file: only the PostToolUse group, two-space JSON with a final newline", () => {
    const { path, content } = planEditHook({ harness: "claude", cli: CLI, existing: null });
    expect(path).toBe(".claude/settings.json");
    expect(content).toBe(json({ hooks: { PostToolUse: [editGroup()] } }));
  });

  it("on the stop hook's file: the group goes next to the Stop list, which stays as it is", () => {
    const stop = plan("claude", null);
    const hooksOf = (text: string) =>
      (JSON.parse(text) as { hooks: Record<string, unknown> }).hooks;
    expect(hooksOf(editPlan("claude", stop))).toEqual({
      ...hooksOf(stop),
      PostToolUse: [editGroup()],
    });
    expect(stopHookWired("claude", editPlan("claude", stop))).toBe(true);
  });

  it("merges into existing hooks: every key and group stays in its order, ours goes last", () => {
    const lint = {
      matcher: "Edit",
      hooks: [{ type: "command", command: "npm run lint", timeout: 5 }],
    };
    const existing = json({
      permissions: { allow: ["Bash(npm run lint)"] },
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }], PostToolUse: [lint] },
      model: "x",
    });
    expect(editPlan("claude", existing)).toBe(
      json({
        permissions: { allow: ["Bash(npm run lint)"] },
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }], PostToolUse: [lint, editGroup()] },
        model: "x",
      }),
    );
  });

  it("an entry already present: the same command comes back byte for byte, no second group", () => {
    const own = editPlan("claude", null);
    expect(editPlan("claude", own)).toBe(own);
    const byHand =
      '{"hooks":{"PostToolUse":[{"matcher":"Write","hooks":[{"type":"command","command":"npx aletha hook edit --harness claude","timeout":9}]}]}}';
    expect(editPlan("claude", byHand)).toBe(byHand);
  });

  it("an entry with another CLI line gets the current one, as the stop hook does; matcher and timeout stay", () => {
    const byHand = json({
      hooks: {
        PostToolUse: [
          {
            matcher: "Write",
            hooks: [
              {
                type: "command",
                command: "pnpm exec aletha hook edit --harness claude",
                timeout: 9,
              },
            ],
          },
        ],
      },
    });
    const updated = json({
      hooks: {
        PostToolUse: [
          {
            matcher: "Write",
            hooks: [{ type: "command", command: `${CLI} hook edit --harness claude`, timeout: 9 }],
          },
        ],
      },
    });
    expect(editPlan("claude", byHand)).toBe(updated);
    const rerun = editPlan(
      "claude",
      plan("claude", editPlan("claude", plan("claude", null)), "pnpm exec aletha"),
      "pnpm exec aletha",
    );
    expect(rerun).toContain('"pnpm exec aletha hook stop --harness claude"');
    expect(rerun).toContain('"pnpm exec aletha hook edit --harness claude"');
    expect(rerun).not.toContain("npx aletha");
  });

  it("refuses a file that does not parse, or hooks of another shape, naming the file", () => {
    expect(editIssues("{ // comment\n}")).toEqual([
      expect.stringMatching(
        /^\.claude\/settings\.json: is not valid JSON \(.*\); correct it by hand/,
      ),
    ]);
    expect(editIssues("[]")).toEqual([
      ".claude/settings.json: holds an array, not a JSON object; make it an object such as {} or delete it, then run again",
    ]);
    expect(editIssues('{"hooks":{"PostToolUse":{}}}')).toEqual([
      '.claude/settings.json: "hooks.PostToolUse" is an object, not a list; make it a list of hooks, then run again',
    ]);
  });
});

describe("planEditHook: the edit hook of each harness", () => {
  it("plans for claude and omp only; cursor and codex get no edit hook", () => {
    expect(EDIT_HOOK_HARNESSES).toEqual(["claude", "omp"]);
    expect(STOP_HOOK_HARNESSES.filter(hasEditHook)).toEqual(["claude", "omp"]);
    for (const harness of ["cursor", "codex"]) {
      expect(editIssues(null, harness)).toEqual([
        `harness: "${harness}" is not a harness an edit hook is planned for; pass one of claude, omp`,
      ]);
    }
  });

  it("omp: the module planStopHook writes, with a tool_result handler for edit and write", () => {
    const { path, content } = planEditHook({ harness: "omp", cli: CLI, existing: null });
    expect(path).toBe(stopHookPath("omp"));
    expect(content).toBe(plan("omp", null));
    expect(content).toContain('\nconst EDIT_COMMAND = "npx aletha hook edit --harness omp";\n');
    expect(content).toContain("\nconst EDIT_TIMEOUT_MS = 30000;\n");
    expect(content).toContain('\nconst EDIT_TOOLS = new Set(["edit", "write"]);\n');
    expect(content).toContain('pi.on("tool_result", (event, ctx) => {');
    expect(stopHookWired("omp", content)).toBe(true);
    expect(editPlan("omp", "export default function other() {}\n")).toBe(content);
  });

  it("omp: the edit hook's stdin carries the session's cwd", () => {
    const { content } = planEditHook({ harness: "omp", cli: CLI, existing: null });
    const handler = content.slice(content.indexOf('pi.on("tool_result"'));
    expect(handler).toMatch(
      /const input = \{[^}]*\n\s+cwd: ctx\.cwd,\n\s+\};\n\s+const result = spawnSync\(EDIT_COMMAND/,
    );
    expect(handler).toContain("input: JSON.stringify(input),");
  });

  it.each(EDIT_HOOK_HARNESSES)(
    "%s: refuses a blank or multi-line cli for the edit hook",
    (name) => {
      const path = stopHookPath(name);
      expect(editIssues(null, name, "npx aletha\nrm -rf x")).toEqual([
        `${path}: the CLI command line "npx aletha\\nrm -rf x" is blank or has more than one line; pass the one line that runs the CLI in this repo, such as "npx aletha"`,
      ]);
    },
  );
});

describe("planUserHook: the user-level hooks file of each harness", () => {
  const PATH = "/home/me/.config/hooks.json";
  const user = (harness: StopHookHarness, existing: string | null, cli = CLI): string =>
    planUserHook({ harness, cli, path: PATH, existing });
  const stop = (harness: StopHookHarness) => `${CLI} hook stop --harness ${harness} --local`;

  it("user-level: claude gets the stop and the edit entry with --local, and no start entry", () => {
    expect(JSON.parse(user("claude", null))).toEqual({
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: stop("claude"), timeout: TIMEOUT }] }],
        PostToolUse: [
          {
            matcher: "Write|Edit|MultiEdit|NotebookEdit",
            hooks: [
              {
                type: "command",
                command: `${CLI} hook edit --harness claude --local`,
                timeout: 30,
              },
            ],
          },
        ],
      },
    });
  });

  it("user-level: codex gets a stop group, cursor a versioned stop handler that changes into the workspace root first", () => {
    expect(JSON.parse(user("codex", null))).toEqual({
      hooks: { Stop: [{ hooks: [{ type: "command", command: stop("codex"), timeout: TIMEOUT }] }] },
    });
    expect(JSON.parse(user("cursor", null))).toEqual({
      version: 1,
      hooks: {
        stop: [{ command: `cd "$CURSOR_PROJECT_DIR" && ${stop("cursor")}`, timeout: TIMEOUT }],
      },
    });
  });

  it("user-level: omp gets the module with both commands ending in --local and no start handlers", () => {
    const module = user("omp", "anything");
    expect(module).toContain(`const STOP_COMMAND = ${JSON.stringify(stop("omp"))};`);
    expect(module).toContain(
      `const EDIT_COMMAND = ${JSON.stringify(`${CLI} hook edit --harness omp --local`)};`,
    );
    expect(module).not.toContain("START_COMMAND");
    expect(module).not.toContain("session_start");
    expect(module).toContain('pi.on("session_stop"');
    expect(module).toContain('pi.on("tool_result"');
  });

  it.each(STOP_HOOK_HARNESSES)(
    "user-level: %s: a second run on the written file changes nothing",
    (harness) => {
      const first = user(harness, null);
      expect(user(harness, first)).toBe(first);
    },
  );

  it("user-level: an existing file keeps its other keys and hooks; an entry without --local is not rewritten", () => {
    const project = `${CLI} hook stop --harness codex`;
    const existing = json({
      description: "mine",
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: project, timeout: TIMEOUT }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }],
      },
    });
    expect(JSON.parse(user("codex", existing))).toEqual({
      description: "mine",
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: project, timeout: TIMEOUT }] },
          { hooks: [{ type: "command", command: stop("codex"), timeout: TIMEOUT }] },
        ],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }],
      },
    });
  });

  it("user-level: an entry of an earlier run with another CLI line gets the new one, nothing is added", () => {
    const earlier = user("claude", null, "aletha");
    const moved = JSON.parse(user("claude", earlier)) as {
      hooks: { Stop: unknown[]; PostToolUse: unknown[] };
    };
    expect(moved.hooks.Stop).toEqual([
      { hooks: [{ type: "command", command: stop("claude"), timeout: TIMEOUT }] },
    ]);
    expect(moved.hooks.PostToolUse).toHaveLength(1);
  });

  it("user-level: a file that is no JSON object is refused, naming the user-level path", () => {
    let issues: readonly string[] = [];
    try {
      user("cursor", "[]");
    } catch (error) {
      if (!(error instanceof InitHookError)) throw error;
      issues = error.issues;
    }
    expect(issues).toEqual([
      `${PATH}: holds an array, not a JSON object; make it an object such as {} or delete it, then run again`,
    ]);
  });

  it("user-level: userHookCommands names what the file runs", () => {
    expect(userHookCommands("omp", ` ${CLI} `)).toEqual([
      stop("omp"),
      `${CLI} hook edit --harness omp --local`,
    ]);
    expect(userHookCommands("codex", CLI)).toEqual([stop("codex")]);
  });
});
