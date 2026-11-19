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
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { constants } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { EVIDENCE_RUN_ENV, shellJoin } from "../../../../tools/evidence.mjs";
import { loadPolicy } from "../../../../tools/lib/policy.mjs";
import { ENV, OWNER_MARKER, ROOT, git, initRepo, makeTempDir } from "./drive.mjs";

const USAGE = "usage: with-copy.mjs [--git] -- <command…>";
/** Exit code of the helper's own failures (usage, setup), as `env` and `timeout` use it. */
const HELPER_FAILURE = 125;
/** The `--git` copy's branch after the copied policy's `branchPrefix`: issue 999, slug `probe`. */
const PROBE_SUFFIX = "999-probe";
/** CI and evidence variables that make repo tools act on the caller's branch instead of the copy. */
const DROPPED_VARS = ["GITHUB_HEAD_REF", "GITHUB_ACTIONS", EVIDENCE_RUN_ENV];
/**
 * pnpm's install-before-run stays off, so a proof that edits a manifest does not start an online
 * install with lifecycle scripts in the copy. Safety does not rest on it: the copy's install is
 * its own (`installDependencies`), so an install there cannot reach this repo's `node_modules`.
 */
const NO_INSTALL = { pnpm_config_verify_deps_before_run: "false" };
/** Lines of pnpm's output a failed install reports. */
const PNPM_TAIL_LINES = 10;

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

/** Runs pnpm in `cwd` without colour; returns `{ code, stdout, stderr }`. */
function pnpm(args, cwd) {
  const result = spawnSync("pnpm", args, {
    cwd,
    encoding: "utf8",
    env: { ...ENV, NO_COLOR: "1" },
  });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Refills the pnpm store and cache from the lockfile. A plain `pnpm install` trusts the intact
 * `node_modules` ("Already up to date") and refetches nothing, for example after `pnpm store prune`.
 * `--force` also installs optional dependencies of every platform into this repo's `node_modules`.
 */
const STORE_REPAIR =
  "pnpm install --frozen-lockfile --force --config.optimistic-repeat-install=false";

/** The pnpm store this repo installs from, as `pnpm store path` reports it there. */
function storeDir() {
  const store = pnpm(["store", "path"], ROOT);
  const path = store.stdout.trim();
  if (store.code !== 0 || !isAbsolute(path)) {
    throw new Error(
      `\`pnpm store path\` in this repo exited ${store.code} with ${JSON.stringify(path)}, not an ` +
        `absolute path: ${store.stderr.trim() || "no message"}; check pnpm's store-dir setting`,
    );
  }
  return path;
}

/**
 * Gives the copy its own `node_modules`: installed offline from `store`, without lifecycle
 * scripts, each package a clone or a copy (a hard link would share its inode with this repo's
 * install). Nothing in the copy links into this repo's `node_modules`, so a pnpm command run
 * there, also an install or the install pnpm starts before a script, writes only into the copy
 * (#102: such an install re-pointed `@trellis/core` through linked directories). Returns the
 * created `node_modules` directories, relative to `dir`.
 */
function installDependencies(dir, store) {
  const install = pnpm(
    [
      "install",
      "--frozen-lockfile",
      "--offline",
      "--ignore-scripts",
      `--store-dir=${store}`,
      "--config.package-import-method=clone-or-copy",
    ],
    dir,
  );
  if (install.code !== 0) {
    const output = install.stdout + install.stderr;
    const tail = output
      .replaceAll(realpathSync(dir), "<copy>")
      .replaceAll(dir, "<copy>")
      .replaceAll(store, "<store>")
      .trimEnd()
      .split("\n")
      .slice(-PNPM_TAIL_LINES)
      .join("\n");
    const cause = output.includes("ERR_PNPM_OUTDATED_LOCKFILE")
      ? "pnpm-lock.yaml does not match the manifests in the working tree. Run `pnpm install` in " +
        "this repo first, so that it does"
      : "the pnpm store or cache lacks a package of pnpm-lock.yaml. Run " +
        `\`${STORE_REPAIR}\` in this repo first (a plain \`pnpm install\` reports "Already up ` +
        `to date" and refetches nothing; \`--force\` also installs optional dependencies of ` +
        "every platform)";
    throw new Error(
      `offline \`pnpm install\` in the copy exited ${install.code}; ${cause}:\n${tail}`,
    );
  }
  const packages = existsSync(join(dir, "packages")) ? readdirSync(join(dir, "packages")) : [];
  return ["node_modules", ...packages.map((name) => `packages/${name}/node_modules`)].filter(
    (path) => existsSync(join(dir, path)),
  );
}

/**
 * One commit of everything but `excluded`, `origin/main` at it, `<branchPrefix>999-probe` checked
 * out; `branchPrefix` is the copied policy's, so ticket tools in the copy see a ticket branch.
 */
function makeRepo(dir, excluded) {
  const branch = `${loadPolicy(dir).branchPrefix}${PROBE_SUFFIX}`;
  initRepo(dir, excluded);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "with-copy snapshot"], dir);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);
  git(["switch", "-q", "-c", branch], dir);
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
    const store = storeDir();
    const installed = installDependencies(dir, store);
    if (flags.includes("--git")) makeRepo(dir, [...installed, OWNER_MARKER]);
    const env = Object.fromEntries(
      Object.entries(ENV).filter(([name]) => !DROPPED_VARS.includes(name)),
    );
    const result = spawnSync("bash", ["-c", command], {
      cwd: dir,
      // The store the copy was installed from, also for pnpm calls in it: pnpm would otherwise
      // pick a store by the copy's filesystem, which may differ from this repo's.
      env: { ...env, ...NO_INSTALL, pnpm_config_store_dir: store, PWD: dir },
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
