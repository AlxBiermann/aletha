import { Command } from "commander";
import { runWebAction } from "./web.ts";
import type { WebAction, WebOptions } from "./web.ts";

/** Each action of `drive web`: its arguments and what it does. */
const ACTIONS: readonly { action: WebAction; args: string; description: string }[] = [
  {
    action: "open",
    args: "<url>",
    description: "open a headless Chromium session at an http(s) URL",
  },
  {
    action: "click",
    args: "<target>",
    description: "click a snapshot ref, CSS selector or locator",
  },
  { action: "type", args: "<text>", description: "type text into the focused element" },
  { action: "fill", args: "<target> <text>", description: "fill text into an editable element" },
  { action: "press", args: "<key>", description: "press a key, e.g. Enter or ArrowLeft" },
  { action: "snapshot", args: "", description: "print the page's ARIA snapshot with element refs" },
  { action: "screenshot", args: "", description: "save a PNG of the page in the output directory" },
  {
    action: "console",
    args: "[level]",
    description: "list console messages (error|warning|info|debug)",
  },
  { action: "close", args: "", description: "close the session and its browser" },
];

const collect = (value: string, previous: string[]) => [...previous, value];

/** Adds the subcommand of `action` to `web`, with the options it takes. */
function addAction(web: Command, { action, args, description }: (typeof ACTIONS)[number]): void {
  const command = web
    .command(args === "" ? action : `${action} ${args}`)
    .description(description)
    .option("--session <name>", "session name", "trellis")
    .option(
      "--out <dir>",
      "output directory (default: <git top level>/.trellis/.cache/drive/<session>)",
    );
  if (action === "open") {
    command.option("--allow-origin <origin>", "another origin the page may load from", collect, []);
  }
  if (action === "screenshot") command.option("--name <name>", "file name without .png");
  command.action((...params: unknown[]) => {
    const self = params.at(-1) as Command;
    const values = self.processedArgs.filter((value): value is string => typeof value === "string");
    process.exitCode = runWebAction(action, values, self.opts<WebOptions>(), import.meta.dirname);
  });
}

/** `trellis drive web <action>`: drive a web page through Playwright CLI in its own session. */
export function driveCommand(): Command {
  const drive = new Command("drive").description("drive an app through a real browser (V-2)");
  const web = drive
    .command("web")
    .description(
      "drive a web page in a headless Chromium session over Playwright CLI; options follow the action",
    );
  for (const spec of ACTIONS) addAction(web, spec);
  return drive;
}
