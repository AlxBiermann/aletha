// Driver of features/cockpit-fetch.md: `aletha cockpit fetch` against a local stub of the GitHub
// API. Contract: ../SKILL.md. No token and no network: the stub listens on 127.0.0.1 on a port the
// OS picks (never printed), and the CLI gets a dummy token through its environment.
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { EXPECTED_OPEN, answerOf } from "../../../../fixtures/cockpit/api.ts";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = ["cockpit/api.ts", "cockpit/policy.json"];

/** A dummy token, recognizable in any output or file it leaks into. */
const TOKEN = "dummy-token-9d2c41-for-the-local-stub";
const SNAPSHOT = ".aletha/.cache/cockpit/open.json";

/** Starts the stub; `state.limited` makes it refuse every call with GitHub's rate limit. */
async function startStub() {
  const state = { limited: false, requests: [] };
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const path = decodeURIComponent(request.url ?? "");
      state.requests.push({
        call: `${request.method} ${path}`,
        auth: request.headers.authorization,
      });
      const { status, json } = state.limited
        ? { status: 429, json: { message: "slow down" } }
        : answerOf(request.method ?? "", path, body);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(json));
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
function fetchOpen(stub, cwd) {
  stub.state.requests.length = 0;
  const args = [BIN, "cockpit", "fetch", "--api-url", stub.url];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...ENV, GITHUB_TOKEN: TOKEN } });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      console.log("$ GITHUB_TOKEN=<dummy> aletha cockpit fetch --api-url <stub>");
      process.stdout.write(out + err);
      console.log(`exit ${code}`);
      resolve({ code, out: out + err });
    });
  });
}

function expect(holds, message) {
  if (!holds) throw new DriveFailure(message);
}

export default async function drive() {
  const stub = await startStub();
  try {
    const dir = makeTempDir();
    initRepo(dir, [OWNER_MARKER]);
    git(["remote", "add", "origin", "https://github.com/acme/widgets.git"], dir);
    mkdirSync(join(dir, ".aletha"));
    copyFileSync(join(FIXTURES, "cockpit/policy.json"), join(dir, ".aletha/policy.json"));

    git(["add", ".aletha/policy.json"], dir);
    git(["commit", "-q", "-m", "policy"], dir);
    git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);

    console.log("## fetch: two pages, a paged file list, a valid, a missing and an invalid bundle");
    const first = await fetchOpen(stub, dir);
    const calls = stub.state.requests.length;
    expect(
      first.code === 0 &&
        first.out ===
          `fetched 3 open pull requests (2 with evidence) of acme/widgets: ${SNAPSHOT}\n${calls} API calls\n`,
      `fetch: unexpected result ${first.code}: ${first.out}`,
    );
    const text = readFileSync(join(dir, SNAPSHOT), "utf8");
    const { fetchedAt, ...rest } = JSON.parse(text);
    expect(!Number.isNaN(Date.parse(fetchedAt)), "fetchedAt is no instant");
    // Key order is no contract; every key and value is.
    const sorted = (value) =>
      JSON.stringify(value, (_key, inner) =>
        inner !== null && typeof inner === "object" && !Array.isArray(inner)
          ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
          : inner,
      );
    expect(sorted(rest) === sorted(EXPECTED_OPEN), `the snapshot differs:\n${text}`);
    const kept = text.replace('Unrecognized key: \\"PLANTED\\"', "");
    expect(!/PLANTED|-login/.test(kept), "the snapshot holds a text or a login of an answer");
    expect(!(text + first.out).includes(TOKEN), "the token leaked");
    expect(
      stub.state.requests.every(({ auth }) => auth === `Bearer ${TOKEN}`),
      "a request came without the token",
    );
    const files = stub.state.requests.filter(({ call }) => /\/contents\//.test(call));
    expect(
      files.length === 4 &&
        files.every(({ call }) => /\/\.aletha\/evidence\/\d+(\/evidence\.json)?\?/.test(call)),
      `other files were requested: ${files.map(({ call }) => call).join(", ")}`,
    );
    console.log(
      "the snapshot equals fixtures/cockpit/api.ts but for fetchedAt: no body, comment, claim or login; only two evidence folders and their evidence.json were read\nok\n",
    );

    console.log("## a rate limit leaves the older snapshot in place");
    stub.state.limited = true;
    const limited = await fetchOpen(stub, dir);
    expect(
      limited.code === 1 &&
        limited.out.includes("POST /graphql: 429 rate limit reached after 1 API calls") &&
        limited.out.includes(`nothing written; ${SNAPSHOT} stays as it was`),
      `rate limit: unexpected result ${limited.code}: ${limited.out}`,
    );
    expect(readFileSync(join(dir, SNAPSHOT), "utf8") === text, "the older snapshot changed");
    console.log(`${SNAPSHOT} is byte-identical\nok\n`);
  } finally {
    await stub.stop();
  }
}
