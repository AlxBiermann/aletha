// Driver of features/correct-fetch.md: `aletha correct fetch` against a local stub of the GitHub
// GraphQL API, and its private review-context capture (#1135). Contract: ../SKILL.md. No token
// and no network: the stubs listen on 127.0.0.1 on ports the OS picks (never printed), and the CLI
// gets a dummy token through its environment.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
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
  "corrections/api/context-pages.json",
  "corrections/github/.aletha/policy.json",
];

/** A dummy token: never a real one, recognizable in any output or file it leaks into. */
const TOKEN = "dummy-token-5c1e8b-for-the-local-stub";
const PAGE_2 = "cGFnZS0y";
const THREADS_8 = "dGhyZWFkcy0z";
const SNAPSHOT_PATH = ".aletha/.cache/corrections/github.json";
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

/** The synthetic replies of the capture, and the contexts they must give. */
const CONTEXT = JSON.parse(fixture("context-pages.json"));
const CTX_PAGE_2 = "Y3R4LXBhZ2UtMg";
const CTX_THREADS_12 = "Y3R4LXRocmVhZHMtMTI";
const THREADS_AFTER = "reviewThreads(first: 100, after:";

/** The stub's answer to a capture's request (its queries ask for `diffHunk`): `[status, body]`. */
function contextAnswer(mode, query, variables) {
  if (mode === "echo") {
    return [200, JSON.stringify({ errors: [{ message: "MARKER-ECHO quoting CONTEXT-ONE" }] })];
  }
  let name = null;
  if (query.includes(THREADS_AFTER)) {
    if (variables.number === 12 && variables.cursor === CTX_THREADS_12) name = "threads-12-page-2";
  } else if (variables.cursor === null) name = "page-1";
  else if (variables.cursor === CTX_PAGE_2) name = "page-2";
  if (name !== null) return [200, JSON.stringify(CONTEXT[name])];
  return [200, JSON.stringify({ errors: [{ message: "unexpected request" }] })];
}

