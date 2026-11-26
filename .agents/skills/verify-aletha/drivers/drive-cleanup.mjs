// Driver of features/drive-cleanup.md: `drive.mjs cleanup [--dry-run]` in a scratch `TMPDIR`
// holding this script's own leftovers, dirs it must keep, and the dir of a real `aletha verify
// drive` run killed with SIGKILL, which only `aletha verify cleanup` may clean. Contract:
// ../SKILL.md.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { BIN, DriveFailure, ENV, FIXTURES, ROOT, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = [
  "verify-skill/app/index.html",
  "verify-skill/app/serve.mjs",
  "verify-skill/verify-ok/app.mjs",
  "verify-skill/verify-ok/drivers/counter.mjs",
];

const DRIVE = join(ROOT, ".agents/skills/verify-aletha/scripts/drive.mjs");
const MARKER = ".aletha-verify-pid";
const RECORD = ".aletha-verify-processes.json";
/** Two hours ago, in seconds: older than `cleanup`'s one hour for unmarked dirs. */
const OLD = Date.now() / 1000 - 2 * 60 * 60;
/** This script's leftovers `cleanup` removes, sorted as it prints them. */
const LEFTOVERS = [
  "aletha-verify-own-dead",
  "aletha-verify-own-invalid-old",
  "aletha-verify-own-old",
];
/** Entries `cleanup` keeps besides the run's dirs: in use, or no candidate at all. */
const KEPT = [
  "aletha-verify-own-live",
  "aletha-verify-own-young",
  "aletha-verify-link",
  "aletha-verify-file",
  "other-prefix-dead",
];
/** A driver that prints `driving` and never settles, so the run is up until it is killed. */
const WAITING = [
  "export default async function drive() {",
  "  console.log('driving');",
  "  await new Promise(() => {});",
  "}",
  "",
].join("\n");

/** A PID that ran and is gone: a child that has exited. */
function deadPid() {
  return spawnSync(process.execPath, ["-e", ""]).pid;
}

/** Makes dir `name` in `temp`, with an owner marker `marker` unless null, `old` if asked. */
function makeDir(temp, name, marker, old = false) {
  const dir = join(temp, name);
  mkdirSync(dir);
  if (marker !== null) writeFileSync(join(dir, MARKER), marker);
  if (old) utimesSync(dir, OLD, OLD);
}

/**
 * Fills the scratch `temp` with this script's leftovers (owner gone; unmarked and old; an
 * invalid marker and old) and what `cleanup` keeps: a dir whose owner runs (as a `with-copy.mjs`
 * copy in use), a young unmarked dir, a symlink to a dead-owner dir in `outside`, a file, and a
 * dead-owner dir without the prefix.
 */
function seed(temp, outside) {
  makeDir(temp, "aletha-verify-own-dead", String(deadPid()));
  makeDir(temp, "aletha-verify-own-old", null, true);
  makeDir(temp, "aletha-verify-own-invalid-old", "not-a-pid", true);
  makeDir(temp, "aletha-verify-own-live", String(process.pid));
  makeDir(temp, "aletha-verify-own-young", null);
  makeDir(outside, "aletha-verify-victim", String(deadPid()), true);
  symlinkSync(join(outside, "aletha-verify-victim"), join(temp, "aletha-verify-link"));
  writeFileSync(join(temp, "aletha-verify-file"), "");
  makeDir(temp, "other-prefix-dead", String(deadPid()), true);
}

/** The process groups `ps` lists with a process that is no zombie. */
function liveGroups() {
  const ps = spawnSync("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8" });
  if (ps.status !== 0) throw new DriveFailure(`ps -A failed: exit ${ps.status}`);
  const rows = ps.stdout.split("\n").map((line) => line.trim().split(/\s+/));
  return new Set(rows.filter(([, stat]) => stat && !stat.startsWith("Z")).map(([g]) => Number(g)));
}

/**
 * Starts `aletha verify drive counter` in `root` with `env` and kills it with SIGKILL once its
 * driver printed `driving`, so its server outlives it.
 */
