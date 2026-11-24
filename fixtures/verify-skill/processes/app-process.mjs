// A stand-in for an app server that tests start with `ctx.start`. Node builtins only. Every mode
// keeps a listening socket open on 127.0.0.1, so the process lives until it is killed and its port
// shows whether it is gone.
//
//   serve [--ignore-term <report-port>]   `pid <pid>`, `port <port>` (a runner shows the URL as
//                                          `<url>`), then `listening on http://127.0.0.1:<port>/`;
//                                          with --ignore-term it survives SIGTERM and reports
//                                          `SIGTERM ignored` on stdout and to the report port
//   group [--detached]                     starts `child` first (same process group, or with
//                                          --detached a session of its own that inherits stderr),
//                                          prints `child <pid> <port>`, then serves like `serve`
//   child                                  prints `child <pid> <port>`
//   never                                  pid <pid>, `waiting`, and never the ready line
//   exit <code>                            prints `line 1` … `line 25`, exits with <code>
import { spawn } from "node:child_process";
import { createServer, connect } from "node:net";

const [mode = "serve", option, value] = process.argv.slice(2);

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

function ignoreTerm(reportPort) {
  process.on("SIGTERM", () => {
    console.log("SIGTERM ignored");
    const report = connect(Number(reportPort), "127.0.0.1", () => report.end("SIGTERM ignored\n"));
  });
}

function group(detached) {
  const child = spawn(process.execPath, [import.meta.filename, "child"], {
    detached,
    stdio: ["ignore", "pipe", "inherit"],
  });
  child.stdout.setEncoding("utf8").once("data", (line) => {
    process.stdout.write(line);
    serve();
  });
}

if (mode === "serve") {
  if (option === "--ignore-term") ignoreTerm(value);
  serve();
} else if (mode === "group") {
  group(option === "--detached");
} else if (mode === "child") {
  listen((port) => console.log(`child ${process.pid} ${port}`));
} else if (mode === "never") {
  console.log(`pid ${process.pid}`);
  listen(() => console.log("waiting"));
} else if (mode === "exit") {
  for (let line = 1; line <= 25; line += 1) console.log(`line ${line}`);
  process.exitCode = Number(option);
}
