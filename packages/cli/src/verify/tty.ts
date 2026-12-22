import { TTY_KEY_NAMES, ttyKeyBytes, verifyCommandLine } from "@aletha/core";
import type { TtyEnded, TtyScreen } from "@aletha/core";
import { Command } from "commander";
import { timeoutSeconds } from "./attach-endpoint.ts";
import { runDrive, sessionDir, sessionOptions, wholeNumber } from "./drive-options.ts";
import type { DriveOptions } from "./drive-options.ts";
import { DriveError } from "./failure.ts";
import { callSession, closeSession } from "./tty-client.ts";
import type { TtyRequest, TtySession } from "./tty-client.ts";
import { startHolder } from "./tty-start.ts";

const COLS: [number, number] = [2, 500];
const ROWS: [number, number] = [1, 500];
const TIMEOUT_HELP = "seconds to wait, 1 to 600 (default: 30)";

const sessionOf = (options: DriveOptions): TtySession => ({
  name: options.session,
  out: sessionDir(options),
});

/** `text` as a regular expression, matched against the screen with `^` and `$` at each row. */
function pattern(text: string, option: string): RegExp {
  try {
    return new RegExp(text, "mu");
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new DriveError(`${option}: ${error.message}`);
  }
}

const code = ({ code: exit }: TtyEnded): string =>
  exit === null ? "without an exit code" : `with exit ${String(exit)}`;

/** Prints the visible screen: each row behind `|`, the empty ones at the end left out. */
function printScreen({ lines, cursor, cols, rows, alternate }: TtyScreen): void {
  const shown = [...lines];
  while (shown.at(-1) === "") shown.pop();
  for (const line of shown) console.log(`| ${line}`.trimEnd());
  const view = alternate ? ", full-screen view" : "";
  console.log(
    `cursor: row ${String(cursor.row)}, column ${String(cursor.column)} of ${String(cols)}x${String(rows)}${view}`,
  );
}

/** Sends text or a key; refused once the command has ended. */
async function input(options: DriveOptions, request: TtyRequest, shown: string): Promise<string[]> {
  const reply = await callSession(sessionOf(options), request);
  if (reply.ended) throw new DriveError(`${shown}: the command has ended ${code(reply.ended)}`);
  if (!reply.ok) throw new DriveError(`${shown}: the terminal refused it`);
  console.log(`ok: ${shown}`);
  return [];
}

interface StartOptions extends DriveOptions {
  cols: string;
  rows: string;
}

async function start(command: string[], options: StartOptions, cliDir: string): Promise<string[]> {
  const session = sessionOf(options);
  const cols = wholeNumber(options.cols, "--cols", COLS);
  const rows = wholeNumber(options.rows, "--rows", ROWS);
  if (await closeSession(session)) {
    console.log(`drive tty: closed stale session "${session.name}" before starting`);
  }
  await startHolder(session.out, { command, cols, rows }, cliDir);
  const [name = "", ...args] = command;
  const size = `${String(cols)}x${String(rows)}`;
  console.log(`started: ${verifyCommandLine(name, args)} (session ${session.name}, ${size})`);
  return [];
}

async function press(key: string, options: DriveOptions): Promise<string[]> {
  const bytes = ttyKeyBytes(key);
  if (bytes === null) throw new DriveError(`no key ${JSON.stringify(key)}; keys: ${TTY_KEY_NAMES}`);
  return input(options, { action: "key", ...bytes }, `press ${key}`);
}

async function wait(text: string, options: DriveOptions & { timeout?: string }): Promise<string[]> {
  pattern(text, "wait");
  const seconds = timeoutSeconds(options.timeout);
  const request = { action: "wait", pattern: text, ms: seconds * 1000 } as const;
  const reply = await callSession(sessionOf(options), request);
  if (reply.ok) {
    console.log(`ok: wait /${text}/`);
    return [];
  }
  if (reply.screen !== undefined) printScreen(reply.screen);
  const why = reply.ended
    ? `the command ended ${code(reply.ended)}`
    : `${String(seconds)} s went by`;
  return [`${why} and the screen above does not match /${text}/`];
}

