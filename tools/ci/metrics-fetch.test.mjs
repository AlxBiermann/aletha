import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { commandArgs, commandText, fetchVerdict } from "./metrics-fetch.mjs";

const WRAPPER = join(ROOT, "tools", "ci", "metrics-fetch.mjs");
const CLI = join(ROOT, "packages", "cli", "src", "bin.ts");
const API = join(ROOT, "fixtures", "metrics", "api");
/** A dummy token, recognizable in any output it leaks into. */
const TOKEN = "dummy-token-3c9e1f-for-the-metrics-fetch-test";
/** When the stub's rate limit resets: fixed, so no output depends on the clock. */
const RESET = "2026-11-23T13:00:00.000Z";
const FETCHED =
  "fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 2 runs) of acme/widgets since 2026-11-01: snap.json";
const JOBS_LIMIT = `rate limit reached: 1 runs without jobs; fetch again after ${RESET}`;
const LIST_LIMIT = `metrics fetch: POST /graphql: 403 rate limit reached after 1 API calls; it resets at ${RESET}; not retried`;

describe("fetchVerdict", () => {
  it("passes a complete fetch without a note", () => {
    const stdout = `${FETCHED}\nreused 0 runs\n6 API calls\n`;
    expect(fetchVerdict({ code: 0, stdout, stderr: "" })).toEqual({
      code: 0,
      annotation: null,
      note: [],
    });
  });

  it("passes a fetch the rate limit stopped in the jobs calls, with a warning and a note", () => {
    const stdout = `${FETCHED}\nreused 0 runs\n6 API calls\n${JOBS_LIMIT}\n`;
    const verdict = fetchVerdict({ code: 0, stdout, stderr: "" });
    expect(verdict.code).toBe(0);
    expect(verdict.annotation).toBe(
      `::warning::metrics fetch stopped at the rate limit: ${JOBS_LIMIT}`,
    );
    expect(verdict.note).toContain(JOBS_LIMIT);
    expect(verdict.note[0]).toBe("### Metrics fetch stopped at GitHub's rate limit");
  });

  it("passes a fetch the rate limit stopped in a listing, with what it wrote or that it wrote nothing", () => {
    for (const second of [
      "metrics fetch: wrote snap.json for 2026-11-22 to 2026-11-23 only (0 merged PRs and 0 workflow runs (0 attempts, jobs of 0 runs)); run the same command again after 2026-11-23T13:00:00.000Z for the range from 2026-11-01",
      "metrics fetch: nothing written: no part of the range was complete; snap.json stays as it was; run the same command again after 2026-11-23T13:00:00.000Z",
    ]) {
      const verdict = fetchVerdict({ code: 1, stdout: "", stderr: `${LIST_LIMIT}\n${second}\n` });
      expect(verdict.code).toBe(0);
      expect(verdict.annotation).toBe(
        `::warning::metrics fetch stopped at the rate limit: ${LIST_LIMIT} ${second}`,
      );
      expect(verdict.note).toEqual(expect.arrayContaining([LIST_LIMIT, second]));
    }
  });

  it("fails every other outcome, with no note", () => {
    const cases = [
      [
        { code: 1, stdout: "", stderr: "metrics fetch: POST /graphql: 401 Bad credentials\n" },
        "exit 1",
      ],
      [{ code: 0, stdout: "", stderr: "" }, "exit 0 without its `fetched` line"],
      [{ code: 0, stdout: `${JOBS_LIMIT}\n`, stderr: "" }, "exit 0 without its `fetched` line"],
      [{ code: 2, stdout: "", stderr: `${LIST_LIMIT}\n` }, "exit 2"],
      [{ code: 1, stdout: "", stderr: `note\n${LIST_LIMIT}\n` }, "exit 1"],
      [{ code: null, stdout: "", stderr: "" }, "ended by a signal"],
    ];
    for (const [result, why] of cases) {
      expect(fetchVerdict(result)).toEqual({
        code: 1,
        annotation: `::error::metrics fetch failed: ${why}`,
        note: [],
      });
    }
  });

  it("escapes what a workflow command would read as its end or an escape", () => {
    expect(commandText("50% done\r\nnext")).toBe("50%25 done%0D%0Anext");
  });

  it("takes the command after `--` only", () => {
    expect(commandArgs(["--", "node", "x"])).toEqual(["node", "x"]);
    expect(commandArgs(["node", "x"])).toBeNull();
    expect(commandArgs(["--"])).toBeNull();
    expect(commandArgs([])).toBeNull();
  });
});

