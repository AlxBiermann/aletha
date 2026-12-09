// Driver of features/drive-web.md: `aletha drive web <action>` against a real headless Chromium.
// Contract: ../SKILL.md. The fixture page is served from a temp copy on 127.0.0.1, port 0; the CLI
// runs asynchronously so this process can answer the browser's requests. The attach part starts
// its own headless Chromium through the `playwright` package of the root install: the stand-in
// for an app Aletha did not start.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  rmdirSync,
  watch,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { chromium } from "playwright";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  ROOT,
  copyFixture,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const POLICY = "policy/valid/.aletha/policy.json";

export const fixtures = ["drive/web/index.html", POLICY];

/** A session of this run only; printed as `<session>`. */
const SESSION = `drive-web-${process.pid}`;
/** Where `aletha drive web` keeps the session's files by default. */
const OUT = join(ROOT, ".aletha/.cache/drive", SESSION);
const PLAYWRIGHT = join(ROOT, "node_modules/.bin/playwright");
/** The CLI's environment: no fake Playwright and no Playwright test hooks from the caller. */
const DRIVE_ENV = Object.fromEntries(
  Object.entries(ENV).filter(
    ([key]) => !/^(ALETHA_PLAYWRIGHT$|PWTEST_|PLAYWRIGHT_CLI_SESSION$)/.test(key),
  ),
);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript" };
const PNG_SIGNATURE = "89504e47";
const WEBM_SIGNATURE = "1a45dfa3";
const ZIP_SIGNATURE = "504b0304";

/** Serves the files of `dir` on 127.0.0.1 at an ephemeral port; resolves to `{ server, origin }`. */
function serve(dir) {
  const server = createServer((request, response) => {
    const path = normalize(new URL(request.url, "http://localhost").pathname);
    const file = join(dir, path === "/" ? "index.html" : path);
    if (!file.startsWith(dir) || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

/** Runs `command args` in `cwd` without blocking the server; resolves to `{ code, out }`. */
function run(command, args, env, cwd = ROOT) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, out: out + err }));
  });
}

/** What a transcript shows instead of a value of this run; the attach part adds its endpoint. */
const standIns = [[SESSION, "<session>"]];

/** The counters `metrics` prints, in its order: six that count objects, two heap sizes in bytes. */
const COUNTERS = [
  "Documents",
  "Frames",
  "JSEventListeners",
  "LayoutObjects",
  "Nodes",
  "Resources",
  "JSHeapUsedSize",
  "JSHeapTotalSize",
];
const OBJECT_COUNTERS = 6;
/** A counter's value, in its own line and in the over-budget line: shown as `<n>`. */
const COUNTER_LINE = new RegExp(`^(${COUNTERS.join("|")}) \\d+$`, "gm");
const OVER_BUDGET = /(\w+) is \d+ \(max /g;

/**
 * Replaces the run's ports and session name and every counter value, so transcripts are identical
 * between runs and machines.
 */
const stable = (text, origin) =>
  [[origin, "<origin>"], ...standIns]
    .sort(([a], [b]) => b.length - a.length)
    .reduce((shown, [value, standIn]) => shown.replaceAll(value, standIn), text)
    .replace(COUNTER_LINE, "$1 <n>")
    .replace(OVER_BUDGET, "$1 is <n> (max ");

/** What is wrong with a step's result: exit code, missing lines, more than one line. */
function problemsOf({ code, out }, { exit, includes, oneLine }, origin) {
  const problems = [];
  if (code !== exit) problems.push(`expected exit ${exit}, got ${code}`);
  for (const text of includes) {
    if (!stable(out, origin).includes(text)) problems.push(`expected output to contain "${text}"`);
  }
  if (oneLine && (out.trimEnd().split("\n").length !== 1 || /^\s+at\s/m.test(out))) {
    problems.push("expected exactly one line without a stack frame");
  }
  return problems;
}

/**
 * Runs `aletha drive web <args> --session <session>` in `cwd` (default: the repo root), prints the
 * stable transcript and asserts the exit code, the lines in `includes`, and with `oneLine` that the
 * output is one line without a stack frame. Returns the raw output.
 */
async function step(
  origin,
  { label, args, exit = 0, includes = [], oneLine = false, env = {}, cwd = ROOT },
) {
  const argv = ["drive", "web", ...args, "--session", SESSION];
  const result = await run(process.execPath, [BIN, ...argv], { ...DRIVE_ENV, ...env }, cwd);
  const shownValue = (value) => {
    const shown = stable(value, origin);
    return shown === value ? "<empty temp dir>" : shown;
  };
  const shownEnv = Object.entries(env).map(([key, value]) => `${key}=${shownValue(value)} `);
  console.log(`## ${label}`);
  if (cwd !== ROOT) console.log(stable(`(in ${cwd})`, origin));
  const shown = argv.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg));
  console.log(stable(`$ ${shownEnv.join("")}aletha ${shown.join(" ")}`, origin));
  const { code, out } = result;
  process.stdout.write(stable(out.endsWith("\n") || out === "" ? out : `${out}\n`, origin));
  console.log(`exit ${code}`);
  const problems = problemsOf(result, { exit, includes, oneLine }, origin);
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
  return out;
}

