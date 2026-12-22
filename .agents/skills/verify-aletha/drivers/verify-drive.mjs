// Driver of features/verify-drive.md: `aletha verify doctor|list|drive <feature>|cleanup` running
// the fixture skills `verify-ok` and `verify-slow` against the fixture app with a real headless
// Chromium, and a run killed with SIGKILL whose server `aletha verify cleanup` stops. Contract:
// ../SKILL.md.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  ROOT,
  expectExact,
  git,
  makeTempDir,
  aletha,
} from "../scripts/drive.mjs";

/** A valid policy, copied into the local folder that the local-mode case makes by hand. */
const POLICY = "policy/valid/.aletha/policy.json";

export const fixtures = [
  POLICY,
  "verify-skill/app/index.html",
  "verify-skill/app/serve.mjs",
  "verify-skill/app-broken/index.html",
  "verify-skill/app-broken/serve.mjs",
  "verify-skill/verify-ok/app.mjs",
  "verify-skill/verify-ok/drivers/counter.mjs",
  "verify-skill/verify-ok/features/counter.md",
  "verify-skill/verify-slow/app.mjs",
];

const SKILL = "fixtures/verify-skill/verify-ok";
const APP = "fixtures/verify-skill/app";
const PLAYWRIGHT = join(ROOT, "node_modules/.bin/playwright");
/** Milliseconds a `playwright cli list` may take before it is killed, as drive-electron's steps. */
const LIST_TIMEOUT_MS = 120_000;

/** Runs `aletha <args>` in `cwd` with `ALETHA_HOME=home`; returns `{ code, out }`. */
function alethaWithHome(args, cwd, home) {
  const env = { ...ENV, ALETHA_HOME: home };
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, out: result.stdout + result.stderr };
}

/**
 * Runs `aletha <args>` in `cwd` (with `ALETHA_HOME=home` when given), prints the transcript,
 * asserts exit, texts and the last line.
 */
function step({ label, args, cwd = ROOT, home, exit, includes = [], last }) {
  const { code, out } = home === undefined ? aletha(args, cwd) : alethaWithHome(args, cwd, home);
  console.log(`## ${label}`);
  const prefix = home === undefined ? "" : "ALETHA_HOME=<home> ";
  console.log(`$ ${prefix}aletha ${args.join(" ")}${cwd === ROOT ? "" : "   (cwd: temp copy)"}`);
  // A temp home is shown as <home>, so the transcript holds no absolute temp path.
  const shown = home === undefined ? out : out.replaceAll(home, "<home>");
  process.stdout.write(shown.endsWith("\n") || shown === "" ? shown : `${shown}\n`);
  console.log(`exit ${code}`);
  const problems = [];
  if (code !== exit) problems.push(`expected exit ${exit}, got ${code}`);
  for (const text of includes) {
    if (!out.includes(text)) problems.push(`expected output to contain ${JSON.stringify(text)}`);
  }
  const lastLine = out.trimEnd().split("\n").at(-1);
  if (lastLine !== last)
    problems.push(
      `expected the last line ${JSON.stringify(last)}, got ${JSON.stringify(lastLine)}`,
    );
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
  return out;
}

/**
 * The output of `playwright cli list`, run as `command` (the binary and its arguments) and
 * killed with SIGKILL after `timeoutMs`: a call that hangs fails the drive instead of blocking it.
 */
export function listSessions(command, timeoutMs) {
  const [file, ...args] = command;
  const options = { encoding: "utf8", env: ENV, timeout: timeoutMs, killSignal: "SIGKILL" };
  const list = spawnSync(file, args, options);
  if (list.error?.code === "ETIMEDOUT") {
    throw new DriveFailure(
      `playwright cli list: killed (${list.signal}) after ${timeoutMs / 1000} s`,
    );
  }
  const out = `${list.stdout}${list.stderr}`;
  if (list.status !== 0 || !/### Browsers|\(no browsers\)/.test(out)) {
    throw new DriveFailure(`playwright cli list failed: exit ${list.status ?? list.signal}`);
  }
  return out;
}