/** The stub's answer to one GraphQL request in `mode`: `[status, body]`. */
function answer(mode, method, url, body) {
  if (mode === "401") return [401, '{"message":"Bad credentials"}'];
  if (method !== "POST" || url !== "/graphql") return [404, '{"message":"Not Found"}'];
  const { query, variables } = JSON.parse(body);
  if (query.includes("diffHunk")) return contextAnswer(mode, query, variables);
  if (query.includes(THREADS_AFTER)) {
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

/**
 * Starts a stub; `state.mode` picks its answers (by `reply`), `state.requests` records every
 * request.
 */
async function startStub(reply = answer) {
  const state = { mode: "ok", requests: [] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { method = "", url = "" } = req;
      state.requests.push({ method, url, auth: req.headers.authorization, body });
      const [status, text] = reply(state.mode, method, url, body);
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

const CONTEXT_OUT = ".aletha/.cache/corrections/review-context.json";
/** The policy of `collect --github`'s fixture: `acme/widgets`, its agent branch prefix. */
const POLICY_FIXTURE = "corrections/github/.aletha/policy.json";
const CAPTURE_ARGS = ["correct", "fetch", "--with-review-context", "--since", "2026-11-01"];

/**
 * A repository that opts in on `refs/remotes/origin/main` with a local decision model at
 * `adviser` (a stub that must never be asked), its `origin` on GitHub, and a metadata snapshot at
 * the default path that a capture must leave alone.
 */
function optedInRepo(adviser) {
  const repo = makeTempDir();
  initRepo(repo, [OWNER_MARKER]);
  const base = JSON.parse(readFileSync(join(FIXTURES, POLICY_FIXTURE), "utf8"));
  const policy = {
    ...base,
    protectedPaths: [...base.protectedPaths, ".aletha/policy.json"],
    decisionModel: { provider: "local", model: "kev-latest", baseUrl: adviser },
  };
  writeFileSync(join(repo, ".gitignore"), ".aletha/.cache/\n");
  mkdirSync(join(repo, ".aletha/.cache/corrections"), { recursive: true });
  writeFileSync(join(repo, ".aletha/policy.json"), `${JSON.stringify(policy, null, 2)}\n`);
  git(["add", "-A"], repo);
  git(["commit", "-q", "-m", "opt in to review screening"], repo);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], repo);
  git(["remote", "add", "origin", "git@github.com:acme/widgets.git"], repo);
  writeFileSync(join(repo, SNAPSHOT_PATH), "metadata snapshot, untouched\n");
  return repo;
}

/**
 * An ordinary invocation in an isolated child: only PATH, a fresh HOME and state folder, no
 * system git config, the dummy token and `extra`; no CI, gate or proof marker and no hosted key.
 */
function ordinaryEnv(extra = {}) {
  const home = makeTempDir();
  return {
    PATH: ENV.PATH,
    HOME: home,
    ALETHA_HOME: join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
    NO_COLOR: "1",
    GITHUB_TOKEN: TOKEN,
    ...extra,
  };
}

/** Runs a capture against `stub`, prints the transcript, asserts exit code and exact output. */
async function expectCapture(stub, { label, cwd, env, file, exit, out: expected }) {
  stub.state.requests.length = 0;
  const args = [...CAPTURE_ARGS, "--out", file, "--api-url", stub.url];
  const { code, out } = await alethaAsync(args, cwd, env);
  console.log(`## ${label}`);
  console.log(
    `$ GITHUB_TOKEN=<dummy> aletha ${[...CAPTURE_ARGS, "--out", file].join(" ")} --api-url <stub>`,
  );
  process.stdout.write(out);
  console.log(`exit ${code}`);
  if (code !== exit || out !== expected) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and output ${JSON.stringify(expected)}, got exit ${code} and ${JSON.stringify(out)}`,
    );
  }
  expectNoSecrets(out, `${label}: the output`);
  if (/MARKER|CONTEXT-|EXCLUDED/.test(out))
    throw new DriveFailure(`${label}: the output quotes text`);
}

/** The capture's three requests: the opt-in queries, by the fixture's cursors, with the token. */
function expectContextQueries(stub) {
  const seen = stub.state.requests.map((r) => {
    if (r.auth !== `Bearer ${TOKEN}`)
      throw new DriveFailure(`a capture request came without the token`);
    const { query, variables } = JSON.parse(r.body);
    if (
      !/comments\(first: 1\) \{ nodes \{ url createdAt path line state body diffHunk author/.test(
        query,
      )
    ) {
      throw new DriveFailure(
        `a capture query does not ask exactly for the first comment's text: ${query}`,
      );
    }
    if (/\btitle\b/.test(query) || query.match(/\bbody\b/g).length !== 1) {
      throw new DriveFailure(`a capture query asks for more text than the thread start: ${query}`);
    }
    return variables;
  });
  const expected = [
    { owner: "acme", name: "widgets", cursor: null },
    { owner: "acme", name: "widgets", number: 12, cursor: CTX_THREADS_12 },
    { owner: "acme", name: "widgets", cursor: CTX_PAGE_2 },
  ];
  if (JSON.stringify(seen) !== JSON.stringify(expected)) {
    throw new DriveFailure(`capture variables not as expected: ${JSON.stringify(seen)}`);
  }
  console.log(
    "capture queries: page 1, the second thread page of #12, page 2; each thread's first comment adds only body and diffHunk\n",
  );
}

/** The captured file: owner-only, exactly the fixture's contexts, no excluded text or login. */
function expectCaptured(repo) {
  const path = join(repo, CONTEXT_OUT);
  const mode = statSync(path).mode & 0o777;
  if (mode !== 0o600) throw new DriveFailure(`capture: mode ${mode.toString(8)}, not 600`);
  const text = readFileSync(path, "utf8");
  expectNoSecrets(text, "the capture");
  if (text.includes("EXCLUDED")) throw new DriveFailure("the capture holds an excluded text");
  const captured = JSON.parse(text);
  if (JSON.stringify(captured.contexts) !== JSON.stringify(CONTEXT["expected-contexts"])) {
    throw new DriveFailure(
      `capture contexts not as expected: ${JSON.stringify(captured.contexts)}`,
    );
  }
  if (readFileSync(join(repo, SNAPSHOT_PATH), "utf8") !== "metadata snapshot, untouched\n") {
    throw new DriveFailure("the capture changed the default snapshot");
  }
  const left = readdirSync(join(repo, ".aletha/.cache/corrections")).sort().join(", ");
  if (left !== "github.json, review-context.json") throw new DriveFailure(`cache holds ${left}`);
  console.log(
    `${CONTEXT_OUT}: mode 600, schema 2, exactly the 3 contexts of fixtures/corrections/api/context-pages.json; no excluded text, token or login; github.json untouched; no temp file\n`,
  );
  return captured;
}

