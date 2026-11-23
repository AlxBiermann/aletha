// Driver of features/metrics-fetch.md: `trellis metrics fetch` against a local stub of the GitHub
// API. Contract: ../SKILL.md. No token and no network: the stub listens on 127.0.0.1 on a port the
// OS picks (never printed), and the CLI gets a dummy token through its environment.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  ROOT,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = [
  "metrics/api/graphql-page-1.json",
  "metrics/api/graphql-page-2.json",
  "metrics/api/runs-page-1.json",
  "metrics/api/run-501-attempt-1.json",
  "metrics/api/expected-snapshot.json",
];

/** A dummy token: never a real one, recognizable in any output or file it leaks into. */
const TOKEN = "dummy-token-7f3a9c-for-the-local-stub";
const RUNS = "/repos/acme/widgets/actions/runs?created=>=2026-11-01T00:00:00Z&per_page=100";
const SNAPSHOT_PATH = ".trellis/.cache/metrics/github.json";
const ACCESS =
  "metrics fetch: the token needs read access to Pull requests, Actions and Contents (in a workflow: `permissions: { contents: read, pull-requests: read, actions: read }`)";

const fixture = (name) => readFileSync(join(FIXTURES, "metrics/api", name), "utf8");

/** The stub's answer to one request in `mode`: `[status, headers, body]`. */
function answer(mode, method, url, body) {
  if (mode === "401") return [401, {}, '{"message":"Bad credentials"}'];
  if (method === "POST" && url === "/graphql") {
    const { variables } = JSON.parse(body);
    return [
      200,
      {},
      fixture(variables.cursor === null ? "graphql-page-1.json" : "graphql-page-2.json"),
    ];
  }
  if (method === "GET" && decodeURIComponent(url) === RUNS) {
    if (mode === "no-runs") return [200, {}, '{"total_count":2}'];
    if (mode === "redirect") return [302, { location: "http://elsewhere.invalid/runs" }, ""];
    return [200, {}, fixture("runs-page-1.json")];
  }
  if (method === "GET" && url === "/repos/acme/widgets/actions/runs/501/attempts/1") {
    return [200, {}, fixture("run-501-attempt-1.json")];
  }
  return [404, {}, '{"message":"Not Found"}'];
}

/** Starts the stub; `state.mode` picks its answers, `state.requests` records every request. */
async function startStub() {
  const state = { mode: "ok", requests: [] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { method = "", url = "" } = req;
      state.requests.push({
        method,
        url: decodeURIComponent(url),
        auth: req.headers.authorization,
        body,
      });
      const [status, headers, text] = answer(state.mode, method, url, body);
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(text);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stop = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { url: `http://127.0.0.1:${server.address().port}`, state, stop };
}

/** Runs the CLI without blocking (the stub answers in this process); stdout, then stderr. */
function trellisAsync(args, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, out: out + err }));
  });
}

/** The default `metrics fetch` call of the cases; `--api-url` is added. */
const ARGS = [
  "metrics",
  "fetch",
  "--repo",
  "acme/widgets",
  "--since",
  "2026-11-01",
  "--out",
  "snapshot.json",
];

