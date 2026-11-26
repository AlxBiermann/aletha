#!/usr/bin/env node
// Drives the Aletha CLI from sources against temp copies of fixture repos.
// Usage: node .agents/skills/verify-aletha/scripts/drive.mjs doctor|cleanup [--dry-run]|list|<feature>
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const ROOT = resolve(import.meta.dirname, "../../../..");
export const BIN = join(ROOT, "packages/cli/src/bin.ts");
export const FIXTURES = join(ROOT, "fixtures");
/** The skill folder, home of `drivers/<feature>.mjs` and `features/<feature>.md`. */
const SKILL = resolve(import.meta.dirname, "..");
/**
 * Prefix of every temp dir `makeTempDir` creates, directly in `os.tmpdir()`. Shared with the
 * product's runner `aletha verify doctor|drive` and with scratch dirs of the CLI's tests.
 */
const TEMP_PREFIX = "aletha-verify-";
/** File in every temp dir holding the PID of the process that owns it; `cleanup` reads it. */
export const OWNER_MARKER = ".aletha-verify-pid";
/**
 * The process record of an `aletha verify doctor|drive` run (#369), and the name it is first
 * written under: a dir holding either belongs to `aletha verify cleanup`, never to `cleanup`.
 */
const PROCESS_RECORDS = [".aletha-verify-processes.json", ".aletha-verify-processes.json.next"];
/** A valid owner marker: a PID, as `aletha verify cleanup` reads it. */
const VALID_MARKER = /^[1-9][0-9]*$/;
/** A temp dir without a marker is a leftover once it is this old (the marker may be in flight). */
const UNMARKED_MAX_AGE_MS = 60 * 60 * 1000;
const MIN_NODE_MAJOR = 24;

/**
 * Environment for git and the CLI: inherited without `GIT_*` (a calling hook's GIT_DIR or
 * GIT_INDEX_FILE would point git at this repo) and without `GITHUB_ACTIONS`/`GITHUB_HEAD_REF` (in
 * CI they name this repo's PR branch, which `aletha evidence` would take for the temp repo's),
 * with a fixed git identity.
 */
export const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && key !== "GITHUB_ACTIONS" && key !== "GITHUB_HEAD_REF",
    ),
  ),
  GIT_AUTHOR_NAME: "aletha-verify",
  GIT_AUTHOR_EMAIL: "aletha-verify@example.invalid",
  GIT_COMMITTER_NAME: "aletha-verify",
  GIT_COMMITTER_EMAIL: "aletha-verify@example.invalid",
};

/** A failed case of a drive; the runner prints its message and exits 1. */
export class DriveFailure extends Error {}

/** Temp dirs `makeTempDir` created in this process; the runner removes them after a drive. */
const tempDirs = new Set();

/** Creates a fresh `aletha-verify-*` temp dir with an owner marker holding this process's PID. */
export function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  tempDirs.add(dir);
  writeFileSync(join(dir, OWNER_MARKER), String(process.pid));
  return dir;
}

/** Removes every temp dir `makeTempDir` created in this process, also those a driver left. */
function removeTempDirs() {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.clear();
}

/** Copies `fixtures/<name>/` into a fresh `aletha-verify-*` temp dir and returns its path. */
export function copyFixture(name) {
  const source = join(FIXTURES, name);
  if (!existsSync(source)) throw new DriveFailure(`fixture missing: fixtures/${name}/`);
  const dir = makeTempDir();
  cpSync(source, dir, { recursive: true });
  return dir;
}

/** Runs a callback with temp copies of the named fixtures; removes them afterwards, always. */
export function withFixtures(names, callback) {
  const dirs = [];
  try {
    for (const name of names) dirs.push(copyFixture(name));
    return callback(...dirs);
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs `aletha <args>` from sources in `cwd`; returns `{ code, out }` with stderr appended. */
export function aletha(args, cwd) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: ENV });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, out: result.stdout + result.stderr };
}

/** Runs `git <args>` in `cwd` with a fixed identity; throws with git's message on failure. */
export function git(args, cwd) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new DriveFailure(`git ${args.join(" ")}: ${result.stderr.trim()}`);
}

/**
 * Makes `dir` an empty git repo on `main` that ignores the root-anchored `excluded` paths, with
 * auto-maintenance off: a commit would start it detached, still writing into `.git` on removal.
 */