/** `collect --github` of the capture equals that of its schema-1 snapshot and quotes no text. */
function expectMetadataCollect(repo, captured, env) {
  writeFileSync(join(repo, "plain.json"), `${JSON.stringify(captured.snapshot, null, 2)}\n`);
  const collect = (file, queue) => {
    const args = ["correct", "collect", "--since", "2026-11-01", "--github", file, "--file", queue];
    const result = spawnSync(process.execPath, [BIN, ...args], {
      cwd: repo,
      env,
      encoding: "utf8",
    });
    return { code: result.status, out: result.stdout + result.stderr };
  };
  const plain = collect("plain.json", "plain.jsonl");
  const fromCapture = collect(CONTEXT_OUT, "capture.jsonl");
  console.log(
    `## collect --github ${CONTEXT_OUT}: metadata only\n${fromCapture.out}exit ${fromCapture.code}`,
  );
  const same = fromCapture.out === plain.out.replace("plain.jsonl", "capture.jsonl");
  const queue = readFileSync(join(repo, "capture.jsonl"), "utf8");
  if (fromCapture.code !== 0 || plain.code !== 0 || !same) {
    throw new DriveFailure(
      `collect of the capture differs from its schema-1 snapshot: ${fromCapture.out}`,
    );
  }
  if (queue !== readFileSync(join(repo, "plain.jsonl"), "utf8") || /CONTEXT-|@@/.test(queue)) {
    throw new DriveFailure("collect of the capture queued other entries or text");
  }
  console.log("same output and queue as the schema-1 snapshot inside it; no text queued\nok\n");
}

/** The opted-in capture, a refusal in CI and a withheld GitHub message; the adviser never asked. */
async function driveCapture(stub) {
  const adviser = await startStub(() => [503, "{}"]);
  try {
    const repo = optedInRepo(adviser.url);
    await expectCapture(stub, {
      label: "capture: opted in on origin/main with a local model, an ordinary shell",
      cwd: repo,
      env: ordinaryEnv(),
      file: CONTEXT_OUT,
      exit: 0,
      out: `fetched 3 pull requests (1 reviews, 8 review threads) with 3 review contexts of acme/widgets since 2026-11-01: ${CONTEXT_OUT}\n${CONTEXT_OUT} is private (owner-only, git-ignored) and holds review text: remove it once screened: rm ${CONTEXT_OUT}\n3 API calls\n`,
    });
    expectContextQueries(stub);
    const captured = expectCaptured(repo);
    expectMetadataCollect(repo, captured, ordinaryEnv());

    const again = ".aletha/.cache/corrections/again.json";
    await expectCapture(stub, {
      label: "refusal: the same capture in CI asks nothing",
      cwd: repo,
      env: ordinaryEnv({ CI: "1" }),
      file: again,
      exit: 1,
      out: "correct fetch: --with-review-context refused: in CI; nothing requested\nfix: capture from an ordinary shell on your machine, never in CI\n",
    });
    if (stub.state.requests.length !== 0)
      throw new DriveFailure("the refused capture sent a request");

    stub.state.mode = "echo";
    await expectCapture(stub, {
      label: "refusal: a GitHub error that quotes review text is withheld",
      cwd: repo,
      env: ordinaryEnv(),
      file: again,
      exit: 1,
      out: "correct fetch: a GitHub request of the private capture failed; its message is withheld, as it may quote review text; nothing written\nfix: see GitHub's message with a metadata fetch, which asks for no text: aletha correct fetch --since 2026-11-01 --out <another file>\n",
    });
    stub.state.mode = "ok";
    if (readdirSync(join(repo, ".aletha/.cache/corrections")).includes("again.json")) {
      throw new DriveFailure("a refused capture left a file");
    }
    if (adviser.state.requests.length !== 0) {
      throw new DriveFailure(`the decision model was asked ${adviser.state.requests.length} times`);
    }
    console.log(
      "refusals: no request in CI, no file, no quoted text; the loopback decision model was never asked\nok\n",
    );
  } finally {
    await adviser.stop();
  }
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
      label: "defaults: the repository of the origin remote, the snapshot under .aletha/.cache/",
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
    await driveCapture(stub);
  } finally {
    await stub.stop();
  }
}
