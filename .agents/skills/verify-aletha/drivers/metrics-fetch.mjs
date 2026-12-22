// Driver of features/metrics-fetch.md: `aletha metrics fetch` against a local stub of the GitHub
// API. Contract: ../SKILL.md. No token and no network: the stub listens on 127.0.0.1 on a port the
// OS picks (never printed), and the CLI gets a dummy token through its environment.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  ROOT,
  expectRun,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = [
  "metrics/api/graphql-page-1.json",
  "metrics/api/graphql-page-2.json",
  "metrics/api/runs-page-1.json",
  "metrics/api/run-501-attempt-1.json",
  "metrics/api/run-501-jobs.json",
  "metrics/api/run-500-jobs.json",
  "metrics/api/repository.json",
  "metrics/api/branch-rules.json",
  "metrics/api/branch.json",
  "metrics/api/expected-snapshot.json",
];

/** A dummy token: never a real one, recognizable in any output or file it leaks into. */
const TOKEN = "dummy-token-7f3a9c-for-the-local-stub";
const RUNS = "/repos/acme/widgets/actions/runs?created=>=2026-11-01T00:00:00Z&per_page=100";
const JOBS = (id) => `/repos/acme/widgets/actions/runs/${id}/jobs?filter=all&per_page=100`;
const REPO = "/repos/acme/widgets";
const RULES = `${REPO}/rules/branches/main?per_page=100`;
const BRANCH = `${REPO}/branches/main`;
/** The calls for the checks the default branch requires, between the runs and the jobs. */
const CHECKS = [`GET ${REPO}`, `GET ${RULES}`, `GET ${BRANCH}`];
/** When the stub's rate limit resets: a fixed instant, so the output never depends on the clock. */
const RESET = "2026-11-23T13:00:00.000Z";
const SNAPSHOT_PATH = ".aletha/.cache/metrics/github.json";
const ACCESS =
  "metrics fetch: the token needs read access to Pull requests, Actions and Contents (in a workflow: `permissions: { contents: read, pull-requests: read, actions: read }`)";

const fixture = (name) => readFileSync(join(FIXTURES, "metrics/api", name), "utf8");