/** A missing browser refuses `open` with one line and leaves no output directory. */
async function driveMissingBrowser(origin) {
  await step(origin, {
    label: "open without an installed browser exits 1 with one line naming the install",
    args: ["open", `${origin}/`],
    exit: 1,
    oneLine: true,
    includes: [
      'drive web: browser "chromium" is not installed; run `pnpm exec playwright install --only-shell --no-remove chromium`',
    ],
    env: { PLAYWRIGHT_BROWSERS_PATH: makeTempDir() },
  });
  if (existsSync(OUT)) throw new DriveFailure("a failed open left its output directory behind");
}

/** The one line of a session that is not open, with both ways back. */
const NOT_OPEN =
  'drive web: session "<session>" is not open; run `aletha drive web open <url> --session <session>` or `aletha drive web attach <endpoint> --session <session>`';

/** Opens twice (the second closes the first), fills, clicks and reads the result. */
async function driveSession(origin) {
  await step(origin, {
    label: "reload on a session that was never opened exits 1 with one line",
    args: ["reload"],
    exit: 1,
    oneLine: true,
    includes: [NOT_OPEN],
  });
  await step(origin, {
    label: "open starts a session at the fixture page",
    args: ["open", `${origin}/`],
    includes: ["opened: <origin>/ (session <session>)"],
  });
  await step(origin, {
    label: "open on an open session closes it first",
    args: ["open", `${origin}/`],
    includes: ['drive web: closed stale session "<session>" before opening', "opened: <origin>/"],
  });
  const snapshot = await step(origin, {
    label: "snapshot prints the ARIA tree with refs",
    args: ["snapshot"],
    includes: ['heading "Greeter"', 'textbox "Name" [ref=', 'button "Greet" [ref='],
  });
  const ref = /textbox "Name" \[ref=(e\d+)\]/.exec(snapshot)?.[1];
  if (ref === undefined) throw new DriveFailure("snapshot: no ref for the textbox");
  await step(origin, { label: "fill by snapshot ref", args: ["fill", ref, "Ada"] });
  await step(origin, {
    label: "click by CSS selector",
    args: ["click", "#greet"],
    includes: ["ok: click #greet"],
  });
  await step(origin, {
    label: "the page shows the greeting",
    args: ["snapshot"],
    includes: ["Hello, Ada"],
  });
  await step(origin, {
    label: "console lists the page's messages",
    args: ["console"],
    includes: ["[WARNING] fixture loaded", "[LOG] greeted Ada"],
  });
}

/** `style body background-color`, which must print exactly `value`. */
const background = (label, value) => ({
  label,
  args: ["style", "body", "background-color"],
  oneLine: true,
  includes: [`${value}\n`],
});

