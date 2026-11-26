// Driver of features/drive-electron.md: every verb of `aletha drive web` against the real
// Electron reference fixture (fixtures/reference/electron/), attached with
// `aletha drive web attach`. Contract: ../SKILL.md. The driver starts the app hidden with a
// DevTools port the system picks, reads the port from Electron's `DevTools listening` line, and
// stops the app itself, by PID. Needs the fixture's install and Electron's binary; never
// downloads: without them it fails at once and names the command.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, rmdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { BIN, DriveFailure, ENV, FIXTURES, ROOT, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = [
  "reference/electron/package.json",
  "reference/electron/pnpm-lock.yaml",
  "reference/electron/main.js",
  "reference/electron/preload.cjs",
  "reference/electron/index.html",
  "reference/electron/renderer.js",
];

const APP = join(FIXTURES, "reference/electron");
const ELECTRON = join(APP, "node_modules/electron");
const INSTALL = "pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts";
const DOWNLOAD = "pnpm --dir fixtures/reference/electron exec install-electron";
/** A session of this run only; printed as `<session>`. */
const SESSION = `drive-electron-${process.pid}`;
/** Where `aletha drive web` keeps the session's files by default. */
const OUT = join(ROOT, ".aletha/.cache/drive", SESSION);
const SHOWN_OUT = ".aletha/.cache/drive/<session>";
/** The CLI's environment: no fake Playwright and no Playwright test hooks from the caller. */
const DRIVE_ENV = Object.fromEntries(
  Object.entries(ENV).filter(
    ([key]) => !/^(ALETHA_PLAYWRIGHT$|PWTEST_|PLAYWRIGHT_CLI_SESSION$)/.test(key),
  ),
);
/** How long the app may take to print its DevTools line, and to end after SIGTERM. */
const APP_WAIT_MS = 30_000;
/** How long one CLI call may take before the driver kills it. */
const STEP_TIMEOUT_MS = 120_000;
const OUTPUT_LINES = 40;
const PNG_SIGNATURE = "89504e47";
const WEBM_SIGNATURE = "1a45dfa3";
const ZIP_SIGNATURE = "504b0304";
/**
 * The size of the video Playwright writes when no frame arrived: what a hidden window recorded
 * after one screenshot before `attach` kept focus emulation on (docs/architecture/drive.md).
 */
const EMPTY_VIDEO_BYTES = 1530;

/** Fails unless the fixture is installed and Electron's binary is there; returns the binary. */
function checkInstall() {
  if (!existsSync(join(ELECTRON, "install.js"))) {
    throw new DriveFailure(`the fixture is not installed: run \`${INSTALL}\` first`);
  }
  const pathFile = join(ELECTRON, "path.txt");
  const binary = existsSync(pathFile) && join(ELECTRON, "dist", readFileSync(pathFile, "utf8"));
  if (!binary || !statSync(binary, { throwIfNoEntry: false })?.isFile()) {
    throw new DriveFailure(`Electron's binary is missing: run \`${DOWNLOAD}\` first`);
  }
  return binary;
}

/**
 * What a transcript shows instead of a value of this run or machine; `devToolsEndpoint` adds
 * endpoint and port.
 */
const standIns = [
  [SESSION, "<session>"],
  [ROOT, "<repo>"],
];

/** A counter value of `metrics`, in its own line and in the over-budget line: shown as `<n>`. */
const COUNTER_LINE =
  /^(Documents|Frames|JSEventListeners|LayoutObjects|Nodes|Resources|JSHeapUsedSize|JSHeapTotalSize) \d+$/gm;
const OVER_BUDGET = /(\w+) is \d+ \(max /g;

/**
 * Replaces the run's port and session name and every counter value, so transcripts are identical
 * between runs.
 */
const stable = (text) =>
  standIns
    .toSorted(([a], [b]) => b.length - a.length)
    .reduce((shown, [value, standIn]) => shown.replaceAll(value, standIn), text)
    .replace(COUNTER_LINE, "$1 <n>")
    .replace(OVER_BUDGET, "$1 is <n> (max ");

/** The last lines of the app's own output, for a failure message. */
const tail = (app) => app.output.trim().split("\n").slice(-OUTPUT_LINES).join("\n");

/** Resolves to `value` after `ms`; the timer does not keep the process alive. */
const deadline = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value).unref());

