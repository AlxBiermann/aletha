import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { RatchetInputError, parseSarifResults, type SarifFileResult } from "@aletha/core";
import { excludedGlobs, suppressionRun, type Skip } from "./suppressions.ts";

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
 * Every ignore file off and hidden folders scanned, as the ruff preset's `respect-gitignore =
 * false`: no `.gitignore`, `.ignore` or `.git/info/exclude` line, which no policy protects, and no
 * global or parent ignore file hides a file from the rules.
 */
const NO_IGNORE = ["vcs", "dot", "exclude", "global", "parent", "hidden"].flatMap((kind) => [
  "--no-ignore",
  kind,
]);

/**
 * The `npx` installed with the running Node, next to it. Under `npm run` (or any `PATH` with
 * `<repo>/node_modules/.bin` first) a lookup on `PATH` would run a repository's `npx` or `node`.
 * One line naming the program, so `pnpm promote`'s bundle guard admits this one use of `execPath`
 * (`ADMITTED_CODE` in `tools/promote-code.mjs`).
 */
const NPX = join(dirname(process.execPath), "npx");

/**
 * How ast-grep is run over the working directory with the rules in `rulesDir`. The config is
 * passed by its absolute path, so a `sgconfig.yml` of the scanned repository is never read. An
 * `astGrep` path is made absolute against the working directory, so `--root` cannot turn it into a
 * file of the scanned repository. Without one the `npx` next to the running Node runs the pinned
 * release with `--prefix` at the rules folder: npx then neither runs an `@ast-grep/cli` from the
 * repository's `node_modules` nor reads its `.npmrc`. `generated` globs are skipped too.
 */
function astGrepInvocation(
  rulesDir: string,
  astGrep: string | undefined,
  generated: readonly string[],
): Invocation {
  const config = join(rulesDir, CONFIG);
  const excluded = excludedGlobs(generated);
  const scan = ["scan", "-c", config, "--format", "sarif", ...NO_IGNORE, ...excluded, "."];
  if (astGrep !== undefined) return { file: resolve(astGrep), args: scan };
  const pinned = `--package=@ast-grep/cli@${AST_GREP_VERSION}`;
  return { file: NPX, args: ["--yes", "--prefix", rulesDir, pinned, "ast-grep", ...scan] };
}

/**
 * The child's environment: this one without npm's `npm_config_*` settings, in any case (npm and
 * pnpm pass the repository's to a script they run), and with the running Node's folder first on
 * `PATH`, so the `#!/usr/bin/env node` of `npx` and of ast-grep's launcher finds that Node. No
 * empty `PATH` entry is added: one would stand for the working directory, the scanned root.
 */
function childEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^npm_config_/i.test(name)),
  );
  const path = env.PATH ?? "";
  const folder = dirname(NPX);
  return { ...env, PATH: path === "" ? folder : `${folder}${delimiter}${path}` };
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
    env: childEnv(),
    maxBuffer: Infinity,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (run.error !== undefined) {
    const line = `rules: cannot run ${invocation.file}: ${run.error.message}`;
    const missing = "code" in run.error && run.error.code === "ENOENT";
    if (invocation.file !== NPX || !missing) return { ok: false, lines: [line] };
    const fix = `Fix: install npm next to the Node in ${dirname(NPX)}, or pass --ast-grep <path> to an ast-grep executable`;
    return { ok: false, lines: [`${line}. ${fix}`] };
  }
  if (run.status !== 0) {
    const code = run.status === null ? String(run.signal) : String(run.status);
    const stderr = run.stderr.trimEnd();
    return { ok: false, lines: [`rules: ast-grep exited ${code}`, ...(stderr ? [stderr] : [])] };
  }
  return { ok: true, value: run.stdout };
}

/** A log `aletha rules` refuses, with the lines that say why. */
function refused(issues: readonly string[]): { ok: false; lines: string[] } {
  const lines = issues.map((line) => `  ${line}`);
  return { ok: false, lines: ["rules: ast-grep wrote no SARIF the ratchet reads:", ...lines] };
}