/** A counter kept in memory and a setting kept in localStorage, across `reload`; the colour. */
async function driveReload(origin) {
  await step(origin, background("style prints the page's background", "rgba(0, 0, 0, 0)"));
  await step(origin, { label: "one click on the counter", args: ["click", "#count"] });
  await step(origin, { label: "Dark mode on", args: ["click", "#dark"] });
  await step(origin, {
    label: "before the reload: the counter counted and the box is checked",
    args: ["snapshot"],
    includes: ['button "Count: 1"', 'checkbox "Dark mode" [checked]'],
  });
  await step(origin, background("style prints the dark background", "rgb(17, 17, 17)"));
  await step(origin, {
    label: "press F5 is accepted and reloads nothing",
    args: ["press", "F5"],
    includes: ["ok: press F5\n"],
  });
  await step(origin, {
    label: "the counter still shows its click",
    args: ["snapshot"],
    includes: ['button "Count: 1"'],
  });
  await step(origin, {
    label: "reload",
    args: ["reload"],
    oneLine: true,
    includes: ["ok: reload\n"],
  });
  await step(origin, {
    label: "after the reload: the counter starts again, the box is still checked",
    args: ["snapshot"],
    includes: ['button "Count: 0"', 'checkbox "Dark mode" [checked]'],
  });
  await step(origin, background("the background is still dark", "rgb(17, 17, 17)"));
  await step(origin, {
    label: "style takes a locator as target",
    args: ["style", 'role=heading[name="Greeter"]', "display"],
    oneLine: true,
    includes: ["block\n"],
  });
}

/** A refusal of `style`: exit 1 with one line that holds `line`. */
const styleRefusal = (label, target, property, line) => ({
  label,
  args: ["style", target, property],
  exit: 1,
  oneLine: true,
  includes: [line],
});

/** What `style` refuses, and that neither its property nor its target runs as script. */
async function driveStyleRefusals(origin) {
  const noProperty = (value) =>
    `drive web: style takes a CSS property name such as background-color, got ${JSON.stringify(value)}\n`;
  for (const property of ["background color", "color;fetch(1)", 'color"+alert(1)+"']) {
    const label = `style refuses the property ${JSON.stringify(property)} before Playwright runs`;
    await step(origin, styleRefusal(label, "body", property, noProperty(property)));
  }
  await step(
    origin,
    styleRefusal(
      "style on a missing target names snapshot",
      "#missing",
      "color",
      'drive web: "#missing" does not match any elements; run `aletha drive web snapshot',
    ),
  );
  await step(
    origin,
    styleRefusal(
      "style on a property without a value",
      "body",
      "no-such-prop",
      'drive web: body has no computed value for "no-such-prop"\n',
    ),
  );
  const script = `body'"\`); document.body.dataset.pwned = "1"; ('`;
  await step(
    origin,
    styleRefusal(
      "a target with quotes and backticks is no target",
      script,
      "color",
      "is not a valid target",
    ),
  );
  await step(
    origin,
    styleRefusal(
      "and it ran as no script: the page's body carries no mark",
      "body[data-pwned]",
      "color",
      'drive web: "body[data-pwned]" does not match any elements; run `aletha drive web snapshot',
    ),
  );
}

/** Screenshot and a missing target. */
async function driveArtifactsAndFailures(origin) {
  await step(origin, {
    label: "screenshot writes a PNG under the git-ignored cache",
    args: ["screenshot"],
    includes: ["artifact: screenshot .aletha/.cache/drive/<session>/screenshot-1.png"],
  });
  const png = readFileSync(join(OUT, "screenshot-1.png")).subarray(0, 4).toString("hex");
  if (png !== PNG_SIGNATURE) throw new DriveFailure(`screenshot is no PNG (starts with ${png})`);
  console.log(`screenshot-1.png starts with ${png}: PNG\n`);
  await step(origin, {
    label: "a click on a missing target exits 1 with one line",
    args: ["click", "#missing"],
    exit: 1,
    oneLine: true,
    includes: ['drive web: "#missing" does not match any elements; run `aletha drive web snapshot'],
  });
}

/** A refusal of a media command that names the command to run first. */
const refusal = (label, args, cause, first) => ({
  label,
  args,
  exit: 1,
  oneLine: true,
  includes: [
    `drive web: ${cause} in session "<session>"; run \`aletha drive web ${first} --session <session>\` first`,
  ],
});

/** Media commands that Aletha refuses from its own state, before any recording runs. */
async function driveMediaRefusals(origin) {
  const none = (kind) => `no ${kind} is recording`;
  await step(
    origin,
    refusal(
      "video chapter without video start exits 1",
      ["video", "chapter", "Intro"],
      none("video"),
      "video start",
    ),
  );
  await step(
    origin,
    refusal(
      "video stop without video start exits 1",
      ["video", "stop"],
      none("video"),
      "video start",
    ),
  );
  await step(
    origin,
    refusal(
      "trace stop without trace start exits 1",
      ["trace", "stop"],
      none("trace"),
      "trace start",
    ),
  );
  await step(
    origin,
    refusal("perf stop without perf start exits 1", ["perf", "stop"], none("perf"), "perf start"),
  );
  for (const title of [" ", "two\nlines"]) {
    await step(origin, {
      label: `a chapter title ${JSON.stringify(title)} exits 1 before Playwright runs`,
      args: ["video", "chapter", title],
      exit: 1,
      oneLine: true,
      includes: [
        `drive web: video chapter takes a non-blank title on one line, got ${JSON.stringify(title)}`,
      ],
    });
  }
}