/** The stub's answer to one request in `mode`: `[status, headers, body]`. */
function answer(mode, method, url, body) {
  if (mode === "401") return [401, {}, '{"message":"Bad credentials"}'];
  if (mode === "limit") {
    const reset = String(Date.parse(RESET) / 1000);
    const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset };
    return [403, headers, '{"message":"API rate limit exceeded"}'];
  }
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
  if (method === "GET" && url === REPO) return [200, {}, fixture("repository.json")];
  if (method === "GET" && url === RULES) {
    if (mode === "rules-403")
      return [403, {}, '{"message":"Resource not accessible by integration"}'];
    return [200, {}, fixture("branch-rules.json")];
  }
  if (method === "GET" && url === BRANCH) return [200, {}, fixture("branch.json")];
  if (method === "GET" && url === JOBS(501)) return [200, {}, fixture("run-501-jobs.json")];
  if (method === "GET" && url === JOBS(500)) {
    if (mode === "jobs-502") return [502, {}, '{"message":"Server Error"}'];
    if (mode === "jobs-403")
      return [403, {}, '{"message":"Resource not accessible by integration"}'];
    if (mode !== "jobs-limit") return [200, {}, fixture("run-500-jobs.json")];
    const reset = String(Date.parse(RESET) / 1000);
    const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset };
    return [403, headers, '{"message":"API rate limit exceeded"}'];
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
function alethaAsync(args, cwd, env) {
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
  const { code, out } = await alethaAsync([...args, "--api-url", stub.url], cwd, {
    ...env,
    GITHUB_TOKEN: TOKEN,
  });
  console.log(`## ${label}`);
  console.log(`$ GITHUB_TOKEN=<dummy> aletha ${args.join(" ")} --api-url <stub>   (cwd: temp dir)`);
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
  if (/octo|LGTM/.test(text)) throw new DriveFailure("the snapshot holds a login or a review");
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
        "fetch: two GraphQL pages (the second ends before --since), one runs page, one earlier attempt, the jobs of each run, newest first",
      cwd: dir,
      exit: 0,
      out: "fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 2 runs) of acme/widgets since 2026-11-01: snapshot.json\nreused 0 runs\n9 API calls\n",
    });
    expectRequests(stub, "fetch", [
      "POST /graphql",
      "POST /graphql",
      `GET ${RUNS}`,
      "GET /repos/acme/widgets/actions/runs/501/attempts/1",
      ...CHECKS,
      `GET ${JOBS(501)}`,
      `GET ${JOBS(500)}`,
    ]);
    const cursors = stub.state.requests.slice(0, 2).map((r) => JSON.parse(r.body).variables.cursor);
    if (cursors[0] !== null || cursors[1] !== "Y3Vyc29yOnYyOpK5MjAyNi0xMS0wNFQwOTowMDowMFo=") {
      throw new DriveFailure(`GraphQL cursors not as expected: ${JSON.stringify(cursors)}`);
    }
    const text = expectSnapshot(file);
    writeFileSync(file, text);

    await expectFetch(stub, {
      label:
        "fetch again into the same file: both runs finished there with jobs, so neither their attempts nor their jobs are asked for",
      cwd: dir,
      exit: 0,
      out: "fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 2 runs) of acme/widgets since 2026-11-01: snapshot.json\nreused 2 runs\n6 API calls\n",
    });
    expectRequests(stub, "reuse", ["POST /graphql", "POST /graphql", `GET ${RUNS}`, ...CHECKS]);
    expectSnapshot(file);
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

    stub.state.mode = "limit";
    const stopped = [
      `metrics fetch: POST /graphql: 403 rate limit reached after 1 API calls; it resets at ${RESET}; not retried`,
      `metrics fetch: nothing written: no part of the range was complete; snapshot.json stays as it was; run the same command again after ${RESET}`,
    ];
    await expectFetch(stub, {
      label: "a rate limit on the PR list fails the fetch",
      cwd: dir,
      exit: 1,
      out: `${stopped.join("\n")}\n`,
    });
    await expectFetch(stub, {
      label: "--allow-rate-limit: the same stop is a warning and exit 0",
      cwd: dir,
      args: [...ARGS, "--allow-rate-limit"],
      exit: 0,
      out: `::warning::metrics fetch stopped at the rate limit: ${stopped.join(" ")}\n${stopped.join("\n")}\n`,
    });
    expectUnchanged(file, text, "rate limit");

    await driveRequiredChecks(stub);
    await driveJobsRateLimit(stub);
    await driveCallBudget(stub);
    await driveServerErrors(stub);

    stub.state.mode = "ok";
    const repo = makeTempDir();
    initRepo(repo, [OWNER_MARKER]);
    git(["remote", "add", "origin", "git@github.com:acme/widgets.git"], repo);
    await expectFetch(stub, {
      label: "defaults: the repository of the origin remote, the snapshot under .aletha/.cache/",
      cwd: repo,
      args: ["metrics", "fetch", "--since", "2026-11-01"],
      exit: 0,
      out: `fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 2 runs) of acme/widgets since 2026-11-01: ${SNAPSHOT_PATH}\nreused 0 runs\n9 API calls\n`,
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

/**
 * The rulesets behind a 403 the token has no right to: the fetch goes on, the snapshot names them
 * as unread and keeps what classic protection requires, and a line says so.
 */
async function driveRequiredChecks(stub) {
  const dir = makeTempDir();
  stub.state.mode = "rules-403";
  await expectFetch(stub, {
    label: "a 403 on the rulesets of the default branch: recorded as unread, not as none; exit 0",
    cwd: dir,
    exit: 0,
    out: "fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 2 runs) of acme/widgets since 2026-11-01: snapshot.json\nreused 0 runs\n9 API calls\nrequired checks: GitHub did not let the token read the ruleset of main\n",
  });
  const { requiredChecks } = JSON.parse(readFileSync(join(dir, "snapshot.json"), "utf8"));
  const contexts = requiredChecks.checks.map(({ context, source }) => `${context} (${source})`);
  if (
    contexts.join(", ") !== "docs (branch protection), gate (branch protection)" ||
    requiredChecks.unread.join() !== "ruleset"
  ) {
    throw new DriveFailure(`403 on the rulesets: got ${JSON.stringify(requiredChecks)}`);
  }
  console.log("the snapshot holds the checks of classic protection and names the ruleset unread\n");
}

/**
 * A rate limit on the jobs of run 500 (403, no requests left): fetch writes what it has, says how
 * many runs lack jobs and when to go on, and exits 0; the next fetch reuses run 501 and asks only
 * for the jobs of run 500.
 */
async function driveJobsRateLimit(stub) {
  const dir = makeTempDir();
  const file = join(dir, "snapshot.json");
  stub.state.mode = "jobs-limit";
  await expectFetch(stub, {
    label: "a rate limit on a jobs call: the snapshot is written without those jobs; exit 0",
    cwd: dir,
    exit: 0,
    out: `fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 1 runs) of acme/widgets since 2026-11-01: snapshot.json\nreused 0 runs\n9 API calls\nrate limit reached: 1 runs without jobs; fetch again after ${RESET}\n`,
  });
  const partial = JSON.parse(readFileSync(file, "utf8"));
  const lacking = partial.runs.filter((run) => run.attempts.some((a) => a.jobs === undefined));
  if (JSON.stringify(lacking.map((run) => run.id)) !== "[500]") {
    throw new DriveFailure(`expected only run 500 without jobs, got ${JSON.stringify(lacking)}`);
  }
  console.log("the snapshot holds the jobs of run 501; run 500 has none\n");
  stub.state.mode = "ok";
  await expectFetch(stub, {
    label: "the next fetch reuses run 501 and asks only for the jobs of run 500",
    cwd: dir,
    exit: 0,
    out: "fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 2 runs) of acme/widgets since 2026-11-01: snapshot.json\nreused 1 runs\n7 API calls\n",
  });
  expectRequests(stub, "continue", [
    "POST /graphql",
    "POST /graphql",
    `GET ${RUNS}`,
    ...CHECKS,
    `GET ${JOBS(500)}`,
  ]);
  expectSnapshot(file);
}

/**
 * `--max-calls`: a budget that ends in the jobs calls stops them before the call beyond it,
 * unsent, writes every run (run 500 without jobs) and exits 0; one that ends before the attempts
 * call stops there, writes nothing and exits 1; `0` is refused before any call.
 */
async function driveCallBudget(stub) {
  stub.state.mode = "ok";
  const dir = makeTempDir();
  const file = join(dir, "snapshot.json");
  await expectFetch(stub, {
    label: "--max-calls 8: the ninth call (the jobs of run 500) is not sent; exit 0",
    cwd: dir,
    args: [...ARGS, "--max-calls", "8"],
    exit: 0,
    out: "fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 1 runs) of acme/widgets since 2026-11-01: snapshot.json\nreused 0 runs\n8 API calls\n--max-calls 8 reached: 1 runs without jobs; fetch again for their jobs\n",
  });
  expectRequests(stub, "--max-calls 8", [
    "POST /graphql",
    "POST /graphql",
    `GET ${RUNS}`,
    "GET /repos/acme/widgets/actions/runs/501/attempts/1",
    ...CHECKS,
    `GET ${JOBS(501)}`,
  ]);
  const partial = JSON.parse(readFileSync(file, "utf8"));
  const lacking = partial.runs.filter((run) => run.attempts.some((a) => a.jobs === undefined));
  if (JSON.stringify(lacking.map((run) => run.id)) !== "[500]") {
    throw new DriveFailure(`expected only run 500 without jobs, got ${JSON.stringify(lacking)}`);
  }
  console.log("the snapshot holds the jobs of run 501; run 500 has none\n");

  const fresh = makeTempDir();
  await expectFetch(stub, {
    label: "--max-calls 3: the attempts call is not sent; nothing written; exit 1",
    cwd: fresh,
    args: [...ARGS, "--max-calls", "3"],
    exit: 1,
    out: "metrics fetch: --max-calls 3 reached before GET /repos/acme/widgets/actions/runs/501/attempts/1; not sent\nmetrics fetch: nothing written: no part of the range was complete; snapshot.json stays as it was; run it with a higher --max-calls\n",
  });
  expectRequests(stub, "--max-calls 3", ["POST /graphql", "POST /graphql", `GET ${RUNS}`]);
  if (existsSync(join(fresh, "snapshot.json"))) {
    throw new DriveFailure("--max-calls 3 wrote a snapshot");
  }
  console.log("--max-calls 3: no snapshot.json written\n");

  await expectFetch(stub, {
    label: "--max-calls 0 is refused before any call",
    cwd: fresh,
    args: [...ARGS, "--max-calls", "0"],
    exit: 1,
    out: 'metrics fetch: --max-calls must be a whole number from 1 on, got "0"\n',
  });
  expectRequests(stub, "--max-calls 0", []);
}

/**
 * A 502 on every try of the jobs call of run 500 (#576): the client tries it three times, then the
 * fetch keeps the run without jobs, says so in its last line and exits 0; `metrics summary` reads
 * that snapshot and names the measure the run leaves out. A 403 there is no such failure: one try,
 * exit 1, nothing written.
 */
async function driveServerErrors(stub) {
  const dir = makeTempDir();
  initRepo(dir, [OWNER_MARKER, "snapshot.json"]);
  git(["commit", "-q", "--allow-empty", "-m", "base"], dir);
  stub.state.mode = "jobs-502";
  await expectFetch(stub, {
    label: "a 502 on every try of the jobs of run 500: the run is kept without jobs; exit 0",
    cwd: dir,
    exit: 0,
    out: `fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 1 runs) of acme/widgets since 2026-11-01: snapshot.json\nreused 0 runs\n11 API calls\nmetrics fetch: GET ${JOBS(500)}: 502 Server Error after 3 tries; the run is kept without jobs\n1 jobs calls failed: 1 runs without jobs; fetch again for their jobs\n`,
  });
  const tries = stub.state.requests.slice(-3).map((r) => r.url);
  if (JSON.stringify(tries) !== JSON.stringify([JOBS(500), JOBS(500), JOBS(500)])) {
    throw new DriveFailure(
      `expected three tries of the jobs of run 500, got ${JSON.stringify(tries)}`,
    );
  }
  expectRun({
    label: "metrics summary reads that snapshot and names what the run without jobs leaves out",
    args: [
      "metrics",
      "summary",
      "--ref",
      "HEAD",
      "--until",
      "2026-11-04",
      "--window",
      "3",
      "--github",
      "snapshot.json",
    ],
    cwd: dir,
    exit: 0,
    includes: ["not measured: CI minutes (1 run without job data"],
  });

  const fresh = makeTempDir();
  stub.state.mode = "jobs-403";
  await expectFetch(stub, {
    label: "a 403 on the jobs of run 500 fails the fetch as before: one try, exit 1",
    cwd: fresh,
    exit: 1,
    out: `metrics fetch: GET ${JOBS(500)}: 403 Resource not accessible by integration\n${ACCESS}\n`,
  });
  const jobsCalls = stub.state.requests.filter((r) => r.url === JOBS(500)).length;
  if (jobsCalls !== 1)
    throw new DriveFailure(`403: the jobs of run 500 were asked ${jobsCalls} times`);
  if (existsSync(join(fresh, "snapshot.json")))
    throw new DriveFailure("403: a snapshot was written");
  console.log("403: the jobs of run 500 were asked once; no snapshot.json written\n");
}
