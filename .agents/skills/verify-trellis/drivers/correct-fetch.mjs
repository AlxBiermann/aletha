// Driver of features/correct-fetch.md: `trellis correct fetch` against a local stub of the GitHub
// GraphQL API. Contract: ../SKILL.md. No token and no network: the stub listens on 127.0.0.1 on a
// port the OS picks (never printed), and the CLI gets a dummy token through its environment.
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
  "corrections/api/graphql-page-1.json",
  "corrections/api/graphql-page-2.json",
  "corrections/api/threads-8-page-2.json",
  "corrections/api/expected-snapshot.json",
];

/** A dummy token: never a real one, recognizable in any output or file it leaks into. */
const TOKEN = "dummy-token-5c1e8b-for-the-local-stub";
const PAGE_2 = "cGFnZS0y";
const THREADS_8 = "dGhyZWFkcy0z";
const SNAPSHOT_PATH = ".trellis/.cache/corrections/github.json";
const ACCESS =
  "correct fetch: the token needs read access to Pull requests and Contents (in a workflow: `permissions: { contents: read, pull-requests: read }`)";
const FETCHED =
  "fetched 3 pull requests (2 reviews, 4 review threads) of acme/widgets since 2026-11-01";

const fixture = (name) => readFileSync(join(FIXTURES, "corrections/api", name), "utf8");

/** Every login in the recorded responses: none may reach the output or the snapshot. */
const LOGINS = [
  ...new Set(
    ["graphql-page-1.json", "graphql-page-2.json", "threads-8-page-2.json"].flatMap((name) =>
      [...fixture(name).matchAll(/"login": "([^"]+)"/g)].map((match) => match[1]),
    ),
  ),
];

/** The stub's answer to one GraphQL request in `mode`: `[status, body]`. */
function answer(mode, method, url, body) {
  if (mode === "401") return [401, '{"message":"Bad credentials"}'];
  if (method !== "POST" || url !== "/graphql") return [404, '{"message":"Not Found"}'];
  const { query, variables } = JSON.parse(body);
  if (query.includes("reviewThreads(first: 100, after:")) {
    if (variables.number === 8 && variables.cursor === THREADS_8) {
      return [200, fixture("threads-8-page-2.json")];
    }
  } else if (variables.cursor === null) {
    return [200, fixture("graphql-page-1.json")];
  } else if (variables.cursor === PAGE_2) {
    return [200, fixture("graphql-page-2.json")];
  }
  return [200, JSON.stringify({ errors: [{ message: `unexpected request ${body}` }] })];
}

/** Starts the stub; `state.mode` picks its answers, `state.requests` records every request. */
async function startStub() {
  const state = { mode: "ok", requests: [] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { method = "", url = "" } = req;
      state.requests.push({ method, url, auth: req.headers.authorization, body });
      const [status, text] = answer(state.mode, method, url, body);
      res.writeHead(status, { "content-type": "application/json" });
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

const ARGS = [
  "correct",
  "fetch",
  "--repo",
  "acme/widgets",
  "--since",
  "2026-11-01",
  "--out",
  "snapshot.json",
];

/** Throws when `text` holds the token or a login of the fixtures. */
function expectNoSecrets(text, what) {
  if (text.includes(TOKEN)) throw new DriveFailure(`${what} holds the token`);
  const login = LOGINS.find((name) => new RegExp(`\\b${name}\\b`).test(text));
  if (login !== undefined) throw new DriveFailure(`${what} holds the login ${login}`);
}

/** Runs `correct fetch` against the stub, prints the transcript, asserts exit code and output. */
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
  expectNoSecrets(out, `${label}: the output`);
  for (const request of stub.state.requests) {
    if (request.auth !== `Bearer ${TOKEN}`) {
      throw new DriveFailure(`${label}: ${request.method} ${request.url} came without the token`);
    }
  }
  console.log(`stub saw: ${stub.state.requests.map((r) => `${r.method} ${r.url}`).join(", ")}`);
  console.log("ok\n");
}

/** The variables of each request, and that no query asks for a body or any other text field. */
function expectQueries(stub) {
  const seen = stub.state.requests.map((r) => {
    const { query, variables } = JSON.parse(r.body);
    if (/\b(body\w*|title)\b/.test(query)) {
      throw new DriveFailure(`a query asks for text: ${query}`);
    }
    return variables;
  });
  const expected = [
    { owner: "acme", name: "widgets", cursor: null },
    { owner: "acme", name: "widgets", number: 8, cursor: THREADS_8 },
    { owner: "acme", name: "widgets", cursor: PAGE_2 },
  ];
  if (JSON.stringify(seen) !== JSON.stringify(expected)) {
    throw new DriveFailure(`GraphQL variables not as expected: ${JSON.stringify(seen)}`);
  }
  console.log(
    "queries: page 1, the second thread page of #8 by its own cursor, page 2 (it ends before --since, so no page 3 and no call for #3's threads); no query asks for a body or a title\n",
  );
}

/** The snapshot as written, checked against the expected one with `fetchedAt` left out. */
function expectSnapshot(file) {
  const text = readFileSync(file, "utf8");
  expectNoSecrets(text, "the snapshot");
  const actual = { ...JSON.parse(text), fetchedAt: "(any)" };
  const expected = JSON.parse(fixture("expected-snapshot.json"));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new DriveFailure(
      `snapshot differs from fixtures/corrections/api/expected-snapshot.json:\n${text}`,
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
    `the snapshot equals fixtures/corrections/api/expected-snapshot.json but for fetchedAt; no token, none of the ${LOGINS.length} logins of the responses\n`,
  );
  return text;
}

export default async function drive() {
  const stub = await startStub();
  try {
    const dir = makeTempDir();
    const file = join(dir, "snapshot.json");
    await expectFetch(stub, {
      label:
        "fetch: page 1 (#8 open with reviews and threads, #9 merged, #7 closed without merge), the second thread page of #8, page 2 (#3, updated before --since: dropped)",
      cwd: dir,
      exit: 0,
      out: `${FETCHED}: snapshot.json\n3 API calls\n`,
    });
    expectQueries(stub);
    const text = expectSnapshot(file);
    writeFileSync(file, text);

    stub.state.mode = "401";
    await expectFetch(stub, {
      label: "401: the error and the access it needs; the snapshot stays as it was",
      cwd: dir,
      exit: 1,
      out: `correct fetch: POST /graphql: 401 Bad credentials\n${ACCESS}\n`,
    });
    if (readFileSync(file, "utf8") !== text) throw new DriveFailure("401: the snapshot changed");
    console.log("401: snapshot.json is byte-identical\n");

    stub.state.mode = "ok";
    const repo = makeTempDir();
    initRepo(repo, [OWNER_MARKER]);
    git(["remote", "add", "origin", "git@github.com:acme/widgets.git"], repo);
    await expectFetch(stub, {
      label: "defaults: the repository of the origin remote, the snapshot under .trellis/.cache/",
      cwd: repo,
      args: ["correct", "fetch", "--since", "2026-11-01"],
      exit: 0,
      out: `${FETCHED}: ${SNAPSHOT_PATH}\n3 API calls\n`,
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