/** Runs `metrics fetch` against the stub, prints the transcript, asserts exit code and output. */
async function expectFetch(stub, { label, cwd, exit, out: expected, args = ARGS }) {
  const env = Object.fromEntries(
    Object.entries(ENV).filter(([key]) => key !== "GITHUB_TOKEN" && key !== "GH_TOKEN"),
  );
  stub.state.requests.length = 0;
  const { code, out } = await trellisAsync([...args, "--api-url", stub.url], cwd, {
    ...env,
    GITHUB_TOKEN: TOKEN,
  });
  console.log(`## ${label}`);
  console.log(
    `$ GITHUB_TOKEN=<dummy> trellis ${args.join(" ")} --api-url <stub>   (cwd: temp dir)`,
  );
  process.stdout.write(out);
  console.log(`exit ${code}`);
  if (code !== exit || out !== expected) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and output ${JSON.stringify(expected)}, got exit ${code} and ${JSON.stringify(out)}`,
    );
  }
  if (out.includes(TOKEN)) throw new DriveFailure(`${label}: the output holds the token`);
  for (const request of stub.state.requests) {
    if (request.auth !== `Bearer ${TOKEN}`) {
      throw new DriveFailure(`${label}: ${request.method} ${request.url} came without the token`);
    }
  }
  console.log(`stub saw: ${stub.state.requests.map((r) => `${r.method} ${r.url}`).join(", ")}`);
  console.log("ok\n");
}

function expectRequests(stub, label, expected) {
  const seen = stub.state.requests.map((r) => `${r.method} ${r.url}`);
  if (JSON.stringify(seen) !== JSON.stringify(expected)) {
    throw new DriveFailure(
      `${label}: expected requests ${JSON.stringify(expected)}, got ${JSON.stringify(seen)}`,
    );
  }
}

/** The snapshot as written, checked against the expected one with `fetchedAt` left out. */
function expectSnapshot(file) {
  const text = readFileSync(file, "utf8");
  if (text.includes(TOKEN)) throw new DriveFailure("the snapshot holds the token");
  if (text.includes("octocat")) throw new DriveFailure("the snapshot holds a login");
  const actual = { ...JSON.parse(text), fetchedAt: "(any)" };
  const expected = JSON.parse(fixture("expected-snapshot.json"));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new DriveFailure(
      `snapshot differs from fixtures/metrics/api/expected-snapshot.json:\n${text}`,
    );
  }
  if (
    !/^\{\n {2}"schema": 1,\n {2}"repo": "acme\/widgets",\n {2}"since": "2026-11-01",\n {2}"fetchedAt": "\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ",\n/.test(
      text,
    )
  ) {
    throw new DriveFailure(`snapshot keys or fetchedAt not as expected:\n${text.slice(0, 200)}`);
  }
  console.log(
    "the snapshot equals fixtures/metrics/api/expected-snapshot.json but for fetchedAt; no token, no login\n",
  );
  return text;
}

/** `file` must still hold exactly `text`. */
function expectUnchanged(file, text, label) {
  if (readFileSync(file, "utf8") !== text) throw new DriveFailure(`${label}: the snapshot changed`);
  console.log(`${label}: snapshot.json is byte-identical\n`);
}

export default async function drive() {
  const stub = await startStub();
  try {
    const dir = makeTempDir();
    const file = join(dir, "snapshot.json");
    await expectFetch(stub, {
      label:
        "fetch: two GraphQL pages (the second ends before --since), one runs page, one earlier attempt",
      cwd: dir,
      exit: 0,
      out: "fetched 3 merged PRs and 2 workflow runs (3 attempts) of acme/widgets since 2026-11-01: snapshot.json\n4 API calls\n",
    });
    expectRequests(stub, "fetch", [
      "POST /graphql",
      "POST /graphql",
      `GET ${RUNS}`,
      "GET /repos/acme/widgets/actions/runs/501/attempts/1",
    ]);
    const cursors = stub.state.requests.slice(0, 2).map((r) => JSON.parse(r.body).variables.cursor);
    if (cursors[0] !== null || cursors[1] !== "Y3Vyc29yOnYyOpK5MjAyNi0xMS0wNFQwOTowMDowMFo=") {
      throw new DriveFailure(`GraphQL cursors not as expected: ${JSON.stringify(cursors)}`);
    }
    const text = expectSnapshot(file);
    writeFileSync(file, text);

    stub.state.mode = "401";
    await expectFetch(stub, {
      label: "401: the error and the access it needs; the snapshot stays as it was",
      cwd: dir,
      exit: 1,
      out: `metrics fetch: POST /graphql: 401 Bad credentials\n${ACCESS}\n`,
    });
    expectUnchanged(file, text, "401");

    stub.state.mode = "no-runs";
    await expectFetch(stub, {
      label: "a runs response without workflow_runs names the call and the field",
      cwd: dir,
      exit: 1,
      out: `metrics fetch: GET ${RUNS}: the response lacks the expected fields:\n  workflow_runs: required\n`,
    });
    expectUnchanged(file, text, "no workflow_runs");

    stub.state.mode = "redirect";
    await expectFetch(stub, {
      label: "a redirect to another host is refused; nothing is sent there",
      cwd: dir,
      exit: 1,
      out: `metrics fetch: GET ${RUNS}: 302 redirect to another host (http://elsewhere.invalid) refused; the token is only sent to the --api-url host\n`,
    });
    expectRequests(stub, "redirect", ["POST /graphql", "POST /graphql", `GET ${RUNS}`]);
    expectUnchanged(file, text, "redirect");

    stub.state.mode = "ok";
    const repo = makeTempDir();
    initRepo(repo, [OWNER_MARKER]);
    git(["remote", "add", "origin", "git@github.com:acme/widgets.git"], repo);
    await expectFetch(stub, {
      label: "defaults: the repository of the origin remote, the snapshot under .trellis/.cache/",
      cwd: repo,
      args: ["metrics", "fetch", "--since", "2026-11-01"],
      exit: 0,
      out: `fetched 3 merged PRs and 2 workflow runs (3 attempts) of acme/widgets since 2026-11-01: ${SNAPSHOT_PATH}\n4 API calls\n`,
    });
    expectSnapshot(join(repo, SNAPSHOT_PATH));
    const ignored = spawnSync("git", ["check-ignore", "-q", SNAPSHOT_PATH], {
      cwd: ROOT,
      env: ENV,
    });
    if (ignored.status !== 0) throw new DriveFailure(`${SNAPSHOT_PATH} is not git-ignored here`);
    console.log(`${SNAPSHOT_PATH} is git-ignored in this repository\n`);
  } finally {
    await stub.stop();
  }
}
