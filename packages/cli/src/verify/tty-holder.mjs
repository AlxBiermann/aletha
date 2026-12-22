// The process that owns the terminal of one `aletha drive tty` session (docs/architecture/drive.md,
// "Terminal"): `node tty-holder.mjs <json>`, started by `tty-start.ts` and answering the calls of
// `tty-client.ts` on the socket `tty.sock` in the session's folder. Plain JavaScript beside the
// bundled CLI (tools/package.mjs): it loads the project's `@xterm/headless`, which the bundle's
// guard forbids there.
import { spawn, spawnSync } from "node:child_process";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { pathToFileURL } from "node:url";

/** The files in the session's folder, the holder's working directory. */
const SOCKET = "tty.sock";
const STATE = "tty-state.json";
/** Milliseconds the processes of a closed terminal get between SIGHUP and SIGKILL. */
const GRACE_MS = 2000;

/**
 * The system's `script` opens the terminal. It needs a pipe as its input (macOS refuses the
 * socket Node hands a child), which `cat` gives it, and says on descriptor 3 when it is done.
 */
const LAUNCH = 'cat 2>/dev/null 3>&- | { script "$@"; echo "done $?" >&3; }';
/**
 * What runs in the terminal: it sets the size, reports the device and itself, runs the command
 * without descriptor 3, and reports its exit code. The empty traps keep this shell alive on a
 * Ctrl-C that is meant for the command, which gets the default action back.
 */
const INSIDE = `stty cols "$1" rows "$2"; shift 2
echo "tty $$ $(tty)" >&3
trap : INT QUIT
env -u SCRIPT "$@" 3>&-
echo "exit $?" >&3`;

const spec = JSON.parse(process.argv[2]);
const { Terminal } = await import(pathToFileURL(spec.xterm).href);
const { cols, rows } = spec;
const terminal = new Terminal({ cols, rows, allowProposedApi: true, logLevel: "off" });

const quoted = (word) => `'${word.replaceAll("'", "'\\''")}'`;

function scriptArgs() {
  const inside = ["/bin/sh", "-c", INSIDE, "sh", String(cols), String(rows), ...spec.command];
  if (process.platform !== "linux") return ["-q", "/dev/null", ...inside];
  return ["-qefc", `exec ${inside.map(quoted).join(" ")}`, "/dev/null"];
}

const child = spawn("/bin/sh", ["-c", LAUNCH, "sh", ...scriptArgs()], {
  cwd: spec.cwd,
  detached: true,
  stdio: ["pipe", "pipe", "pipe", "pipe"],
});

/** What descriptor 3 told so far. */
const told = { terminal: null, code: null, script: null };
let errors = "";

/** The visible screen: one string per row without trailing blanks, and where the cursor is. */
function screen() {
  const { active } = terminal.buffer;
  const lines = Array.from(
    { length: terminal.rows },
    (_, y) => active.getLine(active.baseY + y)?.translateToString(true) ?? "",
  );
  return {
    lines: lines.map((line) => line.trimEnd()),
    cursor: { row: active.cursorY + 1, column: Math.min(active.cursorX + 1, terminal.cols) },
    cols: terminal.cols,
    rows: terminal.rows,
    alternate: active.type === "alternate",
  };
}