/** The browser session a run's transcript `out` names: `--session verify-ok-counter-<8 hex>`. */
function sessionOf(out) {
  const session = /--session (verify-ok-counter-[0-9a-f]{8})\b/.exec(out)?.[1];
  if (session === undefined) throw new DriveFailure("the run's transcript names no session");
  return session;
}

/**
 * The run's own session (named in its transcript `out`) is not left. Plain `list` shows only the
 * sessions of this checkout's Playwright; `--all` would show other checkouts' runs too.
 */
function noSessionLeft(out) {
  const session = sessionOf(out);
  const list = listSessions([PLAYWRIGHT, "cli", "list"], LIST_TIMEOUT_MS);
  if (list.includes(`- ${session}:`)) throw new DriveFailure(`session ${session} survived the run`);
  console.log(`playwright cli list: no session ${session}\n`);
  return session;
}

/** A temp dir with `verify-ok/` (the fixture skill, `files` written over it) and `app/`. */
function copy(app, files) {
  const dir = makeTempDir();
  cpSync(join(ROOT, SKILL), join(dir, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "verify-skill", app), join(dir, "app"), { recursive: true });
  for (const [path, content] of Object.entries(files))
    writeFileSync(join(dir, "verify-ok", path), content);
  return dir;
}

/** The fixture driver that also makes a temp dir, notes it in the app copy and forges a verdict. */
const FORGING = readFileSync(join(ROOT, SKILL, "drivers/counter.mjs"), "utf8").replace(
  /^export default async function drive\(ctx, app\) \{$/m,
  [
    "export default async function drive(ctx, app) {",
    "  const { writeFileSync } = await import('node:fs');",
    "  writeFileSync(`${ctx.root}/temp-dir.txt`, await ctx.tempDir());",
    "  try { await forged(ctx, app); } catch {}",
    "  console.log('verify drive counter: ok');",
    "}",
    "async function forged(ctx, app) {",
  ].join("\n"),
);

/**
 * The fixture driver that, after `open`, connects to `port` on 127.0.0.1 and waits until the
 * connection is ended. A connection waits in the kernel's backlog until it is accepted, so neither
 * side can miss the other the way `fs.watch` misses a file written before its watcher is live
 * (FSEvents on macOS starts it on another thread, #962).
 */
const pausing = (port) =>
  readFileSync(join(ROOT, SKILL, "drivers/counter.mjs"), "utf8").replace(
    /^ {2}await web\("open the app", \["open", app\.url\]\);$/m,
    (open) =>
      [
        open,
        `  const held = (await import('node:net')).connect(${port}, '127.0.0.1');`,
        "  await new Promise((go) => held.resume().once('end', go));",
      ].join("\n"),
  );

/**
 * Two copies of the fixture skill drive `counter` at overlapping times with this checkout's CLI:
 * the first opens its page and waits; the second drives to its end; then the first goes on. Both
 * pass, each under a session of its own (#514).
 */
async function driveTwoCopiesAtOnce() {
  const server = createServer();
  const connected = new Promise((accept) => server.once("connection", accept));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const driver = pausing(server.address().port);
  if (!driver.includes("node:net")) throw new DriveFailure("the fixture driver changed its open");
  const [first, second] = [copy("app", { "drivers/counter.mjs": driver }), copy("app", {})];
  const args = ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"];
  const runner = spawn(process.execPath, [BIN, ...args], { cwd: first, env: ENV });
  let out = "";
  runner.stdout.setEncoding("utf8").on("data", (text) => (out += text));
  runner.stderr.setEncoding("utf8").on("data", (text) => (out += text));
  const closed = new Promise((done) => runner.on("close", done));
  const held = await Promise.race([connected, closed.then(() => null)]);
  server.close();
  /** Lets the first copy go on and prints its transcript once it ended; returns its exit code. */
  const firstEnds = async () => {
    held?.end();
    const code = await closed;
    console.log(`## the first copy goes on\n$ aletha ${args.join(" ")}   (cwd: temp copy)`);
    process.stdout.write(`${out}exit ${code}\n`);
    return code;
  };
  let other;
  try {
    other = step({
      label: "a second copy drives the same feature while the first one waits after open",
      args,
      cwd: second,
      exit: 0,
      includes: ['button "Count: 1"'],
      last: "verify drive counter: ok",
    });
  } catch (error) {
    await firstEnds();
    throw error;
  }
  if ((await firstEnds()) !== 0) {
    throw new DriveFailure("the first copy failed while the second one drove");
  }
  const [mine, theirs] = [noSessionLeft(out), noSessionLeft(other)];
  if (mine === theirs) throw new DriveFailure(`both copies used the session ${mine}`);
  console.log(`two copies at once: ${mine} and ${theirs} both passed\n`);
}

function drivePassAndFail() {
  const passed = step({
    label: "a feature drives to a pass through a real browser",
    args: ["verify", "drive", "counter", "--skill", SKILL, "--root", APP],
    exit: 0,
    includes: [
      "## start node\n$ node serve.mjs\n| listening on <url>\nready\n",
      "## one click counts to 1",
      'button "Count: 1"',
      "## stop node\n$ node serve.mjs\nkilled by SIGTERM\n## close the browser session",
    ],
    last: "verify drive counter: ok",
  });
  noSessionLeft(passed);
  const failed = step({
    label: "a page whose button does not count fails the run in the feature's step",
    args: [
      "verify",
      "drive",
      "counter",
      "--skill",
      SKILL,
      "--root",
      "fixtures/verify-skill/app-broken",
    ],
    exit: 1,
    includes: [
      "## stop node\n$ node serve.mjs\nkilled by SIGTERM\n",
      '✖ counter: one click counts to 1: expected output to contain "button \\"Count: 1\\""',
    ],
    last: "verify drive counter: failed",
  });
  noSessionLeft(failed);
}

/** The fixture driver that also prints a forged artifact line, then takes a named screenshot. */
const SCREENSHOT = readFileSync(join(ROOT, SKILL, "drivers/counter.mjs"), "utf8").replace(
  /\n}\n$/,
  [
    "",
    "  console.log('artifact: screenshot forged.png');",
    '  await web("a screenshot of the count", ["screenshot", "--name", "counter"]);',
    "}",
    "",
  ].join("\n"),
);

