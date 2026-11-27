// Driver of features/drive-cleanup.md: `drive.mjs cleanup [--dry-run]` in a scratch `TMPDIR`
// holding this script's own leftovers, dirs it must keep, and the dirs of a real `aletha verify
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
const USAGE = "usage: drive.mjs doctor|cleanup [--dry-run]|list|<feature>";
const MARKER = ".aletha-verify-pid";
const RECORD = ".aletha-verify-processes.json";
/** Two hours ago, in seconds: older than `cleanup`'s one hour for unmarked dirs. */
const OLD = Date.now() / 1000 - 2 * 60 * 60;
/** Milliseconds the killed run may take to reach its driver before the drive fails. */
const UP_TIMEOUT_MS = 60_000;
/** The fixture copy the killed run drives, as a dead drive's `makeTempDir` copy: owner gone. */
const COPY = "aletha-verify-own-copy";
/** A dir of a run killed while its record was still `.next`: owner gone, kept for the record. */
const NEXT = "aletha-verify-own-next";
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
  return dir;
}

/**
 * Fills the scratch `temp` with this script's leftovers (owner gone; unmarked and old; an
 * invalid marker and old) and what `cleanup` keeps: a dir whose owner runs (as a `with-copy.mjs`
 * copy in use), a young unmarked dir, a dir holding only a `.next` record, a symlink to a
 * dead-owner dir in `outside`, a file, and a dead-owner dir without the prefix. Returns the
 * fixture copy the run drives, a dead-owner dir in `temp` too.
 */