export function initRepo(dir, excluded) {
  git(["init", "-q", "-b", "main"], dir);
  git(["config", "maintenance.auto", "false"], dir);
  git(["config", "gc.auto", "0"], dir);
  mkdirSync(join(dir, ".git/info"), { recursive: true });
  appendFileSync(join(dir, ".git/info/exclude"), excluded.map((path) => `/${path}\n`).join(""));
}

/** Makes `dir` a git repo with everything committed on `main`, then checks out branch `feature`. */
export function initGitRepo(dir) {
  initRepo(dir, [OWNER_MARKER]);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "base"], dir);
  git(["switch", "-q", "-c", "feature"], dir);
}

/** Appends a line to each of `paths` in `dir` and commits the change. */
export function commitChange(dir, paths) {
  for (const path of paths) appendFileSync(join(dir, path), "// changed\n");
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", `change ${paths.join(", ")}`], dir);
}

/** Runs `aletha <args>` in `cwd`, prints the transcript, and asserts exit code and output. */
export function expectRun({ label, args, cwd, exit, includes = [] }) {
  const { code, out } = aletha(args, cwd);
  console.log(`## ${label}`);
  console.log(`$ aletha ${args.join(" ")}   (cwd: temp copy)`);
  process.stdout.write(out.endsWith("\n") || out === "" ? out : `${out}\n`);
  console.log(`exit ${code}`);
  const problems = [];
  if (code !== exit) problems.push(`expected exit ${exit}, got ${code}`);
  for (const text of includes) {
    if (!out.includes(text)) problems.push(`expected output to contain "${text}"`);
  }
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
}

