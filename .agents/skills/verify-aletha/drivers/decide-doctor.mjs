import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";
import { BIN, DriveFailure, ENV, FIXTURES, copyFixture, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = [
  "decide/doctor-policy.json",
  "decide/doctor-request.json",
  "decide/doctor-reply.json",
];

/** A ticket branch under the fixture policy's prefix `feature/`: the probe is ticket 7's. */
const BRANCH = "feature/7-doctor-probe";
const PENDING = ".aletha/.cache/usage/pending";
const LEDGER = ".aletha/evidence/7/usage.jsonl";

function gitIn(cwd, env, args) {
  const identity = [
    "-c",
    "user.name=aletha-verify",
    "-c",
    "user.email=aletha-verify@example.invalid",
  ];
  const result = spawnSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new DriveFailure(`git ${args.join(" ")}: ${result.stderr.trim()}`);
}

/**
 * A fresh copy of the fixture with `decisionModel` in its policy, committed on `main`, then on
 * ticket branch 7, in an isolated home without a harness, key or local folder policy.
 */
function ticketRepo(decisionModel) {
  const cwd = copyFixture("decide");
  const home = makeTempDir();
  const env = {
    PATH: ENV.PATH,
    HOME: home,
    ALETHA_HOME: join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "",
    NO_COLOR: "1",
  };
  initScratchGit({ cwd, env, branch: "main", quiet: true });
  const policy = JSON.parse(readFileSync(join(cwd, "doctor-policy.json"), "utf8"));
  if (decisionModel) policy.decisionModel = decisionModel;
  mkdirSync(join(cwd, ".aletha"));
  writeFileSync(join(cwd, ".aletha/policy.json"), JSON.stringify(policy));
  writeFileSync(join(cwd, ".gitignore"), ".aletha/.cache/\n");
  gitIn(cwd, env, ["add", "-A"]);
  gitIn(cwd, env, ["commit", "-qm", "base"]);
  gitIn(cwd, env, ["switch", "-qc", BRANCH]);
  return { cwd, env };
}

/** How many calls are staged under the work tree: none when the folder is missing or no folder. */
function stagedCalls(cwd) {
  const root = join(cwd, PENDING);
  if (!existsSync(root) || !statSync(root).isDirectory()) return 0;
  return readdirSync(root).reduce(
    (count, binding) => count + readdirSync(join(root, binding)).length,
    0,
  );
}

/** `aletha decide doctor` in a fresh ticket repo; `prepare(cwd, env)` first, naming what it did. */
async function run(label, decisionModel, exit, expected, prepare = () => `on ${BRANCH}`) {
  const { cwd, env } = ticketRepo(decisionModel);
  console.log(`## ${label}\n$ aletha decide doctor   (${prepare(cwd, env)})`);
  const child = spawn(process.execPath, [BIN, "decide", "doctor"], { cwd, env });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (text) => {
    out += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text) => {
    err += text;
  });
  await once(child, "close");
  process.stdout.write(out + err);
  console.log(`exit ${child.exitCode}`);
  if (child.exitCode !== exit || out + err !== expected) {
    throw new DriveFailure(`${label}: expected exit ${exit} and ${JSON.stringify(expected)}`);
  }
  return { cwd, env };
}

/**
 * Imports what the run staged with `usage record --allow-none` on ticket branch 7, the one
 * importer, and checks that ticket 7's usage file then holds exactly `expected` (calls without ID
 * and time), nothing else, and that the import sent no request.
 */
function recorded(label, { cwd, env }, expected, requests) {
  const sent = requests.length;
  if (stagedCalls(cwd) !== expected.length) {
    throw new DriveFailure(`${label}: expected ${expected.length} staged calls`);
  }
  gitIn(cwd, env, ["switch", "-q", BRANCH]);
  console.log(`$ aletha usage record --allow-none   (on ${BRANCH})`);
  const result = spawnSync(process.execPath, [BIN, "usage", "record", "--allow-none"], {
    cwd,
    env,
    encoding: "utf8",
  });
  const imported = result.stdout.split("\n").filter((line) => line.includes("advisory"));
  console.log(imported.length > 0 ? imported.join("\n") : "(no advisory call imported)");
  console.log(`exit ${result.status}`);
  const text = existsSync(join(cwd, LEDGER)) ? readFileSync(join(cwd, LEDGER), "utf8") : "";
  const calls = text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const { callId, at, ...call } = JSON.parse(line);
      console.log(
        JSON.stringify({ callId: callId && "<uuid>", at: at && "<dispatch time>", ...call }),
      );
      return call;
    });
  if (result.status !== 0 || !isDeepStrictEqual(calls, expected)) {
    throw new DriveFailure(
      `${label}: expected exit 0 and ${LEDGER} to hold ${JSON.stringify(expected)}`,
    );
  }
  if (requests.length !== sent) throw new DriveFailure(`${label}: usage record sent a request`);
  console.log("");
}