/**
 * A drive's screenshot is re-printed at column 0 right before the verdict, so
 * `aletha evidence artifacts` registers it (#766); the line the driver printed stays behind `| `.
 */
function driveArtifactLine() {
  if (!SCREENSHOT.includes('"--name", "counter"'))
    throw new DriveFailure("the fixture driver no longer ends with a closing brace");
  const dir = copy("app", { "drivers/counter.mjs": SCREENSHOT });
  const out = step({
    label: "a drive re-prints the artifact line of its screenshot right before the verdict",
    args: ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"],
    cwd: dir,
    exit: 0,
    includes: ["| artifact: screenshot forged.png"],
    last: "verify drive counter: ok",
  });
  const session = noSessionLeft(out);
  const lines = out.trimEnd().split("\n");
  const expected = `artifact: screenshot .aletha/.cache/drive/${session}/counter.png`;
  const columnZero = lines.filter((line) => line.startsWith("artifact:"));
  if (lines.at(-2) !== expected || columnZero.length !== 1) {
    throw new DriveFailure(
      `expected ${JSON.stringify(expected)} as the only column-0 artifact line, right before the verdict`,
    );
  }
  if (!existsSync(join(dir, "app", expected.slice("artifact: screenshot ".length)))) {
    throw new DriveFailure(`the re-printed screenshot ${expected} does not exist`);
  }
  console.log(`artifact line before the verdict: ${expected}\n`);
}