// The wrapper around the real CLI, against a local stub of the GitHub API on 127.0.0.1.
const fixture = (name) => readFileSync(join(API, name), "utf8");
const JOBS = (id) => `/repos/acme/widgets/actions/runs/${String(id)}/jobs?filter=all&per_page=100`;
const LIMITED = [
  403,
  { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Date.parse(RESET) / 1000) },
  '{"message":"API rate limit exceeded"}',
];
const NO_PULLS =
  '{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]}}}}';
const OK = (text) => [200, {}, text];

/** The fixture API of the `metrics-fetch` driver: 2 PR pages, 1 runs page, 1 attempt, 2 jobs. */
function fixtureAnswer(method, url, body) {
  if (method === "POST" && url === "/graphql") {
    const { variables } = JSON.parse(body);
    return OK(fixture(variables.cursor === null ? "graphql-page-1.json" : "graphql-page-2.json"));
  }
  if (url === "/repos/acme/widgets/actions/runs?created=>=2026-11-01T00:00:00Z&per_page=100") {
    return OK(fixture("runs-page-1.json"));
  }
  if (url === "/repos/acme/widgets/actions/runs/501/attempts/1") {
    return OK(fixture("run-501-attempt-1.json"));
  }
  if (url === JOBS(501)) return OK(fixture("run-501-jobs.json"));
  if (url === JOBS(500)) return OK(fixture("run-500-jobs.json"));
  return [404, {}, '{"message":"Not Found"}'];
}

/**
 * More than 1000 runs since `since`, so one listing per day: every day is empty but `since`,
 * whose listing hits the rate limit; no merged PRs.
 */
function perDayLimitAnswer(since, method, url) {
  if (method === "POST") return OK(NO_PULLS);
  if (url.includes("created=>=")) return OK('{"total_count":1001,"workflow_runs":[]}');
  if (url.includes(`created=${since}T00:00:00Z..`)) return LIMITED;
  return OK('{"total_count":0,"workflow_runs":[]}');
}

let stub;

beforeAll(async () => {
  const state = { answer: fixtureAnswer, requests: [] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const method = req.method ?? "";
      const url = decodeURIComponent(req.url ?? "");
      state.requests.push({ method, url, auth: req.headers.authorization });
      const [status, headers, text] = state.answer(method, url, body);
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(text);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub = { url: `http://127.0.0.1:${String(server.address().port)}`, state, server };
});

afterAll(async () => {
  stub.server.closeAllConnections();
  await new Promise((resolve) => stub.server.close(resolve));
});

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "trellis-metrics-fetch-"));
  stub.state.answer = fixtureAnswer;
  stub.state.requests.length = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** This process's environment without git, GitHub or Trellis variables. */
function cleanEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(GIT_|GH_|GITHUB_|TRELLIS_)/.test(key)),
  );
}

/**
 * Runs the wrapper around `metrics fetch --repo acme/widgets --since <since> --out snap.json`
 * in `dir` against the stub, with the dummy token and a job-summary file; resolves to its exit
 * code, its output (stdout, then stderr) and the job summary it wrote (null for none).
 */
function wrapFetch(since, command = [CLI, "metrics", "fetch"]) {
  const args = [WRAPPER, "--", process.execPath, ...command];
  if (command[0] === CLI) {
    args.push("--repo", "acme/widgets", "--since", since, "--out", "snap.json");
    args.push("--api-url", stub.url);
  }
  const summary = join(dir, "step-summary.md");
  const env = { ...cleanEnv(), GITHUB_TOKEN: TOKEN, GITHUB_STEP_SUMMARY: summary };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: dir, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const note = existsSync(summary) ? readFileSync(summary, "utf8") : null;
      resolve({ code, out: stdout + stderr, note });
    });
  });
}

/** The UTC day `days` before today. */
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

