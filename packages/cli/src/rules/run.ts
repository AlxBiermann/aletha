import { spawnSync } from "node:child_process";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { RatchetInputError, parseSarifResults, type SarifFileResult } from "@aletha/core";

/** The `@ast-grep/cli` release the rules are written and tested against; the workspace pins the same. */
export const AST_GREP_VERSION = "0.51.3";

/**
 * Aletha's own rules, a folder of data next to this module: `packages/cli/src/rules/ast-grep/` in
 * the sources, `ast-grep/` next to `aletha.mjs` in the npm package. The bundle under
 * `tools/vendor/` does not carry it.
 */
export const RULES_DIR = join(import.meta.dirname, "ast-grep");

/** The rules' root config, in `RULES_DIR`. */
const CONFIG = "sgconfig.yml";

/** `aletha rules`' options, as given on the command line. */
export interface RulesOptions {
  /** Where the SARIF log goes, relative to the working directory. */
  readonly out: string;
  /** The folder scanned and the scan's working directory. Default: the working directory. */
  readonly root?: string;
  /** An ast-grep executable to run instead of the pinned release through `npx`. */
  readonly astGrep?: string;
}

/** A program and its arguments, run without a shell. */
interface Invocation {
  readonly file: string;
  readonly args: readonly string[];
}

/**
 * How ast-grep is run over the working directory with the rules in `rulesDir`. The config is
 * passed by its absolute path, so a `sgconfig.yml` of the scanned repository is never read. An
 * `astGrep` path is made absolute against the working directory, so `--root` cannot turn it into a
 * file of the scanned repository. Without one `npx` runs the pinned release with `--prefix` at the
 * rules folder: npx then neither runs an `@ast-grep/cli` from the repository's `node_modules` nor
 * reads its `.npmrc`.
 */
export function astGrepInvocation(rulesDir: string, astGrep: string | undefined): Invocation {
  const scan = ["scan", "-c", join(rulesDir, CONFIG), "--format", "sarif", "."];
  if (astGrep !== undefined) return { file: resolve(astGrep), args: scan };
  const pinned = `--package=@ast-grep/cli@${AST_GREP_VERSION}`;
  return { file: "npx", args: ["--yes", "--prefix", rulesDir, pinned, "ast-grep", ...scan] };
}

/** The outcome of a step: its value, or the lines to print and exit 1 with. */
type Step<T> = { ok: true; value: T } | { ok: false; lines: string[] };

/** The text `error` stands for. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs `invocation` in `root` and returns its stdout, or why it gave none to read. */
function scan(invocation: Invocation, root: string): Step<string> {
  const run = spawnSync(invocation.file, invocation.args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: Infinity,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (run.error !== undefined) {
    return { ok: false, lines: [`rules: cannot run ${invocation.file}: ${run.error.message}`] };
  }
  if (run.status !== 0) {
    const code = run.status === null ? String(run.signal) : String(run.status);
    const stderr = run.stderr.trimEnd();
    return { ok: false, lines: [`rules: ast-grep exited ${code}`, ...(stderr ? [stderr] : [])] };
  }
  return { ok: true, value: run.stdout };
}

/** The log `stdout` holds as the ratchet reads it, or the reader's lines. */
function read(stdout: string): Step<SarifFileResult[]> {
  try {
    return { ok: true, value: parseSarifResults(JSON.parse(stdout) as unknown) };
  } catch (error) {
    const issues =
      error instanceof RatchetInputError
        ? error.issues
        : [`stdout is no JSON: ${reasonOf(error).replace(/\s+/g, " ")}`];
    const lines = issues.map((line) => `  ${line}`);
    return { ok: false, lines: ["rules: ast-grep wrote no SARIF the ratchet reads:", ...lines] };
  }
}

/** Checks the rules and the root, runs ast-grep and reads its log; nothing is written before. */
function scanned(
  options: RulesOptions,
  rulesDir: string,
): Step<{ log: string; read: SarifFileResult[] }> {
  if (statSync(join(rulesDir, CONFIG), { throwIfNoEntry: false })?.isFile() !== true) {
    const refusal = `rules: no rules at ${rulesDir}: this build of aletha does not carry them; run aletha from its sources or its npm package`;
    return { ok: false, lines: [refusal] };
  }
  const root = options.root ?? ".";
  if (statSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return { ok: false, lines: [`rules: --root ${root}: no such folder`] };
  }
  const log = scan(astGrepInvocation(rulesDir, options.astGrep), root);
  if (!log.ok) return log;
  const results = read(log.value);
  return results.ok ? { ok: true, value: { log: log.value, read: results.value } } : results;
}

/**
 * `aletha rules --out <file>`: runs Aletha's rules in `rulesDir` over the root with ast-grep and
 * writes its SARIF log to `out` once the ratchet's reader accepts it. Returns the exit code.
 */
export function runRules(options: RulesOptions, rulesDir: string): number {
  const result = scanned(options, rulesDir);
  if (!result.ok) {
    for (const line of result.lines) console.error(line);
    return 1;
  }
  try {
    mkdirSync(dirname(options.out), { recursive: true });
    writeFileSync(options.out, result.value.log);
  } catch (error) {
    console.error(`rules: cannot write ${options.out}: ${reasonOf(error)}`);
    return 1;
  }
  const findings = result.value.read.reduce((sum, file) => sum + file.messages.length, 0);
  const files = String(result.value.read.length);
  console.log(`rules: ${String(findings)} finding(s) in ${files} file(s): ${options.out}`);
  return 0;
}
