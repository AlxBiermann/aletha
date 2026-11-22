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
  console.log(stable(`$ ${shownEnv.join("")}trellis ${argv.join(" ")}`, origin));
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

/** Screenshot, a missing target, close, and an action after close. */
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
  await step(origin, {
    label: "close ends the session",
    args: ["close"],
    includes: ["closed: session <session>"],
  });
  const list = await run(PLAYWRIGHT, ["cli", "list"], DRIVE_ENV);
  const listed = list.code === 0 && /### Browsers|\(no browsers\)/.test(list.out);
  if (!listed) throw new DriveFailure(`playwright cli list failed: exit ${list.code}`);
  if (list.out.includes(`- ${SESSION}:`)) throw new DriveFailure("the session survived close");
  console.log("playwright cli list: the session is gone\n");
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
