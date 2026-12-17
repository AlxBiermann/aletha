// Drive the Vue production build with the real CLI. Serve it in this process so no preview
// process survives a failed step, and keep the fixture's own dist/ untouched.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { BIN, DriveFailure, ENV, FIXTURES, ROOT, makeTempDir, node } from "../scripts/drive.mjs";

export const fixtures = ["reference/vue/package.json", "reference/vue/pnpm-lock.yaml"];

const APP = join(FIXTURES, "reference/vue");
const VITE = join(APP, "node_modules/vite/bin/vite.js");
const INSTALL = "pnpm --dir fixtures/reference/vue install --frozen-lockfile --ignore-scripts";
const SESSION = `reference-vue-${process.pid}`;
const PLAYWRIGHT = join(ROOT, "node_modules/.bin/playwright");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
const run = promisify(execFile);
const env = {
  ...Object.fromEntries(
    Object.entries(ENV).filter(
      ([key]) => !/^(ALETHA_PLAYWRIGHT$|PWTEST_|PLAYWRIGHT_CLI_SESSION$|FORCE_COLOR$)/.test(key),
    ),
  ),
  NO_COLOR: "1",
  CI: "1",
};

function build() {
  if (!existsSync(VITE))
    throw new DriveFailure(`the fixture is not installed: run \`${INSTALL}\` first`);
  const dist = join(makeTempDir(), "dist");
  console.log("$ vite build --outDir <temp dir> --emptyOutDir");
  const { code, stdout, stderr } = node([VITE, "build", "--outDir", dist, "--emptyOutDir"], APP);
  console.log(`exit ${code}`);
  if (code !== 0) throw new DriveFailure(`vite build exited ${code}:\n${stdout}${stderr}`);
  const html = readFileSync(join(dist, "index.html"), "utf8");
  if (!html.includes("<title>Aletha reference app</title>")) {
    throw new DriveFailure("the built index.html lacks the reference title");
  }
  return dist;
}

function serve(dist) {
  return createServer((request, response) => {
    const path = request.url === "/" ? "/index.html" : request.url;
    if (path !== "/index.html" && !/^\/assets\/[\w.-]+\.(js|css)$/.test(path)) {
      response.writeHead(404).end();
      return;
    }
    const file = join(dist, path);
    if (!existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] });
    response.end(readFileSync(file));
  });
}

/** Run asynchronously so the server can answer the browser. Assert only on stdout. */
async function command(label, executable, args) {
  try {
    const { stdout } = await run(executable, args, { cwd: ROOT, env });
    return stdout;
  } catch (error) {
    throw new DriveFailure(`${label}: ${error.message}`);
  }
}

function steps(origin) {
  const stable = (text) => text.replaceAll(origin, "<origin>").replaceAll(SESSION, "<session>");
  return async (label, args, includes = [], excludes = []) => {
    const argv = ["drive", "web", ...args, "--session", SESSION];
    const words = argv.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg));
    console.log(stable(`## ${label}\n$ aletha ${words.join(" ")}`));
    const out = stable(await command(label, process.execPath, [BIN, ...argv]));
    process.stdout.write(out);
    console.log("exit 0");
    for (const text of includes) {
      if (!out.includes(text)) throw new DriveFailure(`${label}: missing ${text}`);
    }
    for (const text of excludes) {
      if (out.includes(text)) throw new DriveFailure(`${label}: unexpected ${text}`);
    }
    return out;
  };
}

async function driveTodos(web) {
  const add = ["click", 'role=button[name="Add"]'];
  const field = 'role=textbox[name="New todo"]';
  await web("submit an empty todo", add);
  await web(
    "reject it without appending",
    ["snapshot"],
    ["alert [ref=", "]: Enter a todo first"],
    ["listitem"],
  );
  await web("fill the field", ["fill", field, "Buy milk"]);
  await web("submit with Enter", ["press", "Enter"]);
  await web(
    "the first todo replaces the alert",
    ["snapshot"],
    ["listitem [ref=", "]: Buy milk"],
    ["alert", "Enter a todo first"],
  );
  await web("fill a second todo", ["fill", field, "Walk dog"]);
  await web("submit with Add", add);
  const list = await web("both todos in order", ["snapshot"], [], ["alert"]);
  const items = [...list.matchAll(/- listitem \[ref=\w+\]: (.*)$/gm)].map((match) => match[1]);
  if (items.length !== 2 || items[0] !== "Buy milk" || items[1] !== "Walk dog") {
    throw new DriveFailure(`expected Buy milk then Walk dog, got ${JSON.stringify(items)}`);
  }
}

async function driveApp(web, origin) {
  await web("open the build", ["open", `${origin}/`], ["opened: <origin>/ (session <session>)"]);
  const checked = 'checkbox "Dark mode" [checked]';
  await web(
    "heading and initial controls",
    ["snapshot"],
    [
      'heading "Aletha reference app"',
      'button "Count: 0"',
      'textbox "New todo"',
      'button "Add"',
      'checkbox "Dark mode"',
    ],
    [checked, "alert", "listitem"],
  );
  await web("startup message", ["console"], ["[INFO] reference app ready"]);
  await web("increment", ["click", 'role=button[name="Count: 0"]']);
  await web("the label updates", ["snapshot"], ['button "Count: 1"']);
  await driveTodos(web);
  const background = ["style", "html", "background-color"];
  await web("light background", background, ["rgb(255, 255, 255)"]);
  await web("turn on dark mode", ["click", 'role=checkbox[name="Dark mode"]']);
  await web("dark background", background, ["rgb(26, 26, 26)"]);
  await web("reload", ["reload"], ["ok: reload"]);
  await web("only dark mode persists", ["snapshot"], [checked, 'button "Count: 0"'], ["listitem"]);
  await web("the page stays dark", background, ["rgb(26, 26, 26)"]);
}

export default async function drive() {
  const server = serve(build());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const web = steps(origin);
  try {
    try {
      await driveApp(web, origin);
    } catch (error) {
      await web("clean up after failure", ["close"]).catch((cleanup) =>
        console.error(cleanup.message),
      );
      throw error;
    }
    await web("close the session", ["close"], ["closed: session <session>"], ["was not open"]);
    const list = await command("list sessions", PLAYWRIGHT, ["cli", "list"]);
    if (!/### Browsers|\(no browsers\)/.test(list) || list.includes(`- ${SESSION}:`)) {
      throw new DriveFailure("playwright cli list did not confirm the session is gone");
    }
    console.log("playwright cli list: the session is gone");
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(join(ROOT, ".aletha/.cache/drive", SESSION), { recursive: true, force: true });
  }
}
