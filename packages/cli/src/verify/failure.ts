import { stripVTControlCharacters } from "node:util";

/** A refusal of `aletha drive <driver>`: printed as one line `drive <driver>: <message>`, exit 1. */
export class DriveError extends Error {}

/** A refusal of `aletha drive web`, or of what every driver shares with it. */
export class DriveWebError extends DriveError {}

/** The command that installs the browser `aletha drive web` launches. */
export const INSTALL_BROWSER = "pnpm exec playwright install --only-shell --no-remove chromium";

/** A stack frame line of a Node error (`    at fn (file:1:2)`). */
const STACK_FRAME = /^\s+at\s/;

/** Playwright 1.65.1's answer when the session has no browser (closed, reaped or never opened). */
const NOT_OPEN = /^(?:Error: )?(?:The browser|Browser) '[^']*' is not open/m;

/** Whether Playwright's `output` says the session is not open, so anything it recorded is gone. */
export function isNotOpen(output: string): boolean {
  return NOT_OPEN.test(stripVTControlCharacters(output));
}

/** Playwright's `Error:` lines, without the prefix, stack frames and section headings. */
function errorLines(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !STACK_FRAME.test(line))
    .map((line) => line.trim())
    .filter((line) => line.startsWith("Error: "))
    .map((line) => line.slice("Error: ".length));
}

/** The first sentence of `text` without its closing period. */
function firstSentence(text: string): string {
  const end = text.search(/\.(\s|$)/);
  return end === -1 ? text : text.slice(0, end);
}

/**
 * One line for a failure Playwright reports in `text`, or `null` when no known cause matches.
 * The target check runs first and the others match only Playwright's own line starts, so a target
 * whose text reads like one of them (`text=Shop is not open`) stays a target failure.
 */
function knownCause(text: string, session: string): string | null {
  const target = errorLines(text).find((line) =>
    /does not match any elements|^Ref \S+ not found/.test(line),
  );
  if (target !== undefined) {
    const snapshot = `aletha drive web snapshot --session ${session}`;
    return `${firstSentence(target)}; run \`${snapshot}\` and use a ref or selector from it`;
  }
  const reopen = `run \`aletha drive web open <url> --session ${session}\` or \`aletha drive web attach <endpoint> --session ${session}\``;
  const browser = /^(?:Error: )?Browser "([^"]+)" is not installed/m.exec(text);
  if (browser !== null) {
    return `browser "${browser[1] ?? "chromium"}" is not installed; run \`${INSTALL_BROWSER}\``;
  }
  if (NOT_OPEN.test(text)) {
    return `session "${session}" is not open; ${reopen}`;
  }
  const version = /^(?:Error: )?Client is v(\S+), session '[^']*' is v(\d+(?:\.\d+)*)/m.exec(text);
  if (version !== null) {
    const [, client = "", opened = ""] = version;
    return `session "${session}" was opened by Playwright v${opened}, this is v${client}; ${reopen}`;
  }
  return null;
}

/**
 * The one line that explains a failed Playwright call with output `output`: a known cause names
 * its fix; any other failure is Playwright's first `Error:` line that is not the daemon's exit
 * notice, else its first plain line. Never a stack frame, never more than one line.
 */
export function failureLine(output: string, session: string): string {
  const text = stripVTControlCharacters(output);
  const known = knownCause(text, session);
  if (known !== null) return known;
  const errors = errorLines(text);
  const error = errors.find((line) => !line.startsWith("Daemon pid=")) ?? errors[0];
  if (error !== undefined) return error;
  const plain = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("###") && !STACK_FRAME.test(line));
  return plain ?? "Playwright failed without output";
}