/**
 * Starts the app hidden with a DevTools port the system picks and a fresh profile; on Linux
 * without a display under `xvfb-run -a`. Returns `{ child, profile, output, exited, closed }` at
 * once: `exited` resolves with the exit code or signal of the started process, `closed` once
 * every process that inherited its output (the app's helpers) is gone too.
 */
function launch(binary) {
  const profile = makeTempDir();
  const args = [APP, "--hidden", "--remote-debugging-port=0", `--user-data-dir=${profile}`];
  const headless = process.platform === "linux" && !process.env.DISPLAY;
  const [command, argv] = headless ? ["xvfb-run", ["-a", binary, ...args]] : [binary, args];
  const env = Object.fromEntries(
    Object.entries(ENV).filter(([key]) => key !== "ELECTRON_RUN_AS_NODE"),
  );
  const child = spawn(command, argv, { cwd: APP, env, stdio: ["ignore", "pipe", "pipe"] });
  const app = { child, binary, profile, headless, output: "" };
  app.exited = new Promise((resolve) => {
    child.once("error", (error) => {
      const fix = headless ? "; install it (Debian, Ubuntu: `sudo apt-get install xvfb`)" : "";
      app.spawnError = `could not start ${headless ? "xvfb-run" : "Electron"}: ${error.message}${fix}`;
      resolve("not started");
    });
    child.once("exit", (code, signal) => resolve(code ?? signal));
  });
  app.closed = new Promise((resolve) => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  child.stdout.on("data", (chunk) => (app.output += chunk));
  child.stderr.on("data", (chunk) => (app.output += chunk));
  return app;
}

/**
 * The endpoint `http://127.0.0.1:<port>` from the app's stderr line
 * `DevTools listening on ws://127.0.0.1:<port>/…`, taken when the line arrives on the stream.
 */
async function devToolsEndpoint(app) {
  const listening = new Promise((resolve) => {
    let seen = "";
    const onData = (chunk) => {
      seen += chunk;
      const port = /^DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//m.exec(seen)?.[1];
      if (port === undefined) return;
      app.child.stderr.off("data", onData);
      resolve(port);
    };
    app.child.stderr.on("data", onData);
  });
  const port = await Promise.race([
    listening,
    app.exited.then((code) => ({ failure: `Electron ended (${code}) before DevTools listened` })),
    deadline(APP_WAIT_MS, { failure: `no "DevTools listening" line in ${APP_WAIT_MS / 1000} s` }),
  ]);
  if (app.spawnError !== undefined) throw new DriveFailure(app.spawnError);
  if (typeof port !== "string") throw new DriveFailure(`${port.failure}\n${tail(app)}`);
  const endpoint = `http://127.0.0.1:${port}`;
  standIns.push(
    [endpoint, "<endpoint>"],
    [`--remote-debugging-port=${port}`, "--remote-debugging-port=<port>"],
  );
  return { endpoint, port };
}

/**
 * Runs `command args` in ROOT without blocking the app's output; resolves to `{ code, out }`. A
 * command still running after STEP_TIMEOUT_MS is killed and counts as failed (exit 1 and a line
 * that says so), so that a step that hangs ends the drive and the clean-up runs.
 */
function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const options = { cwd: ROOT, env, timeout: STEP_TIMEOUT_MS, killSignal: "SIGKILL" };
    const child = spawn(command, args, options);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.once("error", reject);
    child.once("close", (code, signal) => {
      const killed =
        signal === null ? "" : `killed (${signal}) after ${STEP_TIMEOUT_MS / 1000} s\n`;
      resolve({ code: code ?? 1, out: out + err + killed });
    });
  });
}