/** The WebM header: EBML magic `1a 45 df a3`, then the DocType element `42 82 84 "webm"`. */
function checkWebm(file) {
  const head = readFileSync(join(OUT, file)).subarray(0, 64);
  const magic = head.subarray(0, 4).toString("hex");
  if (magic !== WEBM_SIGNATURE)
    throw new DriveFailure(`${file} is no EBML file (starts with ${magic})`);
  if (!head.includes(Buffer.from([0x42, 0x82, 0x84, ...Buffer.from("webm")]))) {
    throw new DriveFailure(`${file} has no DocType webm in its EBML header`);
  }
  console.log(`${file} starts with ${magic} and has DocType webm: WebM\n`);
}

/** The chapter file: the video's name, the titles in order, offsets non-negative and in order. */
function checkChapters(file, titles) {
  const chapters = JSON.parse(readFileSync(join(OUT, file), "utf8"));
  const shown = chapters.chapters?.map((chapter) => chapter.title);
  if (
    chapters.schema !== 1 ||
    chapters.video !== "video-1.webm" ||
    String(shown) !== String(titles)
  ) {
    throw new DriveFailure(`${file}: expected schema 1, video-1.webm and ${titles.join(", ")}`);
  }
  const offsets = chapters.chapters.map((chapter) => chapter.atMs);
  const ordered = offsets.every(
    (atMs, i) => Number.isInteger(atMs) && atMs >= (offsets[i - 1] ?? 0),
  );
  if (!ordered) throw new DriveFailure(`${file}: atMs must be non-negative integers in order`);
  console.log(`${file}: ${titles.join(", ")}; atMs non-negative and in order\n`);
}