function checkRequests(label, requests, expected) {
  if (requests.length !== 1)
    throw new DriveFailure(`${label}: expected one POST, saw ${requests.length}`);
  const [request] = requests;
  if (request.method !== "POST" || request.path !== "/v1/systemone" || request.auth !== undefined) {
    throw new DriveFailure(`${label}: expected POST /v1/systemone without authorization`);
  }
  let body;
  try {
    body = JSON.parse(request.body);
  } catch {
    throw new DriveFailure(`${label}: the POST body was not valid JSON`);
  }
  if (!isDeepStrictEqual(body, expected)) {
    throw new DriveFailure(
      `${label}: expected only the configured model, fixed text and one question`,
    );
  }
  console.log("stub saw one keyless POST /v1/systemone with the fixed probe\n");
}

export default async function drive() {
  const fixturesDir = join(FIXTURES, "decide");
  const expected = JSON.parse(readFileSync(join(fixturesDir, "doctor-request.json"), "utf8"));
  const reply = readFileSync(join(fixturesDir, "doctor-reply.json"), "utf8");
  const requests = [];
  let status = 200;
  const server = createServer((req, res) => {
    const request = {
      method: req.method,
      path: req.url,
      auth: req.headers.authorization,
      body: "",
    };
    requests.push(request);
    req.setEncoding("utf8").on("data", (text) => {
      request.body += text;
    });
    req.on("end", () => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(status === 200 ? reply : "private-response-marker");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const call = { schema: 2, issue: 7, provider: "local" };
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const local = { provider: "local", model: "kev-latest", baseUrl: url };
    const off = await run("off", null, 0, "decision model: not configured\n");
    if (requests.length !== 0) throw new DriveFailure("off: unexpected request");
    recorded("off", off, [], requests);
    const hosted = { provider: "typesafe", model: "jev-1.14.0" };
    const keyless = await run(
      "no access",
      hosted,
      1,
      "decision model: typesafe jev-1.14.0: no access\nfix: set TYPESAFE_API_KEY and retry aletha decide doctor\n",
    );
    if (requests.length !== 0) throw new DriveFailure("no access: unexpected request");
    recorded("no access", keyless, [], requests);
    const lines =
      "decision model: local kev-latest: answered\ndecision: skyBlue = yes (model: kev-1.0)\n";
    const answered = await run("answered", local, 0, lines);
    checkRequests("answered", requests, expected);
    const measured = { measurement: "measured", model: "kev-1.0", input: 9, output: 2 };
    recorded("answered", answered, [{ ...call, ...measured }], requests);
    requests.length = 0;
    const offTicket = await run("off a ticket branch", local, 0, lines, (cwd, env) => {
      gitIn(cwd, env, ["switch", "-qc", "topic"]);
      return "on topic, an ordinary branch";
    });
    checkRequests("off a ticket branch", requests, expected);
    recorded("off a ticket branch", offTicket, [], requests);
    requests.length = 0;
    const unstaged = await run(
      "staging refused",
      local,
      0,
      `${lines}decision model: usage not staged\n`,
      (cwd) => {
        mkdirSync(join(cwd, ".aletha/.cache/usage"), { recursive: true });
        writeFileSync(join(cwd, PENDING), "not a folder\n");
        return `on ${BRANCH}, ${PENDING} a file`;
      },
    );
    checkRequests("staging refused", requests, expected);
    recorded("staging refused", unstaged, [], requests);
    requests.length = 0;
    status = 503;
    const unavailable = await run(
      "unavailable",
      local,
      1,
      "decision model: local kev-latest: HTTP 503\nfix: check the provider service and configured model, then retry aletha decide doctor\n",
    );
    checkRequests("unavailable", requests, expected);
    recorded("unavailable", unavailable, [{ ...call, measurement: "unknown" }], requests);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}