/**
 * What Symfony writes into an app: the compiled container and templates below `var/`, and
 * `config/reference.php`, on the first request in debug mode.
 */
const SYMFONY: { readonly globs: readonly string[]; readonly skip: Skip } = {
  globs: ["/var/**/*.php", "/config/reference.php"],
  skip: (path) =>
    (path.startsWith("var/") && path.endsWith(".php")) || path === "config/reference.php",
};

/** The value of `key` in `value`, or undefined when it is no object that has it. */
function member(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Object.entries(value).find(([name]) => name === key)?.[1];
}

/**
 * Whether `root` is a Symfony app: its `composer.json` requires `symfony/framework-bundle`, as
 * every one's does. Without a manifest Composer can read, it is none.
 */
function isSymfonyApp(root: string): boolean {
  const path = join(root, "composer.json");
  if (!existsSync(path)) return false;
  try {
    const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
    return member(member(manifest, "require"), "symfony/framework-bundle") !== undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

/** The languages of the rules in `rulesDir`: the folders of `rules/`. */
function languagesOf(rulesDir: string): string[] {
  return readdirSync(join(rulesDir, "rules"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/** The log to write and what the ratchet reads in it. */
interface Log {
  readonly text: string;
  readonly read: SarifFileResult[];
}

/**
 * ast-grep's `stdout` with a run of every suppression comment under `root` added, as the ratchet
 * reads it, or the reader's lines. Files `skip` names are left out.
 */
function read(
  stdout: string,
  { root, rulesDir, skip }: { root: string; rulesDir: string; skip: Skip },
): Step<Log> {
  let log: unknown;
  try {
    log = JSON.parse(stdout);
  } catch (error) {
    return refused([`stdout is no JSON: ${reasonOf(error).replace(/\s+/g, " ")}`]);
  }
  const suppressions = suppressionRun(root, languagesOf(rulesDir), skip);
  const runs = typeof log === "object" && log !== null && "runs" in log ? log.runs : undefined;
  if (suppressions !== null && Array.isArray(runs)) runs.push(suppressions);
  try {
    return {
      ok: true,
      value: { text: `${JSON.stringify(log, null, 2)}\n`, read: parseSarifResults(log) },
    };
  } catch (error) {
    if (error instanceof RatchetInputError) return refused(error.issues);
    throw error;
  }
}

/** Checks the rules and the root, runs ast-grep and reads its log; nothing is written before. */
function scanned(options: RulesOptions, rulesDir: string): Step<Log> {
  if (statSync(join(rulesDir, CONFIG), { throwIfNoEntry: false })?.isFile() !== true) {
    const refusal = `rules: no rules at ${rulesDir}: this build of aletha does not carry them; run aletha from its sources or its npm package`;
    return { ok: false, lines: [refusal] };
  }
  const root = options.root ?? ".";
  if (statSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return { ok: false, lines: [`rules: --root ${root}: no such folder`] };
  }
  try {
    const generated = isSymfonyApp(root) ? SYMFONY : { globs: [], skip: () => false };
    const stdout = scan(astGrepInvocation(rulesDir, options.astGrep, generated.globs), root);
    return stdout.ok ? read(stdout.value, { root, rulesDir, skip: generated.skip }) : stdout;
  } catch (error) {
    return { ok: false, lines: [`rules: cannot read the files under ${root}: ${reasonOf(error)}`] };
  }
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
    writeFileSync(options.out, result.value.text);
  } catch (error) {
    console.error(`rules: cannot write ${options.out}: ${reasonOf(error)}`);
    return 1;
  }
  const findings = result.value.read.reduce((sum, file) => sum + file.messages.length, 0);
  const files = String(result.value.read.length);
  console.log(`rules: ${String(findings)} finding(s) in ${files} file(s): ${options.out}`);
  return 0;
}
