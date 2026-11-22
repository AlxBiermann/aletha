// Driver of features/drive-web.md: `trellis drive web <action>` against a real headless Chromium.
// Contract: ../SKILL.md. The fixture page is served from a temp copy on 127.0.0.1, port 0; the CLI
// runs asynchronously so this process can answer the browser's requests.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { BIN, DriveFailure, ENV, ROOT, copyFixture, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["drive/web/index.html"];

/** A session of this run only; printed as `<session>`. */
const SESSION = `drive-web-${process.pid}`;
/** Where `trellis drive web` keeps the session's files by default. */
const OUT = join(ROOT, ".trellis/.cache/drive", SESSION);
const PLAYWRIGHT = join(ROOT, "node_modules/.bin/playwright");
/** The CLI's environment: no fake Playwright and no Playwright test hooks from the caller. */
const DRIVE_ENV = Object.fromEntries(
  Object.entries(ENV).filter(
    ([key]) => !/^(TRELLIS_PLAYWRIGHT$|PWTEST_|PLAYWRIGHT_CLI_SESSION$)/.test(key),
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

/** Runs `command args` in ROOT without blocking the server; resolves to `{ code, out }`. */
function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, out: out + err }));
  });
}

/** Replaces the run's port and session name, so transcripts are identical between runs. */
const stable = (text, origin) =>
  text.replaceAll(origin, "<origin>").replaceAll(SESSION, "<session>");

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
 * Runs `trellis drive web <args> --session <session>`, prints the stable transcript and asserts
 * the exit code, the lines in `includes`, and with `oneLine` that the output is one line without a
 * stack frame. Returns the raw output.
 */
async function step(origin, { label, args, exit = 0, includes = [], oneLine = false, env = {} }) {
  const argv = ["drive", "web", ...args, "--session", SESSION];
  const result = await run(process.execPath, [BIN, ...argv], { ...DRIVE_ENV, ...env });
  const shownEnv = Object.keys(env).map((key) => `${key}=<empty temp dir> `);
  console.log(`## ${label}`);
  const shown = argv.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg));
  console.log(stable(`$ ${shownEnv.join("")}trellis ${shown.join(" ")}`, origin));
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

/** Opens twice (the second closes the first), fills, clicks and reads the result. */
async function driveSession(origin) {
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

/** Screenshot and a missing target. */
async function driveArtifactsAndFailures(origin) {
  await step(origin, {
    label: "screenshot writes a PNG under the git-ignored cache",
    args: ["screenshot"],
    includes: ["artifact: screenshot .trellis/.cache/drive/<session>/screenshot-1.png"],
  });
  const png = readFileSync(join(OUT, "screenshot-1.png")).subarray(0, 4).toString("hex");
  if (png !== PNG_SIGNATURE) throw new DriveFailure(`screenshot is no PNG (starts with ${png})`);
  console.log(`screenshot-1.png starts with ${png}: PNG\n`);
  await step(origin, {
    label: "a click on a missing target exits 1 with one line",
    args: ["click", "#missing"],
    exit: 1,
    oneLine: true,
    includes: [
      'drive web: "#missing" does not match any elements; run `trellis drive web snapshot',
    ],
  });
}

/** A refusal of a media command that names the command to run first. */
const refusal = (label, args, cause, first) => ({
  label,
  args,
  exit: 1,
  oneLine: true,
  includes: [
    `drive web: ${cause} in session "<session>"; run \`trellis drive web ${first} --session <session>\` first`,
  ],
});

/** Media commands that Trellis refuses from its own state, before any recording runs. */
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
  const dir = ".trellis/.cache/drive/<session>";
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
  const dir = ".trellis/.cache/drive/<session>";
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

/** A video left running is discarded by close; then actions after close. */
async function driveCloseWhileRecording(origin) {
  await step(origin, {
    label: "a video that close will discard",
    args: ["video", "start"],
    includes: ["recording: video "],
  });
  await step(origin, {
    label: "close ends the session and discards the unfinished video",
    args: ["close"],
    includes: [
      "closed: session <session>\n",
      'drive web: discarded the unfinished video "video-2"\n',
    ],
  });
  const left = ["video-2.webm", "media-state.json"].filter((file) => existsSync(join(OUT, file)));
  if (left.length > 0) throw new DriveFailure(`close left ${left.join(", ")} behind`);
  console.log("no video-2.webm and no media-state.json left\n");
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
    includes: ['drive web: session "<session>" is not open; run `trellis drive web open'],
  });
}

export default async function drive() {
  const { server, origin } = await serve(copyFixture("drive/web"));
  try {
    await driveMissingBrowser(origin);
    await driveSession(origin);
    await driveArtifactsAndFailures(origin);
    await driveMediaRefusals(origin);
    await driveVideo(origin);
    await driveTrace(origin);
    await driveCloseWhileRecording(origin);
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