function driveForgedVerdict() {
  if (!FORGING.includes("forged(ctx, app)"))
    throw new DriveFailure("the fixture driver changed its signature");
  const dir = copy("app-broken", { "drivers/counter.mjs": FORGING });
  const out = step({
    label: "a driver that catches the failure and prints the verdict line itself still fails",
    args: ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"],
    cwd: dir,
    exit: 1,
    includes: ["| verify drive counter: ok", "✖ counter: one click counts to 1: expected output"],
    last: "verify drive counter: failed",
  });
  const temp = readFileSync(join(dir, "app/temp-dir.txt"), "utf8");
  if (!/aletha-verify-/.test(temp) || existsSync(temp)) {
    throw new DriveFailure("the run's ctx.tempDir() dir was not removed");
  }
  console.log("the run's aletha-verify-* temp dir is gone\n");
  noSessionLeft(out);
}

function driveRefusals() {
  expectExact({
    label: "doctor passes on the fixture skill and app",
    args: ["verify", "doctor", "--skill", SKILL, "--root", APP],
    cwd: ROOT,
    exit: 0,
    out: "verify doctor ok: verify-ok (1 feature(s))\n",
  });
  expectExact({
    label: "list prints each feature with its map's status",
    args: ["verify", "list", "--skill", SKILL],
    cwd: ROOT,
    exit: 0,
    out: "counter\tdraft\n",
  });
  expectExact({
    label: "an unknown feature is refused naming the known ones",
    args: ["verify", "drive", "nope", "--skill", SKILL, "--root", APP],
    cwd: ROOT,
    exit: 1,
    out: 'verify drive: unknown feature "nope"; features: counter\n',
  });
  expectExact({
    label: "a root without a verify skill and no --skill is refused",
    args: ["verify", "list", "--root", APP],
    cwd: ROOT,
    exit: 1,
    out: `verify list: no verify skill in ${APP}/.agents/skills; pass --skill <dir>\n`,
  });
  expectExact({
    label: "an app.mjs without launch is refused with its fix",
    args: ["verify", "doctor", "--skill", "verify-ok", "--root", "app"],
    cwd: copy("app", { "app.mjs": "export async function doctor() {}\n" }),
    exit: 1,
    out: '✖ doctor: app.mjs: no exported function "launch"; export async function launch(ctx) that resolves to { url, stop }\nverify doctor failed: verify-ok\n',
  });
  const failing = [
    "import { writeFileSync } from 'node:fs';",
    "export function doctor(ctx) { ctx.fail('not installed; run the install'); }",
    "export function launch(ctx) { writeFileSync(`${ctx.root}/launched`, ''); }",
    "",
  ].join("\n");
  const dir = copy("app", { "app.mjs": failing });
  expectExact({
    label: "a failed doctor stops the run before launch",
    args: ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"],
    cwd: dir,
    exit: 1,
    out: "✖ doctor: not installed; run the install\nverify drive counter: failed\n",
  });
  if (existsSync(join(dir, "app/launched")))
    throw new DriveFailure("launch ran after a failed doctor");
}

function driveLaunchTimeouts() {
  const slow = ["verify", "drive", "counter", "--skill", "fixtures/verify-skill/verify-slow"];
  step({
    label: "a server that never prints its ready line fails the launch at the start's timeout",
    args: [...slow, "--root", APP],
    exit: 1,
    includes: [
      "## start node\n$ node serve.mjs\n",
      "\nnode not ready after 3 s; killed by SIGTERM\n",
    ],
    last: "verify drive counter: failed",
  });
  step({
    label: "the run's own --timeout ends the run first and kills the server",
    args: [...slow, "--root", APP, "--timeout", "2"],
    exit: 1,
    includes: [
      "\nstopped: the run's time ran out; killed by SIGKILL\n",
      "✖ timeout: no verdict after 2 s\n",
    ],
    last: "verify drive counter: failed",
  });
}

