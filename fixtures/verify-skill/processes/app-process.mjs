// A stand-in for an app server that tests start with `ctx.start`. Node builtins only. Every mode
// keeps a listening socket open on 127.0.0.1, so the process lives until it is killed and its port
// shows whether it is gone.
//
//   serve                 `pid <pid>`, `port <port>` (a runner shows the URL as `<url>`), then
//                         `listening on http://127.0.0.1:<port>/`
//   group                 starts `child` first in the same process group, prints
//                         `child <pid> <port>`, then serves like `serve`
//   child                 prints `child <pid> <port>`
//   never                 `pid <pid>`, `waiting`, and never the ready line
//   exit <code>           prints `line 1` … `line 25`, exits with <code>
//
// Flags:
//   --hold <port>         connects to 127.0.0.1:<port> before anything else and keeps that
//                         connection open: the kernel closes it only when the process is torn
//                         down, so a test sees the process's end as the `close` of its side
//   --ignore-term <port>  survives SIGTERM and reports `SIGTERM ignored` to the port (and on
//                         stdout in `serve`)
//   --detached            (group) the child starts a session of its own, inheriting stderr
//   --child-ignores-term <port>  (group) the child survives SIGTERM, reporting to the port
//   --child-hold <port>  (group) the child holds a connection to the port, as with --hold
//   --quiet               (group) the child holds no pipe of the runner
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";

const [mode = "serve", ...rest] = process.argv.slice(2);
const VALUED = ["--hold", "--ignore-term", "--child-ignores-term", "--child-hold"];
const flags = new Map();
for (let index = 0; index < rest.length; index += 1) {
  const flag = rest[index];
  flags.set(flag, VALUED.includes(flag) ? rest[(index += 1)] : true);
}

/** Listens on an ephemeral port of 127.0.0.1; calls `ready(port)` once it accepts connections. */
function listen(ready) {
  const server = createServer((socket) => socket.end());
  server.listen(0, "127.0.0.1", () => ready(server.address().port));
}

function serve() {
  console.log(`pid ${process.pid}`);
  listen((port) => {
    console.log(`port ${port}`);
    console.log(`listening on http://127.0.0.1:${port}/`);
  });
}

/** Survives SIGTERM: reports `SIGTERM ignored` to the report port, and on stdout if `print`. */
function ignoreTerm(reportPort, print) {
  process.on("SIGTERM", () => {
    if (print) console.log("SIGTERM ignored");
    const report = connect(Number(reportPort), "127.0.0.1", () => report.end("SIGTERM ignored\n"));
  });
}

function group() {
  const ignoring = flags.has("--child-ignores-term")
    ? ["--ignore-term", flags.get("--child-ignores-term")]
    : [];
  const holding = flags.has("--child-hold") ? ["--hold", flags.get("--child-hold")] : [];
  const child = spawn(process.execPath, [import.meta.filename, "child", ...ignoring, ...holding], {
    detached: flags.has("--detached"),
    stdio: ["ignore", "pipe", flags.has("--quiet") ? "ignore" : "inherit"],
  });
  child.stdout.setEncoding("utf8").once("data", (line) => {
    process.stdout.write(line);
    serve();
  });
}

function run() {
  if (flags.has("--ignore-term")) ignoreTerm(flags.get("--ignore-term"), mode === "serve");
  if (mode === "serve") {
    serve();
  } else if (mode === "group") {
    group();
  } else if (mode === "child") {
    listen((port) => console.log(`child ${process.pid} ${port}`));
  } else if (mode === "never") {
    console.log(`pid ${process.pid}`);
    listen(() => console.log("waiting"));
  } else if (mode === "exit") {
    for (let line = 1; line <= 25; line += 1) console.log(`line ${line}`);
    process.exitCode = Number(rest[0]);
  }
}

if (flags.has("--hold")) {
  const held = connect(Number(flags.get("--hold")), "127.0.0.1", run);
  held.on("error", () => undefined);
} else {
  run();
}