function seed(temp, outside) {
  makeDir(temp, "aletha-verify-own-dead", String(deadPid()));
  makeDir(temp, "aletha-verify-own-old", null, true);
  makeDir(temp, "aletha-verify-own-invalid-old", "not-a-pid", true);
  makeDir(temp, "aletha-verify-own-live", String(process.pid));
  makeDir(temp, "aletha-verify-own-young", null);
  writeFileSync(join(makeDir(temp, NEXT, String(deadPid()), true), `${RECORD}.next`), "");
  makeDir(outside, "aletha-verify-victim", String(deadPid()), true);
  symlinkSync(join(outside, "aletha-verify-victim"), join(temp, "aletha-verify-link"));
  writeFileSync(join(temp, "aletha-verify-file"), "");
  makeDir(temp, "other-prefix-dead", String(deadPid()), true);
  const copy = makeDir(temp, COPY, String(deadPid()));
  cpSync(join(FIXTURES, "verify-skill/verify-ok"), join(copy, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "verify-skill/app"), join(copy, "app"), { recursive: true });
  writeFileSync(join(copy, "verify-ok/drivers/counter.mjs"), WAITING);
  utimesSync(copy, OLD, OLD);
  return copy;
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
 * driver printed `driving`, so its server outlives it; a run that does not get there within
 * `UP_TIMEOUT_MS` is killed too and fails the drive.
 */
async function killedOnceUp(root, env) {
  const args = ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"];
  const runner = spawn(process.execPath, [BIN, ...args], { cwd: root, env });
  const closed = new Promise((done) => runner.on("close", done));
  let out = "";
  let timer;
  const up = new Promise((done) => {
    timer = setTimeout(done, UP_TIMEOUT_MS);
    runner.stderr.setEncoding("utf8").on("data", (text) => (out += text));
    runner.stdout.setEncoding("utf8").on("data", (text) => {
      out += text;
      if (out.includes("| driving\n")) done();
    });
  });
  await Promise.race([up, closed]);
  clearTimeout(timer);
  runner.kill("SIGKILL");
  await closed;
  if (!out.includes("| driving\n"))
    throw new DriveFailure(`the drive did not reach its driver:\n${out}`);
  console.log(`## an aletha verify drive killed with SIGKILL once its app is up`);
  console.log(`$ aletha ${args.join(" ")}   (cwd: ${COPY})\nkilled by SIGKILL\n`);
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

/** Runs `node drive.mjs cleanup <args>` with `TMPDIR` at `temp`; asserts `exit` and `expected`. */
function driveCleanup({ label, temp, args, exit = 0, expected }) {
  const result = spawnSync(process.execPath, [DRIVE, "cleanup", ...args], {
    env: { ...ENV, TMPDIR: temp },
    encoding: "utf8",
  });
  const out = result.stdout + result.stderr;
  const shown = [DRIVE.slice(ROOT.length + 1), "cleanup", ...args].join(" ");
  console.log(`## ${label}\n$ TMPDIR=<scratch> node ${shown}`);
  process.stdout.write(out);
  console.log(`exit ${result.status}`);
  if (result.status !== exit || out !== expected)
    throw new DriveFailure(`${label}: expected exit ${exit} and\n${expected}`);
  console.log("ok\n");
}

/** What `drive.mjs cleanup` prints when it removes `removed` and keeps the rest of the layout. */
function expectedOut(dryRun, removed, inUse, runs) {
  const verb = dryRun ? "would remove" : "removed";
  const head = dryRun ? "cleanup --dry-run: would remove" : "cleanup: removed";
  const lines = removed.map((name) => `${verb} ${name}`);
  lines.push(
    `${head} ${removed.length} temp dir(s), kept ${inUse} in use, kept ${runs} of aletha verify runs; run aletha verify cleanup`,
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
  console.log(`## aletha verify cleanup still finds the run and cleans it`);
  console.log(`$ aletha ${args.join(" ")}   (cwd: ${COPY})`);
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

/** The first `drive.mjs cleanup` calls: a refused argument, the dry run, the real one. */
function firstCleanup(temp, run) {
  const runs = run.dirs.length + 2; // the run's dirs, its fixture copy and the `.next` dir
  driveCleanup({
    label: "an unknown argument is refused with the usage, before anything is listed",
    temp,
    args: ["--force"],
    exit: 1,
    expected: `✖ cleanup takes only --dry-run, not --force\n${USAGE}\n`,
  });
  driveCleanup({
    label: "a dry run names this script's leftovers and removes nothing",
    temp,
    args: ["--dry-run"],
    expected: expectedOut(true, LEFTOVERS, 2, runs),
  });
  expectEntries(
    temp,
    [...LEFTOVERS, ...KEPT, ...run.dirs, COPY, NEXT],
    true,
    "the dry run removed",
  );
  driveCleanup({
    label: "cleanup removes this script's leftovers, keeps the killed run's dirs and its copy",
    temp,
    args: [],
    expected: expectedOut(false, LEFTOVERS, 2, runs),
  });
  expectEntries(temp, LEFTOVERS, false, "cleanup left");
  const records = run.dirs.map((dir) => join(dir, RECORD));
  expectEntries(
    temp,
    [...KEPT, ...records, `${NEXT}/${RECORD}.next`, COPY],
    true,
    "cleanup removed",
  );
  if (!liveGroups().has(run.pgid))
    throw new DriveFailure("the server's group ended during cleanup");
  console.log(
    "ls: the run's dir, record and copy are there; the symlink's target and the file too\n",
  );
}

/** The checks on the seeded `temp` once the run in `root` was killed. */
function check(root, temp, run) {
  firstCleanup(temp, run);
  verifyCleanup(root, temp);
  if (liveGroups().has(run.pgid))
    throw new DriveFailure("ps still lists the server's process group");
  expectEntries(temp, run.dirs, false, "aletha verify cleanup left");
  console.log("ps: no process of the server's group is left; the run's dir is gone\n");
  driveCleanup({
    label: "once the run is cleaned, cleanup removes the copy it drove",
    temp,
    args: [],
    expected: expectedOut(false, [COPY], 2, 1),
  });
}

export default async function drive() {
  const temp = makeTempDir();
  const outside = makeTempDir();
  const env = { ...ENV, TMPDIR: temp };
  const root = seed(temp, outside);
  let run = null;
  try {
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
