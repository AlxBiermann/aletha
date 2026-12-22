// Driver of features/reference-http-api.md: the reference API in a temp copy, driven with
// `aletha drive http` and judged by its SQLite file with `aletha drive db`; then the same create
// against a copy that answers 201 without storing. Contract: ../SKILL.md.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DriveFailure, ENV, aletha, copyFixture, node } from "../scripts/drive.mjs";

const APP = "reference/http-api";
export const fixtures = ["package.json", "server.mjs", "store.mjs", "smoke.mjs"].map(
  (file) => `${APP}/${file}`,
);

const READY = /^Aletha reference API listening on (http:\/\/127\.0\.0\.1:\d+)$/;
const SOURCE = ["--sqlite", "todos.db"];
const STORES = "store.add({ title: readTitle(title), done: false })";
const FORGETS = "{ id: 3, title: readTitle(title), done: false }";

/** Starts the API of the copy `cwd`; resolves to its address and a function that ends it. */
function start(cwd) {
  const args = ["--disable-warning=ExperimentalWarning", "server.mjs"];
  const env = { ...ENV, REFERENCE_DB: "todos.db", PORT: "0" };
  const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const stop = () => {
    child.kill("SIGTERM");
    return exited;
  };
  return new Promise((resolve, reject) => {
    void exited.then((code) => reject(new DriveFailure(`the API exited with ${code}`)));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const url = READY.exec(line)?.[1];
      if (url !== undefined) resolve({ url, stop });
    });
  });
}

/** `aletha drive <args>` in the copy: prints the call, checks exit code and texts. */
function caller(cwd, url) {
  return (label, args, { exit = 0, includes = [] } = {}) => {
    const { code, out } = aletha(["drive", ...args], cwd);
    const shown = (text) => text.replaceAll(url, "<url>");
    console.log(
      `## ${label}\n$ aletha drive ${shown(args.join(" "))}\n${shown(out)}exit ${code}\n`,
    );
    if (code !== exit) throw new DriveFailure(`${label}: expected exit ${exit}, got ${code}`);
    for (const text of includes) {
      if (!out.includes(text)) throw new DriveFailure(`${label}: missing ${JSON.stringify(text)}`);
    }
  };
}

const changes = (added, removed, changed) =>
  `table todos: ${added} added, ${removed} removed, ${changed} changed\n`;
const ROW = '{"id":3,"title":"Buy milk","done":0}';

function create(run, url) {
  run("take a snapshot", ["db", "snapshot", "start", "--table", "todos", ...SOURCE]);
  run("a create answers 201 with the todo", [
    ...["http", "POST", `${url}/todos`, "--body", '{"title":"Buy milk"}'],
    ...["--expect-status", "201", "--expect-json", '/title="Buy milk"', "--save", "id=/id"],
  ]);
}

const stored = ["db", "query", "SELECT * FROM todos WHERE id = 3", ...SOURCE, "--expect", ROW];

function journeys(run, url) {
  run("the health route answers", [
    ...["http", "GET", `${url}/api/health`, "--expect-status", "200", "--expect-json", "/ok=true"],
  ]);
  create(run, url);
  run("the todo is in the table", stored);
  run("an empty title is refused", [
    ...["http", "POST", `${url}/todos`, "--body", '{"title":" "}'],
    ...["--expect-status", "422", "--expect-json", '/error="title must not be empty"'],
  ]);
  run("and stores nothing", ["db", "diff", "start"], {
    includes: [changes(1, 0, 0), `  + ${ROW}\n`],
  });
  run("take another snapshot", ["db", "snapshot", "todo", "--table", "todos", ...SOURCE]);
  run("the todo is checked", [
    ...["http", "PATCH", `${url}/todos/%{id}`, "--body", '{"done":true}'],
    ...["--expect-status", "200", "--expect-json", "/done=true"],
  ]);
  run("which changes one column", ["db", "diff", "todo"], {
    includes: [changes(0, 0, 1), "  ~ id=3: done 0 -> 1\n"],
  });
  run("the todo is deleted", ["http", "DELETE", `${url}/todos/%{id}`, "--expect-status", "204"]);
  run("which removes the row", ["db", "diff", "todo"], { includes: [changes(0, 1, 0)] });
}

/** The create against a copy whose handler answers without storing: only the table tells. */
async function fault() {
  const cwd = copyFixture(APP);
  const file = join(cwd, "server.mjs");
  const source = readFileSync(file, "utf8");
  if (!source.includes(STORES)) throw new DriveFailure(`server.mjs no longer holds "${STORES}"`);
  writeFileSync(file, source.replace(STORES, FORGETS));
  const { url, stop } = await start(cwd);
  const run = caller(cwd, url);
  try {
    create(run, url);
    run("planted fault: the table shows that nothing was stored", stored, {
      exit: 1,
      includes: ["rows: 0\n", "drive db: expected 1 row(s), got 0\n"],
    });
  } finally {
    await stop();
  }
}

export default async function drive() {
  const cwd = copyFixture(APP);
  const smoke = node(["smoke.mjs"], cwd);
  if (smoke.stdout !== "smoke ok: ".concat(cwd.split("/").at(-1), "\n") || smoke.code !== 0) {
    throw new DriveFailure(`smoke: exit ${smoke.code}: ${smoke.stdout}${smoke.stderr}`);
  }
  const { url, stop } = await start(cwd);
  try {
    journeys(caller(cwd, url), url);
  } finally {
    await stop();
  }
  await fault();
}