/** What is wrong with a step's result: exit code, missing lines, more than one line. */
function problemsOf({ code, out }, { exit, includes, oneLine }) {
  const problems = [];
  if (code !== exit) problems.push(`expected exit ${exit}, got ${code}`);
  for (const text of includes) {
    if (!stable(out).includes(text)) problems.push(`expected output to contain "${text}"`);
  }
  if (oneLine && (out.trimEnd().split("\n").length !== 1 || /^\s+at\s/m.test(out))) {
    problems.push("expected exactly one line without a stack frame");
  }
  return problems;
}

/**
 * Runs `aletha drive web <args> --session <session>`, prints the stable transcript and asserts
 * the exit code, the lines in `includes`, the patterns in `matches`, and with `oneLine` that the
 * output is one line without a stack frame. A transcript that still names the run's port or
 * profile fails the step.
 */
async function step(app, { label, args, exit = 0, includes = [], matches = [], oneLine = false }) {
  const argv = ["drive", "web", ...args, "--session", SESSION];
  const result = await run(process.execPath, [BIN, ...argv], DRIVE_ENV);
  const shown = argv.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg));
  const { code, out } = result;
  const transcript = stable(out.endsWith("\n") || out === "" ? out : `${out}\n`);
  console.log(`## ${label}`);
  console.log(stable(`$ aletha ${shown.join(" ")}`));
  process.stdout.write(transcript);
  console.log(`exit ${code}`);
  const problems = problemsOf(result, { exit, includes, oneLine });
  for (const pattern of matches) {
    if (!pattern.test(transcript)) problems.push(`expected output to match ${pattern}`);
  }
  if ([`:${app.port}`, basename(app.profile)].some((value) => transcript.includes(value))) {
    problems.push("the transcript names the run's port or profile");
  }
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
}

/** Attach, snapshot, click, fill, press, type and console against the app's real page. */
async function drivePage(app) {
  await step(app, {
    label: "attach drives the Electron app the driver started",
    args: ["attach", app.endpoint],
    includes: ["attached: <endpoint> (session <session>)\n"],
  });
  await step(app, {
    label: "snapshot shows the window, the version from the main process (IPC) and the counter",
    args: ["snapshot"],
    includes: ['heading "Aletha reference app"', "Electron 45.4.1", 'button "Count: 0"'],
  });
  await step(app, {
    label: "click the counter",
    args: ["click", "#counter"],
    includes: ["ok: click #counter"],
  });
  await step(app, {
    label: "the counter shows one click",
    args: ["snapshot"],
    includes: ['button "Count: 1"'],
  });
  await step(app, { label: "fill the todo input", args: ["fill", "#new-todo", "Buy milk"] });
  await step(app, { label: "press Enter adds the todo", args: ["press", "Enter"] });
  await step(app, { label: "click focuses the todo input", args: ["click", "#new-todo"] });
  await step(app, { label: "type goes to the focused input", args: ["type", "Walk the dog"] });
  await step(app, { label: "press Enter adds the second todo", args: ["press", "Enter"] });
  await step(app, {
    label: "the list shows both todos, one list item each",
    args: ["snapshot"],
    matches: [/- listitem \[ref=e\d+\]: Buy milk\n\s+- listitem \[ref=e\d+\]: Walk the dog\n/],
  });
  await step(app, {
    label: "console lists the message the page logged before the attach",
    args: ["console"],
    includes: ["[INFO] reference app ready"],
  });
}

/** The first four bytes of `file` in the output directory, as hex. */
const magicOf = (file) => readFileSync(join(OUT, file)).subarray(0, 4).toString("hex");

/** A screenshot of the hidden window: before perf, video and trace on purpose (it froze them once). */
async function driveScreenshot(app) {
  await step(app, {
    label: "screenshot of the hidden window, before video and trace",
    args: ["screenshot"],
    includes: [`artifact: screenshot ${SHOWN_OUT}/screenshot-1.png`],
  });
  const png = magicOf("screenshot-1.png");
  if (png !== PNG_SIGNATURE) throw new DriveFailure(`screenshot is no PNG (starts with ${png})`);
  console.log(`screenshot-1.png starts with ${png}: PNG\n`);
}