async function killedOnceUp(root, env) {
  const args = ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"];
  const runner = spawn(process.execPath, [BIN, ...args], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = new Promise((done) => runner.on("close", done));
  let out = "";
  const up = new Promise((done) => {
    runner.stdout.setEncoding("utf8").on("data", (text) => {
      out += text;
      if (out.includes("| driving\n")) done();
    });
  });
  await Promise.race([up, closed]);
  if (!out.includes("| driving\n"))
    throw new DriveFailure(`the drive ended before its driver ran:\n${out}`);
  runner.kill("SIGKILL");
  await closed;
  console.log(`## an aletha verify drive killed with SIGKILL once its app is up`);
  console.log(`$ aletha ${args.join(" ")}\nkilled by SIGKILL\n`);
}

/** The killed run's dirs in `temp` (each holds its record) and the server group it recorded. */
function runOf(temp) {
  const dirs = readdirSync(temp).filter((name) => existsSync(join(temp, name, RECORD)));
  if (dirs.length === 0) throw new DriveFailure("the killed run left no process record");
  const groups = dirs.flatMap((name) =>
    JSON.parse(readFileSync(join(temp, name, RECORD), "utf8")).groups.filter(
      ({ command }) => command === "node",
    ),
  );
  const server = groups[0];
  if (server === undefined || !liveGroups().has(server.pgid))
    throw new DriveFailure("the killed run's server is not running, so the case proves nothing");
  console.log(`ps: the server's process group outlived the killed run\n`);
  return { dirs, pgid: server.pgid };
}

/** Runs `node drive.mjs cleanup <args>` with `TMPDIR` at `temp`; asserts exit 0 and `expected`. */
function driveCleanup(label, temp, args, expected) {
  const result = spawnSync(process.execPath, [DRIVE, "cleanup", ...args], {
    env: { ...ENV, TMPDIR: temp },
    encoding: "utf8",
  });
  const out = result.stdout + result.stderr;
  const shown = [DRIVE.slice(ROOT.length + 1), "cleanup", ...args].join(" ");
  console.log(`## ${label}\n$ TMPDIR=<scratch> node ${shown}`);
  process.stdout.write(out);
  console.log(`exit ${result.status}`);
  if (result.status !== 0 || out !== expected)
    throw new DriveFailure(`${label}: expected exit 0 and\n${expected}got exit ${result.status}`);
  console.log("ok\n");
}

/** The output `drive.mjs cleanup` prints for this layout with `runs` run dirs. */
function expectedOut(dryRun, runs) {
  const verb = dryRun ? "would remove" : "removed";
  const head = dryRun ? "cleanup --dry-run: would remove" : "cleanup: removed";
  const lines = LEFTOVERS.map((name) => `${verb} ${name}`);
  lines.push(
    `${head} 3 temp dir(s), kept 2 in use, kept ${runs} of aletha verify runs; run aletha verify cleanup`,
  );
  return `${lines.join("\n")}\n`;
}

/** Throws unless each of `names` in `temp` exists (`there`) or is gone. */
function expectEntries(temp, names, there, what) {
  const wrong = names.filter((name) => existsSync(join(temp, name)) !== there);
  if (wrong.length > 0) throw new DriveFailure(`${what}: ${wrong.join(", ")}`);
}

/** `aletha verify cleanup` with `TMPDIR` at `temp`, run in `root`; PIDs and dir names masked. */
function verifyCleanup(root, temp) {
  const args = ["verify", "cleanup", "--skill", "verify-ok", "--root", "app"];
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd: root,
    env: { ...ENV, TMPDIR: temp },
    encoding: "utf8",
  });
  const out = (result.stdout + result.stderr)
    .replace(/process group \d+/g, "process group N")
    .replace(/aletha-verify-\w+/g, "aletha-verify-XXXXXX");
  console.log(
    `## aletha verify cleanup still finds the run and cleans it\n$ aletha ${args.join(" ")}`,
  );
  process.stdout.write(out);
  console.log(`exit ${result.status}`);
  const lines = out.split("\n");
  const wanted = [
    "stopped process group N (node) of aletha-verify-XXXXXX",
    "removed aletha-verify-XXXXXX",
  ];
  const missing = wanted.filter((line) => !lines.includes(line));
  if (result.status !== 0 || missing.length > 0)
    throw new DriveFailure(
      `aletha verify cleanup: exit ${result.status}, missing ${missing.join("; ")}`,
    );
}

/** The checks on the seeded `temp` once the run in `root` was killed. */
function check(root, temp, run) {
  const all = [...LEFTOVERS, ...KEPT, ...run.dirs];
  driveCleanup(
    "a dry run names this script's leftovers and removes nothing",
    temp,
    ["--dry-run"],
    expectedOut(true, run.dirs.length),
  );
  expectEntries(temp, all, true, "the dry run removed");
  driveCleanup(
    "cleanup removes this script's leftovers and keeps the killed run's dir",
    temp,
    [],
    expectedOut(false, run.dirs.length),
  );
  expectEntries(temp, LEFTOVERS, false, "cleanup left");
  expectEntries(
    temp,
    [...KEPT, ...run.dirs.map((dir) => join(dir, RECORD))],
    true,
    "cleanup removed",
  );
  if (!liveGroups().has(run.pgid))
    throw new DriveFailure("the server's group ended during cleanup");
  console.log("ls: the run's dir and record are there; the symlink's target and the file too\n");
  verifyCleanup(root, temp);
  if (liveGroups().has(run.pgid))
    throw new DriveFailure("ps still lists the server's process group");
  expectEntries(temp, run.dirs, false, "aletha verify cleanup left");
  console.log("ps: no process of the server's group is left; the run's dir is gone\n");
}

export default async function drive() {
  const temp = makeTempDir();
  const outside = makeTempDir();
  const root = makeTempDir();
  cpSync(join(FIXTURES, "verify-skill/verify-ok"), join(root, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "verify-skill/app"), join(root, "app"), { recursive: true });
  writeFileSync(join(root, "verify-ok/drivers/counter.mjs"), WAITING);
  const env = { ...ENV, TMPDIR: temp };
  let run = null;
  try {
    seed(temp, outside);
    await killedOnceUp(root, env);
    run = runOf(temp);
    check(root, temp, run);
    if (!existsSync(join(outside, "aletha-verify-victim", MARKER)))
      throw new DriveFailure("the symlink's target lost its content");
  } finally {
    // Whatever failed: the run's server is stopped by its record, and if a broken cleanup lost
    // the record, by the group id read from it before; never by name.
    const args = ["verify", "cleanup", "--skill", "verify-ok", "--root", "app"];
    spawnSync(process.execPath, [BIN, ...args], { cwd: root, env });
    if (run !== null && liveGroups().has(run.pgid)) process.kill(-run.pgid, "SIGKILL");
  }
}
