import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DriveWebError, INSTALL_BROWSER } from "./failure.ts";

/** Milliseconds without a command after which Playwright ends a session whose caller is gone. */
export const IDLE_TIMEOUT_MS = 15 * 60 * 1000;

/** `dir` and each of its ancestors, nearest first. */
export function ancestors(dir: string): string[] {
  const dirs = [dir];
  for (let parent = dirname(dir); parent !== dirs.at(-1); parent = dirname(parent)) {
    dirs.push(parent);
  }
  return dirs;
}

/** File system calls, including Node's own permission, size and directory errors. */
export function isFileError(error: unknown): boolean {
  if (!(error instanceof Error && "code" in error)) return false;
  return (
    "syscall" in error ||
    error.code === "ERR_ACCESS_DENIED" ||
    error.code === "ERR_FS_FILE_TOO_LARGE" ||
    error.code === "ERR_STRING_TOO_LONG" ||
    error.code === "ERR_FS_EISDIR"
  );
}

function isExecutableFile(path: string): boolean {
  let stat: Stats;
  try {
    accessSync(path, constants.X_OK);
    stat = statSync(path);
  } catch (error) {
    if (isFileError(error)) return false;
    throw error;
  }
  return stat.isFile();
}

/**
 * The Playwright executable: `ALETHA_PLAYWRIGHT` when set (the only candidate then), else
 * `node_modules/.bin/playwright` in `cwd` or an ancestor, else in an ancestor of `cliDir`.
 */
export function findPlaywright(cwd: string, env: NodeJS.ProcessEnv, cliDir: string): string {
  const override = env.ALETHA_PLAYWRIGHT;
  const candidates =
    override !== undefined && override !== ""
      ? [resolve(cwd, override)]
      : [
          ...new Set(
            [...ancestors(cwd), ...ancestors(cliDir)].map((dir) =>
              join(dir, "node_modules/.bin/playwright"),
            ),
          ),
        ];
  const found = candidates.find(isExecutableFile);
  if (found !== undefined) return found;
  throw new DriveWebError(
    `Playwright not found (tried ${candidates.join(", ")}); install it: \`pnpm add -D playwright@1.65.1\`, then \`${INSTALL_BROWSER}\``,
  );
}

/** A CDP or Playwright reply. Each caller has its own refusal for missing or malformed data. */
export function parseReply(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** Inherited variables the child never sees: they redirect the session or colour its output. */
const DROPPED_ENV = /^(PLAYWRIGHT_MCP_|PLAYWRIGHT_CLI_SESSION$|PWTEST_|FORCE_COLOR$)/;

/**
 * The environment of every Playwright call: the caller's, minus the variables that can point the
 * session at another browser, profile or session folder (`PLAYWRIGHT_MCP_*`,
 * `PLAYWRIGHT_CLI_SESSION`, Playwright's `PWTEST_*` hooks) and `FORCE_COLOR`, with colour and the
 * update notifier off and the user's global `~/.playwright/cli.config.json` out of reach (its
 * lookup moves into the output directory `out`).
 */
export function childEnv(env: NodeJS.ProcessEnv, out: string): Record<string, string> {
  const kept = Object.entries(env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !DROPPED_ENV.test(entry[0]),
  );
  return {
    ...Object.fromEntries(kept),
    NO_COLOR: "1",
    NO_UPDATE_NOTIFIER: "1",
    PWTEST_CLI_GLOBAL_CONFIG: out,
  };
}

/** The Playwright CLI config `open` writes: own in-memory Chromium, headless, local origins only. */
export function sessionConfig(out: string, origins: readonly string[]): object {
  return {
    browser: { browserName: "chromium", isolated: true, launchOptions: { headless: true } },
    outputDir: out,
    outputMode: "stdout",
    timeouts: { idle: IDLE_TIMEOUT_MS },
    network: { allowedOrigins: origins },
  };
}

/** How to reach one session: the executable, the session name, the child environment. */
export interface Session {
  readonly exe: string;
  readonly name: string;
  readonly env: Record<string, string>;
}

/** Runs `<exe> cli -s=<session> <args…> --raw`; returns the exit code and stdout plus stderr. */
export function playwright(
  session: Session,
  args: readonly string[],
): { code: number; out: string } {
  const result = spawnSync(session.exe, ["cli", `-s=${session.name}`, ...args, "--raw"], {
    encoding: "utf8",
    env: session.env,
  });
  if (result.error !== undefined) {
    throw new DriveWebError(`cannot run ${session.exe}: ${result.error.message}`);
  }
  return { code: result.status ?? 1, out: result.stdout + result.stderr };
}