/** The file names in a zip's central directory, read with Node builtins. */
function zipEntries(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new DriveFailure("trace zip: no end of central directory");
  const names = [];
  let offset = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50)
      throw new DriveFailure("trace zip: broken central directory");
    const nameLength = buffer.readUInt16LE(offset + 28);
    names.push(buffer.toString("utf8", offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return names;
}

function checkTrace(file) {
  const zip = readFileSync(join(OUT, file));
  const magic = zip.subarray(0, 4).toString("hex");
  if (magic !== ZIP_SIGNATURE) throw new DriveFailure(`${file} is no zip (starts with ${magic})`);
  if (!zipEntries(zip).includes("trace.trace"))
    throw new DriveFailure(`${file} lists no trace.trace`);
  console.log(`${file} starts with ${magic} and its central directory lists trace.trace: zip\n`);
}

/** Video with two chapters around a fill and a click; the chapter file next to it. */
async function driveVideo(origin) {
  const dir = ".aletha/.cache/drive/<session>";
  await step(origin, {
    label: "video start records the page",
    args: ["video", "start"],
    includes: [`recording: video ${dir}/video-1.webm`],
  });
  await step(
    origin,
    refusal(
      "a second video start exits 1",
      ["video", "start"],
      'video "video-1" is already recording',
      "video stop",
    ),
  );
  await step(origin, {
    label: "video chapter shows a chapter card",
    args: ["video", "chapter", "Greeting"],
    includes: ["ok: video chapter Greeting"],
  });
  await step(origin, { label: "fill while recording", args: ["fill", "#name", "Grace"] });
  await step(origin, { label: "click while recording", args: ["click", "#greet"] });
  await step(origin, {
    label: "a second chapter",
    args: ["video", "chapter", "Done"],
    includes: ["ok: video chapter Done"],
  });
  await step(origin, {
    label: "video stop writes the video and its chapter file",
    args: ["video", "stop"],
    includes: [
      `artifact: video ${dir}/video-1.webm\nchapters: ${dir}/video-1.chapters.json\nchapter: Greeting\nchapter: Done\n`,
    ],
  });
  checkWebm("video-1.webm");
  checkChapters("video-1.chapters.json", ["Greeting", "Done"]);
}

/** A trace around a click, as one zip. */
async function driveTrace(origin) {
  const dir = ".aletha/.cache/drive/<session>";
  await step(origin, {
    label: "trace start",
    args: ["trace", "start"],
    includes: [`recording: trace ${dir}/trace-1.zip`],
  });
  await step(
    origin,
    refusal(
      "a second trace start exits 1",
      ["trace", "start"],
      'trace "trace-1" is already recording',
      "trace stop",
    ),
  );
  await step(origin, { label: "click while tracing", args: ["click", "#greet"] });
  await step(origin, {
    label: "trace stop writes one zip",
    args: ["trace", "stop"],
    includes: [`artifact: trace ${dir}/trace-1.zip`],
  });
  checkTrace("trace-1.zip");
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

/** Chrome's performance trace around a click, as one JSON file; the names `perf start` refuses. */
async function drivePerf(origin) {
  const dir = ".aletha/.cache/drive/<session>";
  await step(origin, {
    label: "perf start",
    args: ["perf", "start"],
    includes: [`recording: perf ${dir}/perf-1.json`],
  });
  await step(
    origin,
    refusal(
      "a second perf start exits 1, whatever name it asks for",
      ["perf", "start", "--name", "other"],
      'perf "perf-1" is already recording',
      "perf stop",
    ),
  );
  await step(origin, { label: "click while Chrome traces", args: ["click", "#greet"] });
  await step(origin, {
    label: "perf stop writes one JSON file",
    args: ["perf", "stop"],
    includes: [`artifact: perf ${dir}/perf-1.json`],
  });
  checkPerf("perf-1.json");
  if (existsSync(join(OUT, "other.json"))) {
    throw new DriveFailure("the refused second perf start wrote other.json");
  }
  console.log("no other.json: the refused start did not move the running trace to its name\n");
  const refused = [
    ["../outside", "does not match ^[a-z0-9][a-z0-9-]{0,62}$\n"],
    ["media-state", "would write the perf over the session's state file media-state.json;"],
  ];
  for (const [name, cause] of refused) {
    await step(origin, {
      label: `perf start --name ${name} exits 1 before Playwright runs`,
      args: ["perf", "start", "--name", name],
      exit: 1,
      oneLine: true,
      includes: [`drive web: --name "${name}" ${cause}`],
    });
  }
}

/** The eight values a `metrics` output starts with; fails unless they come in order, whole numbers. */
function countersOf(label, out) {
  const lines = out.split("\n");
  const values = COUNTERS.map(
    (name, i) => new RegExp(`^${name} (\\d+)$`).exec(lines[i] ?? "")?.[1],
  );
  if (values.includes(undefined)) {
    throw new DriveFailure(
      `${label}: expected the lines ${COUNTERS.join(", ")} in this order, a whole number each`,
    );
  }
  return values.map(Number);
}

/** What `metrics` refuses before it reads anything: one line, no counter printed. */
const BUDGET_REFUSALS = [
  ["Nodes", 'drive web: --max takes Name=number, e.g. Nodes=1500, got "Nodes"\n'],
  [
    "--filename=pwned.json=1",
    'drive web: --max takes Name=number, e.g. Nodes=1500, got "--filename=pwned.json=1"\n',
  ],
  [
    "Bogus=1",
    'drive web: --max names no counter "Bogus"; the counters that take a budget are Documents, Frames, JSEventListeners, LayoutObjects, Nodes, Resources, JSHeapUsedSize\n',
  ],
  [
    "JSHeapTotalSize=1",
    "drive web: --max takes no budget for JSHeapTotalSize (what V8 reserved, not what the page holds); budget JSHeapUsedSize\n",
  ],
];

/** `metrics --max Nodes=1`: exit 1, and the line names the count the same output printed. */
async function driveOverBudget(origin, label) {
  const out = await step(origin, {
    label,
    args: ["metrics", "--max", "Nodes=1"],
    exit: 1,
    includes: ["drive web: metric over --max: Nodes is <n> (max 1)\n"],
  });
  const nodes = countersOf(label, out)[COUNTERS.indexOf("Nodes")];
  if (!out.endsWith(`\ndrive web: metric over --max: Nodes is ${nodes} (max 1)\n`)) {
    throw new DriveFailure(`${label}: the last line does not name the count of the Nodes line`);
  }
  console.log("the over-budget line names the count that the Nodes line printed\n");
}

/** `metrics`: the counters in order, the same after a reload; budgets that pass, fail, are refused. */
async function driveMetrics(origin) {
  const read = async (label) => countersOf(label, await step(origin, { label, args: ["metrics"] }));
  await step(origin, { label: "reload, so the page is in its first state", args: ["reload"] });
  const first = await read("metrics prints the eight counters in order");
  await step(origin, { label: "reload again", args: ["reload"] });
  const second = await read("metrics after the second reload");
  if (String(first.slice(0, OBJECT_COUNTERS)) !== String(second.slice(0, OBJECT_COUNTERS))) {
    throw new DriveFailure("metrics: the object counters differ between two reads of one state");
  }
  console.log("the six object counters are the same in both reads: the reload left no garbage\n");
  await step(origin, {
    label: "a budget above the count exits 0",
    args: ["metrics", "--max", "Nodes=100000"],
  });
  await driveOverBudget(origin, "a budget below the count exits 1 with the count");
  for (const [value, line] of BUDGET_REFUSALS) {
    await step(origin, {
      label: `metrics --max ${value} exits 1 before Playwright runs`,
      args: ["metrics", "--max", value],
      exit: 1,
      oneLine: true,
      includes: [line],
    });
  }
}

/** A video and a perf trace left running are discarded by close; then actions after close. */
async function driveCloseWhileRecording(origin) {
  await step(origin, {
    label: "a video that close will discard",
    args: ["video", "start"],
    includes: ["recording: video "],
  });
  await step(origin, {
    label: "a perf trace that close will discard",
    args: ["perf", "start"],
    includes: ["recording: perf "],
  });
  await step(origin, {
    label: "close ends the session and discards the unfinished video and perf trace",
    args: ["close"],
    includes: [
      "closed: session <session>\n",
      'drive web: discarded the unfinished video "video-2"\n',
      'drive web: discarded the unfinished perf "perf-2"\n',
    ],
  });
  // No `perf-2.json` to look for: Playwright writes a perf trace on `perf stop` only.
  const gone = ["video-2.webm", "media-state.json"];
  const left = gone.filter((file) => existsSync(join(OUT, file)));
  if (left.length > 0) throw new DriveFailure(`close left ${left.join(", ")} behind`);
  console.log(`no ${gone.join(" and no ")} left\n`);
  const list = await run(PLAYWRIGHT, ["cli", "list"], DRIVE_ENV);
  const listed = list.code === 0 && /### Browsers|\(no browsers\)/.test(list.out);
  if (!listed) throw new DriveFailure(`playwright cli list failed: exit ${list.code}`);
  if (list.out.includes(`- ${SESSION}:`)) throw new DriveFailure("the session survived close");
  console.log("playwright cli list: the session is gone\n");
  await step(
    origin,
    refusal(
      "video stop after close exits 1",
      ["video", "stop"],
      "no video is recording",
      "video start",
    ),
  );
  await step(origin, {
    label: "an action after close exits 1 with one line",
    args: ["click", "#greet"],
    exit: 1,
    oneLine: true,
    includes: ['drive web: session "<session>" is not open; run `aletha drive web open'],
  });
}

/**
 * Waits until Chromium wrote its DevTools port into `profile`, checking on every file system event
 * and every 50 ms: on macOS `fs.watch` listens only a moment after `watch()` returns, so a file
 * written in that gap fires no event (#971).
 */
async function devToolsPort(profile) {
  const file = join(profile, "DevToolsActivePort");
  const content = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
  /** The port line is complete once its newline is written: a poll mid-write sees no newline yet. */
  const written = () => /^\d+\n/.test(content());
  if (!written()) {
    await new Promise((resolve, reject) => {
      const watcher = watch(profile, { signal: AbortSignal.timeout(10_000) });
      const check = () => {
        if (!written()) return;
        resolve();
        watcher.close();
      };
      const poll = setInterval(check, 50);
      watcher.on("change", check);
      watcher.once("close", () => {
        clearInterval(poll);
        reject(new DriveFailure("Chromium wrote no DevToolsActivePort"));
      });
      watcher.once("error", (error) => {
        clearInterval(poll);
        reject(error);
      });
      check();
    });
  }
  return content().split("\n")[0];
}

/**
 * Starts Playwright's own headless Chromium with a DevTools port on 127.0.0.1 and the fixture
 * page in its one page: an app that runs before `attach` and that Aletha does not own.
 */
async function launchApp(origin) {
  const profile = makeTempDir();
  const context = await chromium.launchPersistentContext(profile, {
    args: ["--remote-debugging-port=0"],
  });
  try {
    const port = await devToolsPort(profile);
    const endpoint = `http://127.0.0.1:${port}`;
    standIns.push(
      [endpoint, "<endpoint>"],
      [`--remote-debugging-port=${port}`, "--remote-debugging-port=<port>"],
    );
    const [page] = context.pages();
    await page.goto(`${origin}/`);
    console.log("a headless Chromium the driver started shows the fixture page at <endpoint>\n");
    return { context, page, endpoint };
  } catch (error) {
    await context.close();
    throw error;
  }
}

/** Attaches to the running app, drives its page and closes the session; the app stays. */
async function driveAttached(origin, { context, page, endpoint }) {
  await step(origin, {
    label: "attach drives the app that already runs",
    args: ["attach", endpoint],
    includes: ["attached: <endpoint> (session <session>)\n"],
  });
  await step(origin, {
    label: "snapshot shows the app's page",
    args: ["snapshot"],
    includes: ['heading "Greeter"'],
  });
  await step(origin, {
    label: "style reads the attached app's page",
    args: ["style", "body", "background-color"],
    oneLine: true,
    includes: ["rgba(0, 0, 0, 0)\n"],
  });
  await step(origin, {
    label: "reload in the attached app",
    args: ["reload"],
    oneLine: true,
    includes: ["ok: reload\n"],
  });
  await step(origin, {
    label: "perf start in the attached app",
    args: ["perf", "start", "--name", "attached"],
    includes: ["recording: perf .aletha/.cache/drive/<session>/attached.json"],
  });
  await step(origin, { label: "fill in the attached app", args: ["fill", "#name", "Ada"] });
  await step(origin, { label: "click in the attached app", args: ["click", "#greet"] });
  await step(origin, {
    label: "perf stop in the attached app",
    args: ["perf", "stop"],
    includes: ["artifact: perf .aletha/.cache/drive/<session>/attached.json"],
  });
  checkPerf("attached.json");
  await driveOverBudget(origin, "metrics judges the attached app's page against a budget");
  await step(origin, {
    label: "the app shows the greeting",
    args: ["snapshot"],
    includes: ["Hello, Ada"],
  });
  await step(origin, {
    label: "console lists the app's messages",
    args: ["console"],
    includes: ["[LOG] greeted Ada"],
  });
  await step(origin, {
    label: "screenshot of the attached app",
    args: ["screenshot", "--name", "attached"],
    includes: ["artifact: screenshot .aletha/.cache/drive/<session>/attached.png"],
  });
  const png = readFileSync(join(OUT, "attached.png")).subarray(0, 4).toString("hex");
  if (png !== PNG_SIGNATURE) throw new DriveFailure(`attached.png is no PNG (starts with ${png})`);
  console.log(`attached.png starts with ${png}: PNG\n`);
  await step(origin, {
    label: "close ends the session",
    args: ["close"],
    includes: ["closed: session <session>\n"],
  });
  const greeting = context.browser()?.isConnected() && (await page.textContent("#greeting"));
  if (greeting !== "Hello, Ada") throw new DriveFailure("close did not leave the app running");
  console.log("the browser the driver started is still connected; its page shows Hello, Ada\n");
}

/** What `attach` and a closed session refuse while the app runs: one line each, exit 1. */
async function driveAttachRefusals(origin, { context, endpoint }) {
  await step(origin, {
    label: "an action after close names open and attach",
    args: ["click", "#greet"],
    exit: 1,
    oneLine: true,
    includes: [NOT_OPEN],
  });
  for (const page of context.pages()) await page.close();
  console.log("the driver closed every page of the app: it runs without a window\n");
  await step(origin, {
    label: "attach to an app that opens no window before the deadline exits 1",
    args: ["attach", endpoint, "--timeout", "1"],
    exit: 1,
    oneLine: true,
    includes: ["drive web: the app at <endpoint> opened no window within 1 s\n"],
  });
  await step(origin, {
    label: "attach to a server that is no DevTools endpoint (the fixture's page server) exits 1",
    args: ["attach", origin],
    exit: 1,
    oneLine: true,
    includes: [
      "drive web: <origin> is not a DevTools endpoint: GET /json/version answered 404; pass the port the app was started with (--remote-debugging-port)\n",
    ],
  });
}

/** `attach` over CDP to a Chromium this driver started, its refusals, and the app gone. */
async function driveAttach(origin) {
  const app = await launchApp(origin);
  try {
    await driveAttached(origin, app);
    await driveAttachRefusals(origin, app);
  } finally {
    await run(process.execPath, [BIN, "drive", "web", "close", "--session", SESSION], DRIVE_ENV);
    await app.context.close();
  }
  console.log("the driver closed the browser: nothing listens at <endpoint> any more\n");
  await step(origin, {
    label: "attach to an endpoint nothing listens on exits 1 at once",
    args: ["attach", app.endpoint],
    exit: 1,
    oneLine: true,
    includes: [
      "drive web: nothing answers at <endpoint>; start the app with --remote-debugging-port=<port> first\n",
    ],
  });
}

/** The repository's `git status --porcelain`; a non-empty one fails the drive. */
function expectClean(tree) {
  const result = spawnSync("git", ["status", "--porcelain"], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0 || result.stdout !== "") {
    throw new DriveFailure(
      `git status --porcelain is not empty in the repository: ${result.stdout}`,
    );
  }
  console.log("git status --porcelain in <repo>: empty\n");
}

/**
 * Local mode: from a repository without Aletha files whose local folder holds a policy, the
 * screenshot lands in the local folder under the same relative path, and the repository stays
 * clean.
 */
async function driveLocalFolder(origin) {
  const tree = join(makeTempDir(), "app");
  mkdirSync(tree);
  writeFileSync(join(tree, "README.md"), "# app\n");
  initRepo(tree, []);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  const home = join(makeTempDir(), "home");
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex")
    .slice(0, 8);
  const folder = join(home, `app-${key}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  copyFileSync(join(FIXTURES, POLICY), join(folder, ".aletha/policy.json"));
  standIns.push([folder, "<local folder>"], [home, "<home>"], [tree, "<repo>"]);
  const local = { cwd: tree, env: { ALETHA_HOME: home } };
  try {
    await step(origin, {
      ...local,
      label: "open from a repository without Aletha files, its local folder set up",
      args: ["open", `${origin}/`],
      includes: ["opened: <origin>/ (session <session>)"],
    });
    await step(origin, {
      ...local,
      label: "screenshot prints the path relative to the local folder",
      args: ["screenshot"],
      includes: ["artifact: screenshot .aletha/.cache/drive/<session>/screenshot-1.png\n"],
    });
  } finally {
    await run(
      process.execPath,
      [BIN, "drive", "web", "close", "--session", SESSION],
      { ...DRIVE_ENV, ...local.env },
      tree,
    );
  }
  const file = join(folder, ".aletha/.cache/drive", SESSION, "screenshot-1.png");
  const png = readFileSync(file).subarray(0, 4).toString("hex");
  if (png !== PNG_SIGNATURE) throw new DriveFailure(`screenshot is no PNG (starts with ${png})`);
  console.log(
    `<local folder>/.aletha/.cache/drive/<session>/screenshot-1.png starts with ${png}: PNG`,
  );
  if (existsSync(join(tree, ".aletha"))) throw new DriveFailure("the drive wrote <repo>/.aletha");
  console.log("<repo>/.aletha does not exist");
  expectClean(tree);
}

export default async function drive() {
  const { server, origin } = await serve(copyFixture("drive/web"));
  try {
    await driveMissingBrowser(origin);
    await driveSession(origin);
    await driveReload(origin);
    await driveStyleRefusals(origin);
    await driveArtifactsAndFailures(origin);
    await driveMediaRefusals(origin);
    await driveVideo(origin);
    await driveTrace(origin);
    await drivePerf(origin);
    await driveMetrics(origin);
    await driveCloseWhileRecording(origin);
    await driveAttach(origin);
    await driveLocalFolder(origin);
  } finally {
    await run(process.execPath, [BIN, "drive", "web", "close", "--session", SESSION], DRIVE_ENV);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(OUT, { recursive: true, force: true });
    try {
      rmdirSync(dirname(OUT));
    } catch {
      // Another session's files are still there.
    }
  }
}
