import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

async function run(label, url, exit, expected) {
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
  if (url) policy.decisionModel = { provider: "local", model: "kev-latest", baseUrl: url };
  mkdirSync(join(cwd, ".aletha"));
  writeFileSync(join(cwd, ".aletha/policy.json"), JSON.stringify(policy));

  console.log(`## ${label}\n$ aletha decide doctor`);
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
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    await run("off", null, 0, "decision model: not configured\n");
    if (requests.length !== 0) throw new DriveFailure("off: unexpected request");
    await run(
      "answered",
      url,
      0,
      "decision model: local kev-latest: answered\ndecision: skyBlue = yes (model: kev-1.0)\n",
    );
    checkRequests("answered", requests, expected);
    requests.length = 0;
    status = 503;
    await run(
      "unavailable",
      url,
      1,
      "decision model: local kev-latest: HTTP 503\nfix: check the provider service and configured model, then retry aletha decide doctor\n",
    );
    checkRequests("unavailable", requests, expected);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}