/** Runs `node <args>` in `cwd` with `ENV`; returns `{ code, stdout, stderr }`. */
export function node(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8", env: ENV });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

/** Runs git in `cwd` with author and committer date `date` (fixed SHAs); returns trimmed stdout. */
export function gitAt(args, cwd, date) {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new DriveFailure(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** Writes `files` (path → content) in `dir` and commits everything at `date`; returns the SHA. */
export function commitAt(dir, message, date, files) {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content);
  gitAt(["add", "-A"], dir, date);
  gitAt(["commit", "-q", "-m", message], dir, date);
  return gitAt(["rev-parse", "HEAD"], dir, date);
}

/** Like `expectRun`, but the whole output (stdout, then stderr) must equal `out`. */
export function expectExact({ label, args, cwd, exit, out: expected }) {
  const { code, out } = aletha(args, cwd);
  console.log(`## ${label}`);
  console.log(`$ aletha ${args.join(" ")}   (cwd: temp copy)`);
  process.stdout.write(out);
  console.log(`exit ${code}`);
  if (code !== exit || out !== expected) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and output ${JSON.stringify(expected)}, got exit ${code} and ${JSON.stringify(out)}`,
    );
  }
  console.log("ok\n");
}

/**
 * Repairs a workspace link that points out of this repo once the link is removed; a plain
 * `pnpm install` trusts its install state ("Already up to date") and keeps the link.
 */
const LINK_REPAIR = "pnpm install --frozen-lockfile --config.optimistic-repeat-install=false";

/** Names of the workspace packages under `root/packages/*`, read from their `package.json`. */
function workspaceNames(root, packages) {
  const names = [];
  for (const dir of packages) {
    const manifest = join(root, "packages", dir, "package.json");
    if (!existsSync(manifest)) continue;
    try {
      const { name } = JSON.parse(readFileSync(manifest, "utf8"));
      if (typeof name === "string" && name !== "") names.push(name);
    } catch {
      // An unreadable manifest names no workspace package; pnpm install reports it.
    }
  }
  return names;
}

/**
 * Problems with the workspace links in `root`: every `packages/<dir>/node_modules/<name>` whose
 * `<name>` is a workspace package must resolve into `root`. A pnpm install in a copy whose
 * `node_modules` linked here re-points them into the copy, which is then deleted (#102). Returns
 * one message per bad link, then the repair; none when every link resolves into `root`.
 */
export function workspaceLinkProblems(root) {
  const real = realpathSync(root);
  const packages = existsSync(join(root, "packages"))
    ? readdirSync(join(root, "packages"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];
  const names = workspaceNames(root, packages);
  const bad = [];
  const problems = [];
  for (const dir of packages) {
    for (const name of names) {
      const path = `packages/${dir}/node_modules/${name}`;
      const link = join(root, path);
      let stat;
      try {
        stat = lstatSync(link);
      } catch (error) {
        // No such entry, or a file where a directory on the path was expected: no link here.
        if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
        throw error;
      }
      const shown = stat.isSymbolicLink() ? `${path} -> ${readlinkSync(link)}` : path;
      let target;
      try {
        target = realpathSync(link);
      } catch {
        problems.push(`workspace link ${shown}: its target does not exist`);
        bad.push(path);
        continue;
      }
      if (target !== real && !target.startsWith(real + sep)) {
        problems.push(`workspace link ${shown}: resolves to ${target}, outside this repo`);
        bad.push(path);
      }
    }
  }
  if (bad.length > 0)
    problems.push(`repair from the repo root: rm ${bad.join(" ")} && ${LINK_REPAIR}`);
  return problems;
}

/** A feature name: the stem of its driver file `drivers/<name>.mjs` and its map `features/<name>.md`. */
const FEATURE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** This runner's own subcommands; never a feature name. */
const SUBCOMMANDS = ["doctor", "cleanup", "list"];
const USAGE = "usage: drive.mjs doctor|cleanup [--dry-run]|list|<feature>";

/** Why the `drivers/` entry `entry` (a Dirent) is no driver file, or `null` when it is one. */
function strayReason(entry) {
  const stem = entry.name.endsWith(".mjs") ? entry.name.slice(0, -".mjs".length) : "";
  if (!FEATURE_NAME.test(stem)) {
    return `not named <feature>.mjs with <feature> matching ${FEATURE_NAME.source}`;
  }
  if (SUBCOMMANDS.includes(stem)) return `named after the subcommand "${stem}"`;
  if (entry.isSymbolicLink()) return "a symlink; a driver is a regular file";
  if (!entry.isFile()) return "not a regular file";
  return null;
}

/**
 * Reads a skill's `drivers/` folder `dir` without importing anything: `names`, the features with
 * a driver file, sorted, and `strays`, every other entry as `{ file, why }` (dotfiles skipped).
 * A missing `dir` holds no driver; a `dir` that is a symlink or a file is itself a stray.
 */
export function readDrivers(dir) {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    if (error.code === "ENOENT") return { names: [], strays: [] };
    throw error;
  }
  if (!stat.isDirectory()) {
    return { names: [], strays: [{ file: "drivers/", why: "a symlink or a file, not a folder" }] };
  }
  const names = [];
  const strays = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const why = strayReason(entry);
    if (why === null) names.push(entry.name.slice(0, -".mjs".length));
    else strays.push({ file: `drivers/${entry.name}`, why });
  }
  const byFile = (a, b) => (a.file < b.file ? -1 : 1);
  return { names: names.sort(), strays: strays.sort(byFile) };
}

/** The features with a driver in `dir` (a skill's `drivers/`), sorted. */
export function driverFiles(dir) {
  return readDrivers(dir).names;
}

/** A `fixtures` entry: a path relative to `fixtures/`, without a `..` segment. */
function isFixturePath(path) {
  return (
    typeof path === "string" &&
    path !== "" &&
    !isAbsolute(path) &&
    !path.split(/[/\\]/).includes("..")
  );
}

/** Imports `dir/<name>.mjs` and checks the driver contract; `{ drive, fixtures }` or a DriveFailure. */
async function importDriver(dir, name) {
  const file = `drivers/${name}.mjs`;
  let module;
  try {
    module = await import(pathToFileURL(join(dir, `${name}.mjs`)).href);
  } catch (error) {
    throw new DriveFailure(`${file} cannot be imported: ${error.message}`);
  }
  if (typeof module.default !== "function") {
    throw new DriveFailure(`${file}: the default export must be the function drive()`);
  }
  if (!Array.isArray(module.fixtures) || !module.fixtures.every(isFixturePath)) {
    throw new DriveFailure(
      `${file}: it must export fixtures, an array of paths relative to fixtures/ (no "..")`,
    );
  }
  return { drive: module.default, fixtures: module.fixtures };
}

/**
 * The `drive()` of feature `name` from `skillDir/drivers/`. Fails closed with a DriveFailure that
 * names the cause: a name outside FEATURE_NAME before any file is read, a missing driver or one
 * that is a symlink or no regular file before anything is imported, and a broken contract.
 */
export async function loadDriver(skillDir, name) {
  if (!FEATURE_NAME.test(name) || SUBCOMMANDS.includes(name)) {
    throw new DriveFailure(
      `unknown feature "${name}": a feature name matches ${FEATURE_NAME.source}`,
    );
  }
  const dir = join(skillDir, "drivers");
  const { names, strays } = readDrivers(dir);
  const file = `drivers/${name}.mjs`;
  const stray = strays.find((entry) => entry.file === file || entry.file === "drivers/");
  if (stray !== undefined) throw new DriveFailure(`${stray.file} is ${stray.why}`);
  if (!names.includes(name)) throw new DriveFailure(`unknown feature "${name}": no ${file}`);
  return (await importDriver(dir, name)).drive;
}

/** Feature ids of the map files in `dir` (`<id>.md` but README.md), sorted; none without `dir`. */
function mapNames(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(".md") && file !== "README.md")
    .map((file) => file.slice(0, -".md".length))
    .sort();
}

/** Contract problems of the driver `name` in `dir`, or the files of its `fixtures` that are missing. */
async function fixtureProblems(dir, name, fixturesDir) {
  let fixtures;
  try {
    ({ fixtures } = await importDriver(dir, name));
  } catch (error) {
    if (error instanceof DriveFailure) return [error.message];
    throw error;
  }
  return fixtures
    .filter((path) => !existsSync(join(fixturesDir, path)))
    .map((path) => `fixture missing: fixtures/${path} (drivers/${name}.mjs); restore it from git`);
}

/**
 * Problems with the drivers of the skill in `skillDir`, each with its fix: an entry of `drivers/`
 * that is no driver, a driver without its feature map or a map without its driver, a broken
 * contract, and a missing file of a driver's `fixtures` (under `fixturesDir`).
 */
export async function driverProblems(skillDir, fixturesDir) {
  const dir = join(skillDir, "drivers");
  const { names, strays } = readDrivers(dir);
  const maps = mapNames(join(skillDir, "features"));
  const problems = strays.map(({ file, why }) => `${file} is ${why}; rename or remove it`);
  for (const name of names) {
    if (!maps.includes(name)) {
      problems.push(
        `drivers/${name}.mjs has no features/${name}.md; add the map (format in features/README.md) or remove the driver`,
      );
    }
    problems.push(...(await fixtureProblems(dir, name, fixturesDir)));
  }
  for (const name of maps.filter((map) => !names.includes(map))) {
    problems.push(
      `features/${name}.md has no drivers/${name}.mjs; add the driver (contract in SKILL.md, "Drive") or remove the map`,
    );
  }
  return problems;
}

/** Node, workspace links, the CLI's dependencies and `aletha --version`; prints the version. */
function environmentProblems() {
  const problems = [];
  const major = Number(process.versions.node.split(".")[0]);
  if (major < MIN_NODE_MAJOR) {
    problems.push(`Node ${process.versions.node} is too old; install Node >= ${MIN_NODE_MAJOR}`);
  }
  const linkProblems = workspaceLinkProblems(ROOT);
  problems.push(...linkProblems);
  const require = createRequire(join(ROOT, "packages/cli/package.json"));
  // A bad link also fails to resolve; `pnpm install` would not repair it, so skip that advice.
  for (const dep of linkProblems.length > 0 ? [] : ["commander", "@aletha/core"]) {
    try {
      require.resolve(dep);
    } catch {
      problems.push(`dependency "${dep}" is not installed; run \`pnpm install\``);
    }
  }
  if (problems.length === 0) {
    const { code, out } = aletha(["--version"], ROOT);
    if (code === 0) console.log(`aletha --version: ${out.trim()}`);
    else problems.push(`\`aletha --version\` exited ${code}: ${out.trim()}`);
  }
  return problems;
}

async function doctor() {
  const problems = [...environmentProblems(), ...(await driverProblems(SKILL, FIXTURES))];
  if (problems.length > 0) {
    for (const problem of problems) console.error(`✖ ${problem}`);
    return 1;
  }
  console.log("doctor: ready");
  return 0;
}

/** True when `pid` names a running process; EPERM means it runs under another user. */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/**
 * Whether `cleanup` removes a candidate dir, given its owner marker's text (`null` without one),
 * whether it holds a process record, its mtime, the time and a PID → running predicate. A dir
 * with a process record never: `aletha verify cleanup` stops its processes and closes its browser
 * session from that record. Otherwise a valid marker decides by its PID alone (a run in progress,
 * a `with-copy.mjs` copy in use), and a dir without one (or with an invalid one) once it is old.
 */
export function isLeftover({ markerText, hasProcessRecord, mtimeMs, now, isRunning }) {
  if (hasProcessRecord) return false;
  const marker = markerText?.trim() ?? "";
  if (VALID_MARKER.test(marker)) return !isRunning(Number(marker));
  return now - mtimeMs > UNMARKED_MAX_AGE_MS;
}

/** A candidate of `cleanup`: a real dir (no symlink) of this user named `aletha-verify-*`. */
function isCandidate({ name, kind, mine }) {
  return kind === "dir" && mine && name.startsWith(TEMP_PREFIX);
}

/** Whether a valid owner marker `markerText` names a PID that runs. */
function ownerRuns(markerText, isRunning) {
  const marker = markerText?.trim() ?? "";
  return VALID_MARKER.test(marker) && isRunning(Number(marker));
}

/** Whether `path` is `dir` or lies below it. */
function within(path, dir) {
  return path === dir || path.startsWith(`${dir}${sep}`);
}

/**
 * Where `cleanupPlan` puts the candidate `entry`, given the candidates holding a process record
 * (`runs`): a run's dir is `inUse` while its owner runs, else `runs`. A dir without a record that
 * holds a path a record names (the skill or session folder of a run, typically a dead drive's
 * fixture copy) goes where that run goes: `aletha verify cleanup --skill` needs it.
 */
function placeOf(entry, runs, { now, isRunning, tempRoot }) {
  if (entry.hasProcessRecord) return ownerRuns(entry.markerText, isRunning) ? "inUse" : "runs";
  const dir = join(tempRoot, entry.name);
  const naming = runs.filter((run) => (run.recordPaths ?? []).some((path) => within(path, dir)));
  if (naming.length > 0)
    return naming.every((run) => ownerRuns(run.markerText, isRunning)) ? "inUse" : "runs";
  return isLeftover({ ...entry, now, isRunning }) ? "remove" : "inUse";
}

/**
 * What `cleanup` does with a listing of the temp dir `tempRoot` (its real path), each entry
 * `{ name, kind ("dir", "symlink" or "other", by lstat), mine, markerText, hasProcessRecord,
 * recordPaths, mtimeMs }`, `recordPaths` the folders the entry's process record names: the names
 * it removes, those it keeps in use, and those it keeps for `aletha verify cleanup` (`runs`), each
 * sorted. Entries that are no candidate (`isCandidate`) appear in none.
 */
export function cleanupPlan(entries, { now, isRunning, tempRoot }) {
  const plan = { remove: [], inUse: [], runs: [] };
  const candidates = entries.filter(isCandidate).sort((a, b) => (a.name < b.name ? -1 : 1));
  const runs = candidates.filter((entry) => entry.hasProcessRecord);
  for (const entry of candidates) {
    plan[placeOf(entry, runs, { now, isRunning, tempRoot })].push(entry.name);
  }
  return plan;
}

/** `lstat` of `path` (a symlink is never followed), or null once it is gone. */
function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return null; // removed concurrently by its owner
    throw error;
  }
}