/** Chrome's trace format: JSON whose non-empty `traceEvents` hold the dispatch of a click. */
function checkPerf(file) {
  let trace;
  try {
    trace = JSON.parse(readFileSync(join(OUT, file), "utf8"));
  } catch {
    throw new DriveFailure(`${file} is no JSON`);
  }
  const events = trace?.traceEvents;
  if (!Array.isArray(events) || events.length === 0) {
    throw new DriveFailure(`${file} has no traceEvents`);
  }
  const isClick = (event) => event?.name === "EventDispatch" && event.args?.data?.type === "click";
  if (!events.some(isClick)) {
    throw new DriveFailure(`${file} holds no EventDispatch event of type click`);
  }
  console.log(
    `${file} parses as JSON; its traceEvents hold an EventDispatch event of type click\n`,
  );
}

/**
 * Chrome's performance trace around a click, and the app's counters against two budgets. Before
 * video and trace on purpose: `metrics` opens and detaches a CDP session of its own, and the
 * frames those two record afterwards show that the focus emulation of `attach` is still on.
 */
async function drivePerf(app) {
  await step(app, {
    label: "perf start",
    args: ["perf", "start"],
    includes: [`recording: perf ${SHOWN_OUT}/perf-1.json`],
  });
  await step(app, { label: "click while Chrome traces", args: ["click", "#counter"] });
  await step(app, {
    label: "perf stop writes one JSON file",
    args: ["perf", "stop"],
    includes: [`artifact: perf ${SHOWN_OUT}/perf-1.json`],
  });
  checkPerf("perf-1.json");
  await step(app, {
    label: "metrics with a budget above the app's node count exits 0",
    args: ["metrics", "--max", "Nodes=100000"],
    matches: [/^Documents <n>\nFrames <n>\nJSEventListeners <n>\nLayoutObjects <n>\nNodes <n>\n/],
  });
  await step(app, {
    label: "metrics with a budget below it exits 1 naming the counter",
    args: ["metrics", "--max", "Nodes=1"],
    exit: 1,
    includes: ["drive web: metric over --max: Nodes is <n> (max 1)\n"],
  });
}

/**
 * The WebM header (EBML magic `1a 45 df a3`, then the DocType element `42 82 84 "webm"`), and
 * more bytes than a recording without a single frame has.
 */
function checkWebm(file) {
  const head = readFileSync(join(OUT, file)).subarray(0, 64);
  const magic = head.subarray(0, 4).toString("hex");
  if (magic !== WEBM_SIGNATURE) {
    throw new DriveFailure(`${file} is no EBML file (starts with ${magic})`);
  }
  if (!head.includes(Buffer.from([0x42, 0x82, 0x84, ...Buffer.from("webm")]))) {
    throw new DriveFailure(`${file} has no DocType webm in its EBML header`);
  }
  if (statSync(join(OUT, file)).size <= EMPTY_VIDEO_BYTES) {
    throw new DriveFailure(
      `${file} is a recording without frames (at most ${EMPTY_VIDEO_BYTES} bytes): the hidden window stopped painting after the screenshot`,
    );
  }
  console.log(
    `${file} starts with ${magic}, has DocType webm and is larger than a recording without frames: WebM\n`,
  );
}

/** The chapter file: the video's name and the one title. */
function checkChapters(file, title) {
  const chapters = JSON.parse(readFileSync(join(OUT, file), "utf8"));
  const titles = chapters.chapters?.map((chapter) => chapter.title);
  if (chapters.schema !== 1 || chapters.video !== "video-1.webm" || String(titles) !== title) {
    throw new DriveFailure(`${file}: expected schema 1, video-1.webm and the chapter ${title}`);
  }
  console.log(`${file}: schema 1, video-1.webm, chapter ${title}\n`);
}

