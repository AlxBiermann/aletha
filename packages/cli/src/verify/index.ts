import { Command } from "commander";
import { TIMEOUT_HELP } from "./attach-endpoint.ts";
import { dbCommand } from "./db.ts";
import { collect } from "./drive-options.ts";
import { httpCommand } from "./http.ts";
import { mobileCommand } from "./mobile.ts";
import { ttyCommand } from "./tty.ts";
import { runWebAction } from "./web.ts";
import type { WebAction, WebOptions } from "./web.ts";

/** Each action of `drive web`: its arguments, what it does, and what `--name` names (if taken). */
const ACTIONS: readonly { action: WebAction; args: string; description: string; name?: string }[] =
  [
    {
      action: "open",
      args: "<url>",
      description: "open a headless Chromium session at an http(s) URL",
    },
    {
      action: "attach",
      args: "<endpoint>",
      description:
        "attach to a running Chromium-based app (Electron) at its --remote-debugging-port, e.g. http://127.0.0.1:9222",
    },
    {
      action: "click",
      args: "<target>",
      description: "click a snapshot ref, CSS selector or locator",
    },
    { action: "type", args: "<text>", description: "type text into the focused element" },
    { action: "fill", args: "<target> <text>", description: "fill text into an editable element" },
    { action: "press", args: "<key>", description: "press a key, e.g. Enter or ArrowLeft" },
    {
      action: "reload",
      args: "",
      description: "reload the page; its in-memory state starts again",
    },
    {
      action: "style",
      args: "<target> <property>",
      description: "print the computed value of one CSS property of one element, e.g. body color",
    },
    {
      action: "snapshot",
      args: "",
      description: "print the page's ARIA snapshot with element refs",
    },
    {
      action: "screenshot",
      args: "",
      description: "save a PNG of the page in the output directory",
      name: "file name without .png",
    },
    {
      action: "console",
      args: "[level]",
      description: "list console messages (error|warning|info|debug)",
    },
    { action: "close", args: "", description: "close the session and its browser" },
    {
      action: "video start",
      args: "",
      description: "start recording the page into a WebM video in the output directory",
      name: "file name without .webm",
    },
    {
      action: "video chapter",
      args: "<title>",
      description: "show a chapter card in the video and record its offset",
    },
    {
      action: "video stop",
      args: "",
      description: "stop the video and write its chapter file next to it",
    },
    {
      action: "trace start",
      args: "",
      description: "start a Playwright trace with screenshots and DOM snapshots",
      name: "file name without .zip",
    },
    {
      action: "trace stop",
      args: "",
      description: "stop the trace into one zip that `playwright show-trace` opens",
    },
    {
      action: "perf start",
      args: "",
      description: "start recording Chrome's performance trace of the page",
      name: "file name without .json",
    },
    {
      action: "perf stop",
      args: "",
      description:
        "stop the performance trace into one JSON file that Chrome DevTools' Performance panel loads",
    },
    {
      action: "metrics",
      args: "",
      description:
        "collect garbage, then print what the page holds, one counter per line: documents, frames, listeners, layout objects, nodes, resources, heap",
    },
  ];

/** The groups of two-word actions (`video start`): the parent command's description. */
const GROUPS: Record<string, string> = {
  video: "record a video of the session's page, with chapters",
  trace: "record a Playwright trace of the session",
  perf: "record Chrome's performance trace of the session's page",
};

/** The command an action hangs below: `web` itself, or its group (`web video`), made once. */
function parentOf(web: Command, action: WebAction): { parent: Command; name: string } {
  const [first = action, second] = action.split(" ");
  if (second === undefined) return { parent: web, name: first };
  const parent =
    web.commands.find((command) => command.name() === first) ??
    web.command(first).description(GROUPS[first] ?? "");
  return { parent, name: second };
}

/** Adds the subcommand of `spec.action` below `web`, with the options it takes. */
function addAction(web: Command, spec: (typeof ACTIONS)[number]): void {
  const { action, args, description } = spec;
  const { parent, name } = parentOf(web, action);
  const command = parent
    .command(args === "" ? name : `${name} ${args}`)
    .description(description)
    .option("--session <name>", "session name", "aletha")
    .option(
      "--out <dir>",
      "output directory (default: <git top level>/.aletha/.cache/drive/<session>)",
    );
  if (action === "open") {
    command.option("--allow-origin <origin>", "another origin the page may load from", collect, []);
  }
  if (action === "attach") command.option("--timeout <seconds>", TIMEOUT_HELP);
  if (spec.name !== undefined) command.option("--name <name>", spec.name);
  if (action === "metrics") {
    const help = "exit 1 when the counter is above the number, e.g. Nodes=1500 (repeatable)";
    command.option("--max <Name=number>", help, collect, []);
  }
  command.action(async (...params: unknown[]) => {
    const self = params.at(-1) as Command;
    const values = self.processedArgs.filter((value): value is string => typeof value === "string");
    const options = self.opts<WebOptions>();
    process.exitCode = await runWebAction(action, values, options, import.meta.dirname);
  });
}

/**
 * `aletha drive <driver> …`: one command per kind of app a skill can drive. Options are positional,
 * so those of `drive http close` and of a command `drive tty start` runs reach the right command.
 */
export function driveCommand(): Command {
  const drive = new Command("drive")
    .description(
      "drive an app as its users do: a page, an HTTP API with its database, a command line, an Android app",
    )
    .enablePositionalOptions();
  const web = drive
    .command("web")
    .description(
      "drive a web page in a headless Chromium session, or a running Chromium-based app, over Playwright CLI; options follow the action",
    );
  for (const spec of ACTIONS) addAction(web, spec);
  return drive
    .addCommand(httpCommand())
    .addCommand(dbCommand())
    .addCommand(ttyCommand(import.meta.dirname))
    .addCommand(mobileCommand());
}