/** The text of the regular file `path`; null when it is missing, a symlink or no file. */
function fileText(path) {
  if (lstatOrNull(path)?.isFile() !== true) return null;
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** The folders the process record in `dir` names (its skill, its session's folder); none if unread. */
function recordPaths(dir) {
  const text = fileText(join(dir, PROCESS_RECORDS[0]));
  if (text === null) return [];
  try {
    const record = JSON.parse(text);
    return [record?.skill, record?.session?.cwd].filter((path) => typeof path === "string");
  } catch {
    return []; // half written or not a record: the dir is kept for its record file anyway
  }
}

/** The listing entry of `name` in `root` for `cleanupPlan`, read by lstat; null once it is gone. */
function listEntry(root, name, uid) {
  const path = join(root, name);
  const stat = lstatOrNull(path);
  if (stat === null) return null;
  const kind = stat.isSymbolicLink() ? "symlink" : stat.isDirectory() ? "dir" : "other";
  const entry = { name, kind, mine: stat.uid === uid, mtimeMs: stat.mtimeMs };
  const none = { markerText: null, hasProcessRecord: false, recordPaths: [] };
  if (!isCandidate(entry)) return { ...entry, ...none };
  const hasProcessRecord = PROCESS_RECORDS.some((file) => lstatOrNull(join(path, file)) !== null);
  return {
    ...entry,
    markerText: fileText(join(path, OWNER_MARKER)),
    hasProcessRecord,
    recordPaths: hasProcessRecord ? recordPaths(path) : [],
  };
}

/** The last line of `cleanup`: how many dirs it removed (would remove) and kept, and why. */
function countLine({ remove, inUse, runs }, dryRun) {
  const head = dryRun ? "cleanup --dry-run: would remove" : "cleanup: removed";
  const hint = runs.length > 0 ? "; run aletha verify cleanup" : "";
  return `${head} ${remove.length} temp dir(s), kept ${inUse.length} in use, kept ${runs.length} of aletha verify runs${hint}`;
}

/**
 * Removes this script's leftover `aletha-verify-*` dirs in `os.tmpdir()` (`cleanupPlan`); keeps
 * those of running and just-started runs and every dir of an `aletha verify` run. `--dry-run`
 * only prints what it would remove.
 */
function cleanup(args) {
  const dryRun = args.length === 1 && args[0] === "--dry-run";
  if (args.length > 0 && !dryRun) {
    console.error(`✖ cleanup takes only --dry-run, not ${args.join(" ")}\n${USAGE}`);
    return 1;
  }
  const root = tmpdir();
  const uid = process.getuid?.() ?? -1;
  const entries = readdirSync(root)
    .filter((name) => name.startsWith(TEMP_PREFIX))
    .map((name) => listEntry(root, name, uid))
    .filter((entry) => entry !== null);
  // Records name real paths (`aletha verify` resolves the skill folder).
  const tempRoot = realpathSync(root);
  const plan = cleanupPlan(entries, { now: Date.now(), isRunning, tempRoot });
  for (const name of plan.remove) {
    if (!dryRun) rmSync(join(root, name), { recursive: true, force: true, maxRetries: 3 });
    console.log(`${dryRun ? "would remove" : "removed"} ${name}`);
  }
  console.log(countLine(plan, dryRun));
  return 0;
}

/** Prints the features with a driver; exit 1 when `drivers/` is no folder or holds no driver. */
function list() {
  const { names, strays } = readDrivers(join(SKILL, "drivers"));
  const folder = strays.find((entry) => entry.file === "drivers/");
  if (folder !== undefined || names.length === 0) {
    console.error(`✖ drivers/ ${folder === undefined ? "holds no driver" : `is ${folder.why}`}`);
    return 1;
  }
  console.log(names.join("\n"));
  return 0;
}

/**
 * Runs `step`, which imports or runs driver code, with the exit code at 1 until `step` returns:
 * driver code that ends the process first (`process.exit`, a promise that never settles), at
 * import or in `drive()`, exits 1 with `✖ <ended>`. Removes every temp dir from `makeTempDir`
 * whenever the process ends on its own; `cleanup` removes what a killed run left.
 */
async function owningExit(ended, step) {
  process.exitCode = 1;
  const onExit = () => {
    removeTempDirs();
    console.error(`✖ ${ended}`);
    process.exitCode = 1;
  };
  process.on("exit", onExit);
  try {
    return await step();
  } finally {
    process.off("exit", onExit);
    removeTempDirs();
  }
}

/**
 * Drives feature `name`: `✖` and exit 1 on any error of `drive()`, `drive <name>: ok` and exit 0
 * only once it resolved. Runs inside `owningExit`.
 */
async function driveFeature(name) {
  const drive = await loadDriver(SKILL, name);
  try {
    await drive();
  } catch (error) {
    if (error instanceof DriveFailure) console.error(`✖ ${error.message}`);
    else
      console.error(`✖ drivers/${name}.mjs threw: ${error instanceof Error ? error.stack : error}`);
    return 1;
  }
  console.log(`drive ${name}: ok`);
  return 0;
}

async function main(argv) {
  const [command] = argv;
  if (command === "cleanup") return cleanup(argv.slice(1));
  if (command === "list") return list();
  if (command === "doctor") {
    return owningExit("a driver ended the process before doctor finished", doctor);
  }
  try {
    if (command === undefined) throw new DriveFailure("no feature given");
    const ended = `drivers/${command}.mjs ended the process before drive() settled`;
    return await owningExit(ended, () => driveFeature(command));
  } catch (error) {
    if (!(error instanceof DriveFailure)) throw error;
    console.error(`✖ ${error.message}`);
    console.error(`${USAGE}; features: ${driverFiles(join(SKILL, "drivers")).join(", ")}`);
    return 1;
  }
}

// Not a top-level await: drivers import this module, which would then wait for `main` while
// `main` waits for the driver, a deadlock.
if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
