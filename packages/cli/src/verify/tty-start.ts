import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { runEnvironment } from "../verify-skill/index.ts";
import { makeOutDir } from "./drive-state.ts";
import { DriveError } from "./failure.ts";
import { IDLE_TIMEOUT_MS, ancestors, parseReply } from "./playwright.ts";

/** The Node that runs the CLI also runs the session's holder. */
const NODE = process.execPath;
const HOLDER = "tty-holder.mjs";
const XTERM = "node_modules/@xterm/headless/lib-headless/xterm-headless.mjs";

/** What a terminal runs and how large it is. */
export interface TtyCommand {
  readonly command: readonly string[];
  readonly cols: number;
  readonly rows: number;
}

/** The project's `@xterm/headless`: in `cwd` or an ancestor, else in one of the CLI's folder. */
function findXterm(cwd: string, cliDir: string): string {
  const candidates = [...ancestors(cwd), ...ancestors(cliDir)].map((dir) => join(dir, XTERM));
  const found = candidates.find((file) => existsSync(file));
  if (found !== undefined) return found;
  throw new DriveError(
    `@xterm/headless not found in ${cwd} or a folder above it; install it: \`pnpm add -D @xterm/headless@6.0.0\``,
  );
}

/**
 * The environment of the terminal: that of a verify run (no token, no colour setting of the
 * caller), a fixed `TERM`, and `sh`, with which `script` starts the command. `FORCE_COLOR` goes
 * too: next to `NO_COLOR` Node prints a warning on every terminal.
 */
function terminalEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(runEnvironment(env)).filter(([name]) => name !== "FORCE_COLOR");
  return { ...Object.fromEntries(kept), TERM: "xterm-256color", SHELL: "/bin/sh" };
}

/** The first line the holder prints; empty when it ended without one. */
function firstLine(holder: ChildProcess): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    holder.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      text += chunk;
      if (text.includes("\n")) resolve(text.split("\n")[0] ?? "");
    });
    holder.on("error", () => {
      resolve("");
    });
    holder.on("close", () => {
      resolve(text);
    });
  });
}

/** Why there is no terminal: `script` is missing, or what it said. */
function noTerminal(reply: { script?: number | null; errors?: string } | undefined): DriveError {
  if (reply?.script === 127) {
    return new DriveError(
      "`script` is not on the PATH; it opens the terminal and comes with macOS and with util-linux (apt-get install bsdutils, apk add util-linux-misc)",
    );
  }
  const said = reply?.errors?.trim() ?? "";
  return new DriveError(`no terminal could be opened${said === "" ? "" : `: ${said}`}`);
}

/**
 * Starts the session's holder in a process group of its own and returns once its terminal is open
 * and calls are answered. The holder outlives this process.
 */
export async function startHolder(out: string, start: TtyCommand, cliDir: string): Promise<void> {
  const cwd = process.cwd();
  const holderFile = join(cliDir, HOLDER);
  if (!existsSync(holderFile)) {
    throw new DriveError(`this build of aletha has no ${HOLDER}; use the npm package aletha`);
  }
  const xterm = findXterm(cwd, cliDir);
  makeOutDir(out);
  const spec = { ...start, cwd, xterm, idleMs: IDLE_TIMEOUT_MS };
  const holder = spawn(NODE, [holderFile, JSON.stringify(spec)], {
    cwd: out,
    detached: true,
    env: terminalEnvironment(process.env),
    stdio: ["ignore", "pipe", "ignore"],
  });
  const line = await firstLine(holder);
  holder.stdout.destroy();
  holder.unref();
  const reply = parseReply(line) as { ok: boolean; script?: number; errors?: string } | undefined;
  if (reply?.ok !== true) throw noTerminal(reply);
}