/** A video with one chapter around a click. */
async function driveVideo(app) {
  await step(app, {
    label: "video start records the hidden window",
    args: ["video", "start"],
    includes: [`recording: video ${SHOWN_OUT}/video-1.webm`],
  });
  await step(app, {
    label: "video chapter shows a chapter card",
    args: ["video", "chapter", "Counter"],
    includes: ["ok: video chapter Counter"],
  });
  await step(app, { label: "click while recording", args: ["click", "#counter"] });
  await step(app, {
    label: "video stop writes the video and its chapter file",
    args: ["video", "stop"],
    includes: [
      `artifact: video ${SHOWN_OUT}/video-1.webm\nchapters: ${SHOWN_OUT}/video-1.chapters.json\nchapter: Counter\n`,
    ],
  });
  checkWebm("video-1.webm");
  checkChapters("video-1.chapters.json", "Counter");
}

/** The file names in a zip's central directory, read with Node builtins. */
function zipEntries(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new DriveFailure("trace zip: no end of central directory");
  const names = [];
  let offset = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new DriveFailure("trace zip: broken central directory");
    }
    const nameLength = buffer.readUInt16LE(offset + 28);
    names.push(buffer.toString("utf8", offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return names;
}

/** True for a screencast frame in a Playwright trace zip: an entry below `screencast/`. */
const isFrame = (name) => name.startsWith("screencast/") && name.length > "screencast/".length;

/** A trace around a click: one zip with `trace.trace` and at least one screencast frame. */
async function driveTrace(app) {
  await step(app, {
    label: "trace start",
    args: ["trace", "start"],
    includes: [`recording: trace ${SHOWN_OUT}/trace-1.zip`],
  });
  await step(app, { label: "click while tracing", args: ["click", "#counter"] });
  await step(app, {
    label: "trace stop writes one zip",
    args: ["trace", "stop"],
    includes: [`artifact: trace ${SHOWN_OUT}/trace-1.zip`],
  });
  const zip = readFileSync(join(OUT, "trace-1.zip"));
  const magic = zip.subarray(0, 4).toString("hex");
  if (magic !== ZIP_SIGNATURE)
    throw new DriveFailure(`trace-1.zip is no zip (starts with ${magic})`);
  const names = zipEntries(zip);
  if (!names.includes("trace.trace")) throw new DriveFailure("trace-1.zip lists no trace.trace");
  if (!names.some(isFrame)) {
    throw new DriveFailure(
      "trace-1.zip lists no screencast frame: the hidden window stopped painting after the screenshot",
    );
  }
  console.log(
    `trace-1.zip starts with ${magic}; its central directory lists trace.trace and at least one entry below screencast/: zip\n`,
  );
  await step(app, {
    label: "the counter shows the four clicks",
    args: ["snapshot"],
    includes: ['button "Count: 4"'],
  });
}

/** `close` ends the session; the app runs on and still answers on its DevTools port. */
async function driveClose(app) {
  await step(app, {
    label: "close ends the session",
    args: ["close"],
    includes: ["closed: session <session>\n"],
  });
  const answer = await fetch(`${app.endpoint}/json/version`).then(
    (response) => response.status,
    (error) => `no answer (${error.message})`,
  );
  if (app.child.exitCode !== null || app.child.signalCode !== null || answer !== 200) {
    throw new DriveFailure(`close did not leave the app running: /json/version gave ${answer}`);
  }
  console.log("the app's process is alive and GET <endpoint>/json/version answers 200\n");
  await step(app, {
    label: "an action after close exits 1 with one line naming open and attach",
    args: ["click", "#counter"],
    exit: 1,
    oneLine: true,
    includes: [
      'drive web: session "<session>" is not open; run `aletha drive web open <url> --session <session>` or `aletha drive web attach <endpoint> --session <session>`',
    ],
  });
}

/** `{ pid, command }` of every process whose command line carries this run's profile. */
function profileProcesses(app) {
  const ps = spawnSync("ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8" });
  if (ps.status !== 0) throw new DriveFailure(`ps exited ${ps.status}`);
  return ps.stdout
    .split("\n")
    .filter((line) => line.includes(basename(app.profile)))
    .map((line) => {
      const [pid, ...command] = line.trim().split(/\s+/);
      return { pid: Number(pid), command: command.join(" ") };
    });
}

