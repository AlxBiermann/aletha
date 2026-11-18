#!/usr/bin/env node
// Runs a shell command in a temp copy of this repo's working tree, then removes the copy.
// Usage: node .agents/skills/verify-trellis/scripts/with-copy.mjs [--git] -- <command…>
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { EVIDENCE_RUN_ENV, shellJoin } from "../../../../tools/evidence.mjs";
import { ENV, OWNER_MARKER, ROOT, git, initRepo, makeTempDir } from "./drive.mjs";

const USAGE = "usage: with-copy.mjs [--git] -- <command…>";
/** Exit code of the helper's own failures (usage, setup), as `env` and `timeout` use it. */
const HELPER_FAILURE = 125;
const PROBE_BRANCH = "agent/999-probe";
/** CI and evidence variables that make repo tools act on the caller's branch instead of the copy. */
const DROPPED_VARS = ["GITHUB_HEAD_REF", "GITHUB_ACTIONS", EVIDENCE_RUN_ENV];
/**
 * pnpm keys its install state by absolute project path, so in the copy every `pnpm <script>` would
 * first run `pnpm install`, writing through the `node_modules` links into this repo.
 */
const NO_INSTALL = { pnpm_config_verify_deps_before_run: "false" };

/** Paths git would commit from the working tree: tracked plus untracked, minus ignored. */
function listFiles() {
  const result = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ls-files: ${result.stderr.trim()}`);
  return [...new Set(result.stdout.split("\0").filter(Boolean))];
}

/** Copies the working-tree content of `files` into `dir`; symlinks stay symlinks. */
function copyFiles(files, dir) {
  for (const file of files) {
    const from = join(ROOT, file);
    let stat;
    try {
      stat = lstatSync(from);
    } catch (error) {
      if (error.code === "ENOENT") continue; // tracked but deleted in the working tree
      throw error;
    }
    const to = join(dir, file);
    mkdirSync(dirname(to), { recursive: true });
    if (stat.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else if (stat.isFile()) copyFileSync(from, to);
  }
}

/**
 * Gives the copy dependencies: the root `node_modules` as a link to this repo's; each
 * `packages/*` one as a real directory mirrored by `mirrorLinks`, so that workspace links such as
 * `@trellis/core -> ../../../core` resolve inside the copy. Returns the created paths.
 */
function linkDependencies(dir) {
  const linked = [];
  if (existsSync(join(ROOT, "node_modules"))) {
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
    linked.push("node_modules");
  }
  const packages = existsSync(join(ROOT, "packages")) ? readdirSync(join(ROOT, "packages")) : [];
  for (const path of packages.map((name) => `packages/${name}/node_modules`)) {
    if (!existsSync(join(ROOT, path))) continue;
    mirrorLinks(join(ROOT, path), join(dir, path));
    linked.push(path);
  }
  return linked;
}

/** Mirrors `from` into `to`: links keep their target text, `@scope` dirs recurse, rest link back. */
function mirrorLinks(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isSymbolicLink()) symlinkSync(readlinkSync(source), target);
    else if (entry.isDirectory() && entry.name.startsWith("@")) mirrorLinks(source, target);
    else symlinkSync(source, target);
  }
}

/** One commit of everything but `excluded`, `origin/main` at it, `agent/999-probe` checked out. */
function makeRepo(dir, excluded) {
  initRepo(dir, excluded);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "with-copy snapshot"], dir);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);
  git(["switch", "-q", "-c", PROBE_BRANCH], dir);
}

/** Removes the copy; a failure is reported but never replaces the command's exit code. */
function removeCopy(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    console.error(`with-copy: could not remove ${dir} (${error.message}); drive.mjs cleanup will`);
  }
}

function main(argv) {
  const sep = argv.indexOf("--");
  const flags = sep === -1 ? argv : argv.slice(0, sep);
  const command = sep === -1 ? "" : shellJoin(argv.slice(sep + 1)).trim();
  if (command === "" || flags.some((flag) => flag !== "--git")) {
    console.error(USAGE);
    return HELPER_FAILURE;
  }
  let dir;
  try {
    dir = makeTempDir();
    copyFiles(listFiles(), dir);
    const linked = linkDependencies(dir);
    if (flags.includes("--git")) makeRepo(dir, [...linked, OWNER_MARKER]);
    const env = Object.fromEntries(
      Object.entries(ENV).filter(([name]) => !DROPPED_VARS.includes(name)),
    );
    const result = spawnSync("bash", ["-c", command], {
      cwd: dir,
      env: { ...env, ...NO_INSTALL, PWD: dir },
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    return result.status ?? 128 + (constants.signals[result.signal] ?? 0);
  } catch (error) {
    console.error(`with-copy: ${error.message}`);
    return HELPER_FAILURE;
  } finally {
    if (dir !== undefined) removeCopy(dir);
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