/** Prints the screen, then judges what is on it. */
async function screen(options: DriveOptions & { expect?: string }): Promise<string[]> {
  const expected = options.expect === undefined ? null : pattern(options.expect, "--expect");
  const { screen: shown, ended } = await callSession(sessionOf(options), {
    action: "screen",
  });
  if (shown === undefined) throw new DriveError("the session gave no screen");
  printScreen(shown);
  if (ended) console.log(`ended: ${code(ended)}`);
  if (expected === null || expected.test(shown.lines.join("\n"))) return [];
  return [`the screen above does not match /${options.expect ?? ""}/`];
}

async function resize(cols: string, rows: string, options: DriveOptions): Promise<string[]> {
  const size = {
    cols: wholeNumber(cols, "the columns", COLS),
    rows: wholeNumber(rows, "the rows", ROWS),
  };
  const shown = `resize ${String(size.cols)} ${String(size.rows)}`;
  return input(options, { action: "resize", ...size }, shown);
}

/** Waits for the command to end and prints its exit code. */
async function exitCode(
  options: DriveOptions & { expect?: string; timeout?: string },
): Promise<string[]> {
  const { expect, timeout } = options;
  const expected = expect === undefined ? null : wholeNumber(expect, "--expect", [0, 255]);
  const seconds = timeoutSeconds(timeout);
  const reply = await callSession(sessionOf(options), { action: "end", ms: seconds * 1000 });
  if (!reply.ended) {
    if (reply.screen !== undefined) printScreen(reply.screen);
    return [`the command still runs after ${String(seconds)} s`];
  }
  console.log(`exit: ${reply.ended.code === null ? "none" : String(reply.ended.code)}`);
  if (expected === null || expected === reply.ended.code) return [];
  return [`expected exit ${String(expected)}, the command ended ${code(reply.ended)}`];
}

async function close(options: DriveOptions): Promise<string[]> {
  const session = sessionOf(options);
  const wasOpen = await closeSession(session);
  console.log(
    wasOpen ? `closed: session ${session.name}` : `closed: session ${session.name} was not open`,
  );
  return [];
}

async function run(action: () => Promise<string[]>): Promise<void> {
  process.exitCode = await runDrive("tty", action);
}

/** The actions that read what the command shows and how it ended. */
function readingActions(tty: Command): void {
  sessionOptions(tty.command("wait <regex>"))
    .description("wait until the visible screen matches; ^ and $ stand for a row's ends")
    .option("--timeout <seconds>", TIMEOUT_HELP)
    .action((text: string, options: DriveOptions) => run(() => wait(text, options)));
  sessionOptions(tty.command("screen"))
    .description("print the visible screen, one line per row, and the cursor")
    .option("--expect <regex>", "exit 1 unless the screen matches")
    .action((options: DriveOptions) => run(() => screen(options)));
  sessionOptions(tty.command("exit-code"))
    .description("wait for the command to end and print its exit code")
    .option("--expect <n>", "exit 1 unless it is this one")
    .option("--timeout <seconds>", TIMEOUT_HELP)
    .action((options: DriveOptions) => run(() => exitCode(options)));
}

/** `aletha drive tty <action>`; `cliDir` is the CLI's own folder, which holds the holder. */
export function ttyCommand(cliDir: string): Command {
  const tty = new Command("tty")
    .description("drive a command line or a terminal UI in a terminal of its own")
    .enablePositionalOptions();
  sessionOptions(tty.command("start <command...>"))
    .description("run a command in a new terminal: start [options] -- <command…>")
    .option("--cols <n>", "columns", "80")
    .option("--rows <n>", "rows", "24")
    .passThroughOptions()
    .action((command: string[], options: StartOptions) =>
      run(() => start(command, options, cliDir)),
    );
  sessionOptions(tty.command("send <text>"))
    .description("type text; press Enter ends the line")
    .action((text: string, options: DriveOptions) =>
      run(() => input(options, { action: "write", text }, `send ${JSON.stringify(text)}`)),
    );
  sessionOptions(tty.command("press <key>"))
    .description(`press a key: ${TTY_KEY_NAMES}`)
    .action((key: string, options: DriveOptions) => run(() => press(key, options)));
  sessionOptions(tty.command("resize <cols> <rows>"))
    .description("change the size of the terminal")
    .action((cols: string, rows: string, options: DriveOptions) =>
      run(() => resize(cols, rows, options)),
    );
  readingActions(tty);
  sessionOptions(tty.command("close"))
    .description("end the command and every process of its terminal")
    .action((options: DriveOptions) => run(() => close(options)));
  return tty;
}