describe("metrics-fetch.mjs around the CLI", () => {
  it("exits 0 on a complete fetch and writes no note", async () => {
    const { code, out, note } = await wrapFetch("2026-11-01");
    expect(out).toBe(`${FETCHED}\nreused 0 runs\n6 API calls\n`);
    expect(code).toBe(0);
    expect(note).toBeNull();
    expect(existsSync(join(dir, "snap.json"))).toBe(true);
    expect(stub.state.requests.every((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("exits 0 with a warning and a note when the rate limit stops the jobs calls", async () => {
    stub.state.answer = (method, url, body) =>
      url === JOBS(500) ? LIMITED : fixtureAnswer(method, url, body);
    const { code, out, note } = await wrapFetch("2026-11-01");
    expect(out).toBe(
      `${FETCHED.replace("jobs of 2 runs", "jobs of 1 runs")}\nreused 0 runs\n6 API calls\n${JOBS_LIMIT}\n::warning::metrics fetch stopped at the rate limit: ${JOBS_LIMIT}\n`,
    );
    expect(code).toBe(0);
    expect(note).toContain("### Metrics fetch stopped at GitHub's rate limit");
    expect(note).toContain(`\n${JOBS_LIMIT}\n`);
    expect(note).toContain("continues where this one stopped");
    const snapshot = JSON.parse(readFileSync(join(dir, "snap.json"), "utf8"));
    expect(snapshot.runs.map((run) => run.attempts[0].jobs === undefined)).toEqual([true, false]);
  });

  it("exits 0 with a note when the rate limit stops the PR list and nothing is written", async () => {
    stub.state.answer = () => LIMITED;
    const { code, out, note } = await wrapFetch("2026-11-01");
    const nothing = `metrics fetch: nothing written: no part of the range was complete; snap.json stays as it was; run the same command again after ${RESET}`;
    expect(out).toBe(
      `::warning::metrics fetch stopped at the rate limit: ${LIST_LIMIT} ${nothing}\n${LIST_LIMIT}\n${nothing}\n`,
    );
    expect(code).toBe(0);
    expect(note).toContain(`\n${LIST_LIMIT}\n${nothing}\n`);
    expect(existsSync(join(dir, "snap.json"))).toBe(false);
  });

  it("exits 0 with a note when the rate limit stops a day's listing after complete days", async () => {
    const since = daysAgo(1);
    stub.state.answer = (method, url) => perDayLimitAnswer(since, method, url);
    const { code, out, note } = await wrapFetch(since);
    expect(out).toMatch(
      /^::warning::metrics fetch stopped at the rate limit: metrics fetch: GET \/repos\/acme\/widgets\/actions\/runs\?created=\S+: 403 rate limit reached after \d+ API calls; .+ metrics fetch: wrote snap\.json for \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d only /,
    );
    expect(code).toBe(0);
    expect(note).toMatch(/\nmetrics fetch: wrote snap\.json for .+ only .+\n/);
    expect(JSON.parse(readFileSync(join(dir, "snap.json"), "utf8")).since > since).toBe(true);
  });

  it("exits 1 with an error and no note on any other failure", async () => {
    stub.state.answer = () => [401, {}, '{"message":"Bad credentials"}'];
    const { code, out, note } = await wrapFetch("2026-11-01");
    expect(out).toMatch(
      /^::error::metrics fetch failed: exit 1\nmetrics fetch: POST \/graphql: 401 Bad credentials\n/,
    );
    expect(code).toBe(1);
    expect(note).toBeNull();
    expect(out).not.toContain(TOKEN);
  });

  it("exits 1 when the command exits 0 without its `fetched` line", async () => {
    const { code, out, note } = await wrapFetch("", ["-e", "console.log('done')"]);
    expect(out).toBe("done\n::error::metrics fetch failed: exit 0 without its `fetched` line\n");
    expect(code).toBe(1);
    expect(note).toBeNull();
  });

  it("exits 1 with its usage without a command after `--`", async () => {
    const child = await new Promise((resolve) => {
      const proc = spawn(process.execPath, [WRAPPER], { cwd: dir, env: cleanEnv() });
      let out = "";
      proc.stderr.on("data", (chunk) => (out += chunk));
      proc.on("close", (code) => resolve({ code, out }));
    });
    expect(child).toEqual({
      code: 1,
      out: "usage: node tools/ci/metrics-fetch.mjs -- <command> [args…]\n",
    });
  });
});