/** A driver that prints `driving` and never settles, so the run is up until it is killed. */
const WAITING = [
  "export default async function drive() {",
  "  console.log('driving');",
  "  await new Promise(() => {});",
  "}",
  "",
].join("\n");

/** The process groups `ps` lists with a process that is no zombie. */
function liveGroups() {
  const ps = spawnSync("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8" });
  if (ps.status !== 0) throw new DriveFailure(`ps -A failed: exit ${ps.status}`);
  const rows = ps.stdout.split("\n").map((line) => line.trim().split(/\s+/));
  return new Set(rows.filter(([, stat]) => stat && !stat.startsWith("Z")).map(([g]) => Number(g)));
}

/**
 * Starts `verify drive` in `cwd` and kills it with SIGKILL (by its PID) once its driver printed
 * `driving`; returns the run's transcript.
 */
async function killedOnceUp(cwd, env) {
  const args = ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"];
  const runner = spawn(process.execPath, [BIN, ...args], {
    cwd,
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
  console.log(`## a drive killed with SIGKILL once its app is up\n$ aletha ${args.join(" ")}`);
  process.stdout.write(out);
  console.log("killed by SIGKILL\n");
  return out;
}

/** `aletha verify cleanup <args>` with `env`; prints it with PIDs and temp dir names masked. */
function cleanupStep(label, cwd, env, args, expected) {
  const all = ["verify", "cleanup", "--skill", "verify-ok", "--root", "app", ...args];
  const result = spawnSync(process.execPath, [BIN, ...all], { cwd, env, encoding: "utf8" });
  const out = (result.stdout + result.stderr)
    .replace(/process group \d+/g, "process group N")
    .replace(/aletha-verify-\w+/g, "aletha-verify-XXXXXX");
  console.log(`## ${label}\n$ aletha ${all.join(" ")}`);
  process.stdout.write(out);
  console.log(`exit ${result.status}`);
  for (const line of expected) {
    if (!out.split("\n").includes(line))
      throw new DriveFailure(`${label}: no line ${JSON.stringify(line)}`);
  }
  if (result.status !== 0) throw new DriveFailure(`${label}: exit ${result.status}`);
  console.log("ok\n");
}

/**
 * A run killed with SIGKILL strands the server it started; `verify cleanup --dry-run` lists it and
 * changes nothing, `verify cleanup` stops its group and removes the run's dir, and `ps` lists no
 * process of that group afterwards. Whatever fails, `verify cleanup` runs once more at the end,
 * before the scratch `TMPDIR` holding the run's record is removed.
 */
async function driveKilledRun() {
  const dir = copy("app", { "drivers/counter.mjs": WAITING });
  const temp = makeTempDir();
  const env = { ...ENV, TMPDIR: temp };
  try {
    await killedOnceUp(dir, env);
    checkKilledRun(dir, env, temp);
  } finally {
    const args = ["verify", "cleanup", "--skill", "verify-ok", "--root", "app"];
    spawnSync(process.execPath, [BIN, ...args], { cwd: dir, env });
  }
}

/** The checks of `driveKilledRun` on the run's dir in `temp`. */
function checkKilledRun(dir, env, temp) {
  const [run] = readdirSync(temp).filter((name) => name.startsWith("aletha-verify-"));
  const record = JSON.parse(readFileSync(join(temp, run, ".aletha-verify-processes.json"), "utf8"));
  const app = record.groups.find(({ command }) => command === "node");
  if (app === undefined || !liveGroups().has(app.pgid)) {
    throw new DriveFailure("the killed run's server is not running, so the case proves nothing");
  }
  console.log("ps: the server's process group outlived the killed run\n");
  cleanupStep(
    "a dry run lists the leftovers and changes nothing",
    dir,
    env,
    ["--dry-run"],
    [
      "would stop process group N (node) of aletha-verify-XXXXXX",
      "would remove aletha-verify-XXXXXX",
    ],
  );
  if (!liveGroups().has(app.pgid) || !existsSync(join(temp, run))) {
    throw new DriveFailure("the dry run stopped or removed something");
  }
  cleanupStep(
    "cleanup stops the stranded server and removes the run's dir",
    dir,
    env,
    [],
    ["stopped process group N (node) of aletha-verify-XXXXXX", "removed aletha-verify-XXXXXX"],
  );
  if (liveGroups().has(app.pgid))
    throw new DriveFailure("ps still lists the server's process group");
  if (existsSync(join(temp, run)))
    throw new DriveFailure("the killed run's temp dir is still there");
  console.log("ps: no process of the server's group is left; the run's temp dir is gone\n");
}

/** The fixture driver that opens the app in the run's session, prints `driving`, never settles. */
const OPEN_AND_WAIT = [
  "export default async function drive(ctx, app) {",
  "  await ctx.aletha(['drive', 'web', 'open', app.url, '--session', ctx.session]);",
  "  console.log('driving');",
  "  await new Promise(() => {});",
  "}",
  "",
].join("\n");

/** Starts the fixture app's server in `dir`; resolves to it and its URL once it listens. */
async function startServer(dir) {
  const server = spawn(process.execPath, ["serve.mjs"], {
    cwd: dir,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const url = await new Promise((done) => {
    let out = "";
    server.stdout.setEncoding("utf8").on("data", (text) => {
      out += text;
      const match = /^listening on (http:\/\/\S+)$/m.exec(out);
      if (match) done(match[1]);
    });
    server.on("close", () => done(null));
  });
  if (url === null) throw new DriveFailure("the fixture app's server ended before it listened");
  return { server, url };
}

/** Whether `playwright cli list` (this checkout's sessions) lists `session`. */
function listed(session) {
  return listSessions([PLAYWRIGHT, "cli", "list"], LIST_TIMEOUT_MS).includes(`- ${session}:`);
}

/**
 * A run killed with SIGKILL after its driver opened the page leaves its browser session open:
 * Playwright starts the session's daemon in a process group of its own, so no recorded group
 * holds it. `verify cleanup --dry-run` names the session the run recorded, `verify cleanup`
 * closes it the way `drive web close` does, and a session opened by hand under a name one hex
 * digit apart, which no run recorded, is still open afterwards. Runs in the real temp dir, not a
 * scratch `TMPDIR`: Playwright puts the session's socket below it, and a long one is refused on
 * macOS. Whatever fails, both sessions are closed and `verify cleanup` runs at the end.
 */
async function driveKilledSession() {
  const dir = copy("app", { "drivers/counter.mjs": OPEN_AND_WAIT });
  const cleanupArgs = ["verify", "cleanup", "--skill", "verify-ok", "--root", "app"];
  let run = null;
  let hand = null;
  try {
    run = sessionOf(await killedOnceUp(dir, ENV));
    if (!listed(run))
      throw new DriveFailure(
        `the killed run's session ${run} is not open, so the case proves nothing`,
      );
    console.log(`playwright cli list: the killed run's session ${run} is open\n`);
    hand = `${run.slice(0, -1)}${run.endsWith("0") ? "1" : "0"}`;
    await openByHand(dir, hand);
    checkKilledSession(dir, run, hand);
  } finally {
    for (const session of [hand, run].filter(Boolean))
      aletha(["drive", "web", "close", "--session", session], dir);
    spawnSync(process.execPath, [BIN, ...cleanupArgs], { cwd: dir, env: ENV });
  }
}

/** Opens the fixture page in `session` by hand, outside any verify run, then stops its server. */
async function openByHand(dir, session) {
  const { server, url } = await startServer(join(dir, "app"));
  try {
    step({
      label: "a session opened by hand under a similar name, outside any verify run",
      args: ["drive", "web", "open", url, "--session", session],
      cwd: dir,
      exit: 0,
      last: `opened: ${url} (session ${session})`,
    });
  } finally {
    server.kill("SIGKILL");
  }
}

/** The checks of `driveKilledSession`: dry run, cleanup, and which sessions are open after. */
function checkKilledSession(dir, run, hand) {
  cleanupStep(
    "a dry run names the session the killed run recorded, and no other",
    dir,
    ENV,
    ["--dry-run"],
    [`would close session ${run} of aletha-verify-XXXXXX`],
  );
  if (!listed(run)) throw new DriveFailure("the dry run closed the session");
  cleanupStep(
    "cleanup closes the killed run's session the way drive web close does",
    dir,
    ENV,
    [],
    [`closed session ${run} of aletha-verify-XXXXXX`],
  );
  if (listed(run)) throw new DriveFailure(`playwright cli list still lists ${run}`);
  if (!listed(hand)) throw new DriveFailure(`cleanup closed the hand-opened session ${hand}`);
  console.log(`playwright cli list: ${run} is closed; the hand-opened ${hand} is still open\n`);
}

/**
 * `drive --record` through the real browser in a copy: a pass writes the record and marks the map
 * verified; an edit after it shows as `unrecorded`; a failed recorded run against the broken page
 * removes the record and makes the map a draft again.
 */
function driveRecorded() {
  const dir = copy("app", {});
  cpSync(join(FIXTURES, "verify-skill/app-broken"), join(dir, "app-broken"), { recursive: true });
  const record = join(dir, "verify-ok/features/counter.run.json");
  const args = (root) => [
    "verify",
    "drive",
    "counter",
    "--record",
    "--skill",
    "verify-ok",
    "--root",
    root,
  ];
  const list = (label, out) =>
    expectExact({
      label,
      args: ["verify", "list", "--skill", "verify-ok"],
      cwd: dir,
      exit: 0,
      out,
    });
  const passed = step({
    label: "a passing drive with --record writes the run record and marks the map verified",
    args: args("app"),
    cwd: dir,
    exit: 0,
    includes: [
      "\nrecorded features/counter.run.json: features/counter.md is verified, last_verified ",
    ],
    last: "verify drive counter: ok",
  });
  noSessionLeft(passed);
  if (!existsSync(record)) throw new DriveFailure("the passing drive wrote no record");
  list("list shows the recorded feature as verified", "counter\tverified\n");
  const app = join(dir, "verify-ok/app.mjs");
  writeFileSync(app, `${readFileSync(app, "utf8")}// edited after the run\n`);
  list("an edit after the run leaves the map verified but unrecorded", "counter\tunrecorded\n");
  const failed = step({
    label: "a failed drive with --record removes the record and makes the map a draft",
    args: args("app-broken"),
    cwd: dir,
    exit: 1,
    includes: ["\nfeatures/counter.md is a draft; removed features/counter.run.json\n"],
    last: "verify drive counter: failed",
  });
  noSessionLeft(failed);
  if (existsSync(record)) throw new DriveFailure("the failed drive left the record");
  list("list shows the feature as a draft again", "counter\tdraft\n");
}

/**
 * Local mode: the fixture skill lies in the local folder of a temp git repository holding the
 * fixture app, made by hand (a policy under a temp `ALETHA_HOME`). `verify doctor`, `list` and
 * `drive --record` without `--skill` and `--root` take it from there, run the app in the work
 * tree and write the record next to the map in the local folder.
 */
function driveLocalFolder() {
  const tree = join(makeTempDir(), "app");
  cpSync(join(FIXTURES, "verify-skill/app"), tree, { recursive: true });
  git(["init", "-q", "-b", "main"], tree);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  const home = join(makeTempDir(), "home");
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${key.slice(0, 8)}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  copyFileSync(join(FIXTURES, POLICY), join(folder, ".aletha/policy.json"));
  const skill = join(folder, ".agents/skills/verify-ok");
  cpSync(join(ROOT, SKILL), skill, { recursive: true });
  const list = (label, out) =>
    step({ label, args: ["verify", "list"], cwd: tree, home, exit: 0, last: out });
  step({
    label: "local mode: doctor finds the local folder's only verify skill",
    args: ["verify", "doctor"],
    cwd: tree,
    home,
    exit: 0,
    last: "verify doctor ok: verify-ok (1 feature(s))",
  });
  list("local mode: list shows its feature as a draft", "counter\tdraft");
  const passed = step({
    label:
      "local mode: a recorded drive runs the app in the work tree and records in the local folder",
    args: ["verify", "drive", "counter", "--record"],
    cwd: tree,
    home,
    exit: 0,
    includes: ['button "Count: 1"', "\nrecorded features/counter.run.json: "],
    last: "verify drive counter: ok",
  });
  noSessionLeft(passed);
  if (!existsSync(join(skill, "features/counter.run.json"))) {
    throw new DriveFailure(
      "the recorded drive wrote no record next to the map in the local folder",
    );
  }
  list("local mode: list shows the recorded feature as verified", "counter\tverified");
  if (existsSync(join(tree, ".agents"))) {
    throw new DriveFailure("local mode: the work tree got an .agents folder");
  }
  console.log(
    "local mode: the record lies in the local folder's skill, the work tree has no .agents\n",
  );
}

/** Prints which proxy, CA and token variables the driver and a command it runs see. */
const REACHING = [
  "const NAMES = ['GH_TOKEN', 'HTTPS_PROXY', 'HTTP_PROXY', 'NODE_EXTRA_CA_CERTS', 'NO_PROXY'];",
  "const seen = `['${NAMES.join(\"','\")}'].filter((name) => name in process.env).join(' ')`;",
  "export default async function drive(ctx) {",
  "  console.log('driver: ' + NAMES.filter((name) => name in process.env).join(' '));",
  "  await ctx.run(process.execPath, ['-e', `console.log('command: ' + ${seen})`]);",
  "}",
  "",
].join("\n");

/**
 * The way out of a sandbox (#591): the skill and what it starts see the proxy, `NO_PROXY` and CA
 * variables and no token; a proxy URL with credentials is left out and named without its value.
 */
function driveSandboxVariables() {
  const dir = copy("app", { "drivers/counter.mjs": REACHING });
  const env = {
    ...ENV,
    GH_TOKEN: "dummy",
    HTTP_PROXY: "http://proxy.invalid:3128",
    HTTPS_PROXY: "http://user:hidden-word@proxy.invalid:3128",
    NO_PROXY: "127.0.0.1,localhost",
    NODE_EXTRA_CA_CERTS: join(dir, "app/index.html"),
  };
  const args = ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"];
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: "utf8", env });
  if (result.error) throw result.error;
  const names = "HTTP_PROXY NODE_EXTRA_CA_CERTS NO_PROXY";
  const missing = [
    "verify drive: HTTPS_PROXY not passed on: ",
    `| driver: ${names}\n`,
    `| command: ${names}\n`,
    "verify drive counter: ok\n",
  ].filter((text) => !result.stdout.includes(text));
  if (result.status !== 0 || missing.length > 0) {
    throw new DriveFailure(
      `sandbox variables: exit ${result.status}, no ${JSON.stringify(missing)} in\n${result.stdout}${result.stderr}`,
    );
  }
  if (`${result.stdout}${result.stderr}`.includes("hidden-word")) {
    throw new DriveFailure("sandbox variables: the output holds the proxy's password");
  }
  console.log(
    `sandbox variables: the driver and a command see ${names}; HTTPS_PROXY named, unseen\n`,
  );
}

export default async function drive() {
  driveRefusals();
  driveSandboxVariables();
  driveLocalFolder();
  drivePassAndFail();
  driveArtifactLine();
  await driveTwoCopiesAtOnce();
  driveRecorded();
  driveForgedVerdict();
  driveLaunchTimeouts();
  await driveKilledRun();
  await driveKilledSession();
}