/**
 * The PID of Electron's main process. It is the process the driver started, except under
 * `xvfb-run`, which is its parent: there it is the one process started from the binary with this
 * run's profile that is no helper (helpers carry `--type=`).
 */
function mainPid(app) {
  if (!app.headless) return app.child.pid;
  const main = profileProcesses(app).filter(
    (p) => p.command.startsWith(app.binary) && !p.command.includes(" --type="),
  );
  if (main.length !== 1) {
    throw new DriveFailure(`expected one Electron main process, found ${main.length}`);
  }
  return main[0].pid;
}

/** Stops the app with SIGTERM to its main process and checks that none of its processes is left. */
async function driveQuit(app) {
  process.kill(mainPid(app), "SIGTERM");
  const code = await Promise.race([app.exited, deadline(APP_WAIT_MS, "timeout")]);
  if (code === "timeout") {
    throw new DriveFailure(`the app still ran ${APP_WAIT_MS / 1000} s after SIGTERM`);
  }
  // The helpers hold the app's output streams: their end is the event that all of them are gone.
  await Promise.race([app.closed, deadline(APP_WAIT_MS)]);
  const left = profileProcesses(app);
  if (left.length > 0) {
    throw new DriveFailure(`${left.length} process(es) of the app are left after it ended`);
  }
  console.log(
    "the driver sent SIGTERM to the app it started: it ended, none of its processes is left\n",
  );
  await step(app, {
    label: "attach to the app that is gone exits 1 at once",
    args: ["attach", app.endpoint],
    exit: 1,
    oneLine: true,
    includes: [
      "drive web: nothing answers at <endpoint>; start the app with --remote-debugging-port=<port> first\n",
    ],
  });
}

/** Kills (SIGKILL, by PID) every process with this run's profile that `wanted` accepts. */
function killProfileProcesses(app, wanted) {
  for (const { pid } of profileProcesses(app).filter(wanted)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Ended between `ps` and the kill.
    }
  }
}

/**
 * The steps that end what the drive left, in order: the session, the app's processes (by PID),
 * the profile and the output directory. Under `xvfb-run` Electron's processes go first and the
 * wrapper gets the time to end by itself, so that it stops its display server; it is killed only
 * when it is still there after that.
 */
const cleanUpSteps = (app) => [
  () => run(process.execPath, [BIN, "drive", "web", "close", "--session", SESSION], DRIVE_ENV),
  () => killProfileProcesses(app, ({ pid }) => !app.headless || pid !== app.child.pid),
  () => Promise.race([app.closed, deadline(app.headless ? APP_WAIT_MS : 0)]),
  () => app.child.kill("SIGKILL"),
  () => killProfileProcesses(app, () => true),
  () => Promise.race([app.closed, deadline(APP_WAIT_MS)]),
  () => rmSync(app.profile, { recursive: true, force: true }),
  () => rmSync(OUT, { recursive: true, force: true }),
  () => {
    try {
      rmdirSync(dirname(OUT));
    } catch {
      // Another session's files are still there, or no session wrote any.
    }
  },
];

/** Runs every clean-up step, also after one failed; returns the first error, or undefined. */
async function cleanUp(app) {
  const errors = [];
  for (const step of cleanUpSteps(app)) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  return errors[0];
}

async function driveApp(app) {
  Object.assign(app, await devToolsEndpoint(app));
  console.log(
    "the driver started the Electron reference fixture hidden with --remote-debugging-port=0; it listens at <endpoint>\n",
  );
  await drivePage(app);
  await driveScreenshot(app);
  await drivePerf(app);
  await driveVideo(app);
  await driveTrace(app);
  await driveClose(app);
  await driveQuit(app);
}

/** The drive's own failure comes first; a failed clean-up fails a drive that passed. */
export default async function drive() {
  const app = launch(checkInstall());
  const failure = await driveApp(app).then(
    () => undefined,
    (error) => error ?? new DriveFailure("the drive failed without an error"),
  );
  const leftover = await cleanUp(app);
  if (failure !== undefined) throw failure;
  if (leftover !== undefined) throw leftover;
}