function writeState(ended) {
  const state = {
    schema: 1,
    pid: process.pid,
    command: spec.command,
    terminal: told.terminal,
    ended,
  };
  writeFileSync(`${STATE}.next`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${STATE}.next`, STATE);
}

/** Calls waiting for the screen to change or the command to end: each returns true once served. */
let waiting = [];
const serveWaiting = () => (waiting = waiting.filter((served) => !served()));

let ended = null;
let resolveEnded;
const end = new Promise((resolve) => (resolveEnded = resolve));

/** When process `pid` started, as `verify-skill/ps.ts` reads it; null when it is gone. */
function startTime(pid) {
  const env = { ...process.env, LC_ALL: "C", TZ: "UTC" };
  const { stdout } = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    env,
    encoding: "utf8",
  });
  return stdout?.trim().replace(/\s+/g, " ") || null;
}

function processesOfTerminal() {
  if (told.terminal === null) return [];
  const { device, shell } = told.terminal;
  // `ps` names a terminal by its device without `/dev/`.
  const listed = spawnSync("ps", ["-t", device.replace(/^\/dev\//, ""), "-o", "pid="], {
    encoding: "utf8",
  });
  const pids = (listed.stdout ?? "").split("\n").map(Number);
  return [...new Set([shell, ...pids])].filter((pid) => pid > 1);
}

function signal(pid, name) {
  try {
    process.kill(pid, name);
  } catch (error) {
    if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
  }
}

/** Ends every process of the terminal: SIGHUP, as a closed window sends, then SIGKILL. */
async function stop() {
  const pids = processesOfTerminal();
  for (const pid of pids) {
    signal(pid, "SIGHUP");
    signal(pid, "SIGCONT");
  }
  const grace = AbortSignal.timeout(GRACE_MS);
  const over = new Promise((resolve) => grace.addEventListener("abort", resolve));
  await Promise.race([end, over]);
  for (const pid of pids) signal(pid, "SIGKILL");
  // Once the terminal is closed, its device can belong to another one: it is not listed again then.
  if (ended !== null) return;
  for (const pid of processesOfTerminal()) signal(pid, "SIGKILL");
  signal(-child.pid, "SIGKILL");
}

function write(bytes) {
  if (ended !== null) return Promise.resolve({ ok: false, ended });
  return new Promise((resolve) => child.stdin.write(bytes, () => resolve({ ok: true })));
}

function resize({ cols: width, rows: height }) {
  if (ended !== null) return { ok: false, ended };
  const flag = process.platform === "linux" ? "-F" : "-f";
  const size = ["cols", String(width), "rows", String(height)];
  terminal.resize(width, height);
  const { status } = spawnSync("stty", [flag, told.terminal.device, ...size], { stdio: "ignore" });
  return { ok: status === 0 };
}

/** Answers once `test()` gives something else than null, at the latest after `ms`. */
function until(ms, test) {
  return new Promise((resolve) => {
    const served = () => {
      const answer = test();
      if (answer !== null) resolve(answer);
      return answer !== null;
    };
    if (served()) return;
    waiting.push(served);
    const limit = AbortSignal.timeout(ms);
    limit.addEventListener("abort", () => {
      waiting = waiting.filter((other) => other !== served);
      resolve({ ok: false, screen: screen(), ended });
    });
  });
}

const ACTIONS = {
  screen: () => ({ ok: true, screen: screen(), ended }),
  write: ({ text }) => write(text),
  key: ({ normal, application }) =>
    write(terminal.modes.applicationCursorKeysMode ? application : normal),
  resize,
  wait: ({ pattern, ms }) => {
    const expected = new RegExp(pattern, "mu");
    return until(ms, () => {
      if (expected.test(screen().lines.join("\n"))) return { ok: true, screen: screen(), ended };
      return ended === null ? null : { ok: false, screen: screen(), ended };
    });
  },
  end: ({ ms }) => until(ms, () => (ended === null ? null : { ok: true, ended })),
  close: async () => {
    await stop();
    return { ok: true };
  },
};

let idle = null;

/** Starts the idle time again: a session nobody calls for that long is closed. */
function touch() {
  const limit = AbortSignal.timeout(spec.idleMs);
  idle = limit;
  limit.addEventListener("abort", () => {
    if (idle === limit) void stop().then(leave);
  });
}

function leave() {
  rmSync(SOCKET, { force: true });
  process.exit(0);
}

const server = createServer({ allowHalfOpen: true }, (socket) => {
  let text = "";
  socket.on("error", () => socket.destroy());
  socket.setEncoding("utf8").on("data", (chunk) => (text += chunk));
  socket.on("end", async () => {
    touch();
    const request = JSON.parse(text);
    const answer = await ACTIONS[request.action](request);
    if (request.action === "close") rmSync(STATE, { force: true });
    socket.end(JSON.stringify(answer), () => {
      if (request.action === "close") leave();
    });
  });
});

/** Tells the starting CLI that calls are answered, or why there is no terminal; once. */
let answered = false;
function answerStart(message) {
  if (answered) return;
  answered = true;
  process.stdout.end(`${JSON.stringify(message)}\n`);
}

function onLine(line) {
  const [, word, rest] = /^(\w+) (.*)$/.exec(line) ?? [];
  if (word === "tty") {
    const [, shell, device] = /^(\d+) (.*)$/.exec(rest);
    told.terminal = { device, shell: Number(shell), started: startTime(shell) };
    writeState(null);
    answerStart({ ok: true });
  }
  if (word === "exit") told.code = Number(rest);
  if (word === "done") {
    told.script = Number(rest);
    child.stdin.end();
  }
}

let lines = "";
child.stdio[3].setEncoding("utf8").on("data", (text) => {
  const parts = (lines + text).split("\n");
  lines = parts.pop();
  parts.forEach(onLine);
});
child.stderr.setEncoding("utf8").on("data", (text) => (errors += text));
child.stdin.on("error", () => undefined);
child.stdout.on("data", (bytes) => terminal.write(bytes, serveWaiting));
terminal.onData((answer) => {
  if (ended === null) child.stdin.write(answer);
});
child.on("close", () => {
  terminal.write("", () => {
    ended = { code: told.code, screen: screen() };
    if (told.terminal === null) {
      answerStart({ ok: false, script: told.script, errors });
      leave();
    }
    writeState(ended);
    resolveEnded();
    serveWaiting();
    server.close(leave);
  });
});
for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(name, () => void stop().then(leave));

process.umask(0o177);
rmSync(SOCKET, { force: true });
server.listen(SOCKET);
touch();
