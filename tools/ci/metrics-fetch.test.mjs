import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import {
  NEXT,
  commandArgs,
  commandText,
  fetchVerdict,
  lastCompleteDay,
  limitNote,
  listingOutcome,
  outArg,
} from "./metrics-fetch.mjs";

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
const NOTHING = `metrics fetch: nothing written: no part of the range was complete; snap.json stays as it was; run the same command again after ${RESET}`;
const WROTE =
  "metrics fetch: wrote snap.json for 2026-11-22 to 2026-11-23 only (0 merged PRs and 0 workflow runs (0 attempts, jobs of 0 runs)); run the same command again after 2026-11-23T13:00:00.000Z for the range from 2026-11-01";

describe("fetchVerdict", () => {
  it("passes a complete fetch", () => {
    const stdout = `${FETCHED}\nreused 0 runs\n9 API calls\n`;
    expect(fetchVerdict({ code: 0, stdout, stderr: "" })).toEqual({
      code: 0,
      stop: null,
      lines: [],
      annotation: null,
    });
  });

  it("passes a fetch the rate limit stopped in the jobs calls, with a warning", () => {
    const stdout = `${FETCHED}\nreused 0 runs\n9 API calls\n${JOBS_LIMIT}\n`;
    expect(fetchVerdict({ code: 0, stdout, stderr: "" })).toEqual({
      code: 0,
      stop: "jobs",
      lines: [JOBS_LIMIT],
      annotation: `::warning::metrics fetch stopped at the rate limit: ${JOBS_LIMIT}`,
    });
  });

  it("passes a fetch the rate limit stopped in a listing, whether it wrote or not", () => {
    for (const second of [WROTE, NOTHING]) {
      expect(fetchVerdict({ code: 1, stdout: "", stderr: `${LIST_LIMIT}\n${second}\n` })).toEqual({
        code: 0,
        stop: "listing",
        lines: [LIST_LIMIT, second],
        annotation: `::warning::metrics fetch stopped at the rate limit: ${LIST_LIMIT} ${second}`,
      });
    }
  });

  it("fails every other outcome", () => {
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
        stop: null,
        lines: [],
        annotation: `::error::metrics fetch failed: ${why}`,
      });
    }
  });

  it("escapes what a workflow command would read as its end or an escape", () => {
    expect(commandText("50% done\r\nnext")).toBe("50%25 done%0D%0Anext");
  });
});

describe("listingOutcome", () => {
  const snap = (since, fetchedAt = "2026-11-22T05:40:00Z") =>
    JSON.stringify({ schema: 1, since, fetchedAt });

  it("tells no snapshot from an unchanged one", () => {
    expect(listingOutcome(null, null)).toEqual({ outcome: "none", restore: false });
    expect(listingOutcome(snap("2026-09-24"), snap("2026-09-24"))).toEqual({
      outcome: "unchanged",
      restore: false,
    });
  });

  it("puts the earlier snapshot back when the new one has fewer days, or none, or no since", () => {
    for (const after of [snap("2026-11-22"), null, "not json"]) {
      expect(listingOutcome(snap("2026-09-24"), after).restore).toBe(true);
    }
    expect(listingOutcome(snap("2026-09-24"), snap("2026-11-22")).outcome).toBe("kept-previous");
  });

  it("keeps the new snapshot when there was none before, or it reaches as far back", () => {
    const after = snap("2026-11-22", "2026-11-23T05:40:00Z");
    const older = snap("2026-09-20", "2026-11-21T05:40:00Z");
    for (const before of [null, snap("2026-11-22"), snap("2026-11-23"), "not json", older]) {
      expect(listingOutcome(before, after)).toEqual({
        outcome: "partial",
        restore: false,
      });
    }
  });

  it("notes the command's lines and what the next run does", () => {
    expect(limitNote([LIST_LIMIT, NOTHING], "none")).toEqual([
      "### Metrics fetch stopped at GitHub's rate limit",
      "",
      "```text",
      LIST_LIMIT,
      NOTHING,
      "```",
      "",
      `${NEXT.none} Columns of days the snapshot does not cover stay empty.`,
      "",
    ]);
  });
});

describe("lastCompleteDay", () => {
  const now = new Date("2026-11-23T05:41:00Z");
  const fetched = (fetchedAt) => JSON.stringify({ schema: 1, since: "2026-09-24", fetchedAt });

  it("is yesterday for a snapshot fetched today, and without a readable one", () => {
    for (const text of [fetched("2026-11-23T05:40:00Z"), null, "not json", fetched("soon")]) {
      expect(lastCompleteDay(text, now)).toBe("2026-11-22");
    }
  });

  it("is the day before an older snapshot's fetch, whose own day it holds only in part", () => {
    expect(lastCompleteDay(fetched("2026-11-22T05:40:00Z"), now)).toBe("2026-11-21");
    expect(lastCompleteDay(fetched("2026-11-20T23:59:59Z"), now)).toBe("2026-11-19");
  });
});

describe("arguments", () => {
  it("takes the command after `--` and its --out", () => {
    expect(commandArgs(["--", "node", "x"])).toEqual(["node", "x"]);
    expect(commandArgs(["node", "x"])).toBeNull();
    expect(commandArgs(["--"])).toBeNull();
    expect(commandArgs([])).toBeNull();
    expect(outArg(["node", "x", "--out", "a.json", "--since", "2026-11-01"])).toBe("a.json");
    expect(outArg(["node", "x", "--out"])).toBeNull();
    expect(outArg(["node", "x"])).toBeNull();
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

/**
 * The fixture API of the `metrics-fetch` driver: 2 PR pages, 1 runs page, 1 attempt, 3 for the
 * required checks, 2 jobs.
 */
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
  if (url === "/repos/acme/widgets") return OK(fixture("repository.json"));
  if (url === "/repos/acme/widgets/rules/branches/main?per_page=100") {
    return OK(fixture("branch-rules.json"));
  }
  if (url === "/repos/acme/widgets/branches/main") return OK(fixture("branch.json"));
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
  dir = mkdtempSync(join(tmpdir(), "aletha-metrics-fetch-"));
  stub.state.answer = fixtureAnswer;
  stub.state.requests.length = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** This process's environment without git, GitHub or Aletha variables. */
function cleanEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(GIT_|GH_|GITHUB_|ALETHA_)/.test(key)),
  );
}

/** Runs node with `args` in `dir`; resolves to its exit code, stdout and stderr. */
function node(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: dir, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** The line with the day the rows end, which the wrapper prints on exit 0. */
const ROWS_END = /^metrics-fetch: rows end (\d{4}-\d\d-\d\d)\n/m;

/** The UTC day `days` before today. */
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const snapFile = () => join(dir, "snap.json");

/**
 * Runs the wrapper in `dir` around `command` (default: `metrics fetch --repo acme/widgets --since
 * <since> --out snap.json` against the stub), with the dummy token, a job-summary and a
 * step-output file. Resolves to its exit code; its output (stdout, then stderr) without the
 * `rows end` line; that line's day (null without one); the job summary and the step output it
 * wrote (null for none); and yesterday as of the start and the end of the run.
 */
async function wrapFetch(since, command) {
  const fetch = [CLI, "metrics", "fetch", "--repo", "acme/widgets", "--since", since];
  const args = command ?? [...fetch, "--out", "snap.json", "--api-url", stub.url];
  const summary = join(dir, "step-summary.md");
  const outputs = join(dir, "step-output.txt");
  const env = {
    ...cleanEnv(),
    GITHUB_TOKEN: TOKEN,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: outputs,
  };
  const yesterday = [daysAgo(1)];
  const { code, stdout, stderr } = await node([WRAPPER, "--", process.execPath, ...args], env);
  yesterday.push(daysAgo(1));
  const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : null);
  const out = stdout + stderr;
  const rowsEnd = ROWS_END.exec(out)?.[1] ?? null;
  return {
    code,
    out: out.replace(ROWS_END, ""),
    rowsEnd,
    note: read(summary),
    output: read(outputs),
    yesterday,
  };
}

/** `snapshot` (text) with `since` and a `fetchedAt` `days` days before now. */
function aged(snapshot, since, days) {
  const fetchedAt = new Date(Date.now() - days * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
  return `${JSON.stringify({ ...JSON.parse(snapshot), since, fetchedAt }, null, 2)}\n`;
}

describe("metrics-fetch.mjs around the CLI", () => {
  it("exits 0 on a complete fetch, writes no note, and ends the rows yesterday", async () => {
    const { code, out, note, rowsEnd, output, yesterday } = await wrapFetch("2026-11-01");
    expect(out).toBe(`${FETCHED}\nreused 0 runs\n9 API calls\nmetrics-fetch: complete\n`);
    expect(code).toBe(0);
    expect(note).toBeNull();
    expect(yesterday).toContain(rowsEnd);
    expect(output).toBe(`until=${rowsEnd}\n`);
    expect(existsSync(snapFile())).toBe(true);
    expect(stub.state.requests.every((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("exits 0 with a warning and a note when the rate limit stops the jobs calls", async () => {
    stub.state.answer = (method, url, body) =>
      url === JOBS(500) ? LIMITED : fixtureAnswer(method, url, body);
    const { code, out, note } = await wrapFetch("2026-11-01");
    expect(out).toBe(
      `${FETCHED.replace("jobs of 2 runs", "jobs of 1 runs")}\nreused 0 runs\n9 API calls\n${JOBS_LIMIT}\n::warning::metrics fetch stopped at the rate limit: ${JOBS_LIMIT}\nmetrics-fetch: ${NEXT.jobs}\n`,
    );
    expect(code).toBe(0);
    expect(note).toBe(`${limitNote([JOBS_LIMIT], "jobs").join("\n")}\n`);
    const snapshot = JSON.parse(readFileSync(snapFile(), "utf8"));
    expect(snapshot.runs.map((run) => run.attempts[0].jobs === undefined)).toEqual([true, false]);
  });

  it("exits 0 with a note when the rate limit stops the PR list: no snapshot yet", async () => {
    stub.state.answer = () => LIMITED;
    const { code, out, note } = await wrapFetch("2026-11-01");
    expect(out).toBe(
      `::warning::metrics fetch stopped at the rate limit: ${LIST_LIMIT} ${NOTHING}\nmetrics-fetch: ${NEXT.none}\n${LIST_LIMIT}\n${NOTHING}\n`,
    );
    expect(code).toBe(0);
    expect(note).toBe(`${limitNote([LIST_LIMIT, NOTHING], "none").join("\n")}\n`);
    expect(existsSync(snapFile())).toBe(false);
  });

  it("keeps the restored snapshot unchanged when the rate limit stops the PR list, and ends the rows before its fetch", async () => {
    const restored = aged(fixture("expected-snapshot.json"), "2026-09-24", 1);
    writeFileSync(snapFile(), restored);
    stub.state.answer = () => LIMITED;
    const { code, out, note, rowsEnd, output } = await wrapFetch("2026-11-01");
    expect(code).toBe(0);
    expect(out).toContain(`metrics-fetch: ${NEXT.unchanged}\n`);
    expect(note).toContain(NEXT.unchanged);
    expect(readFileSync(snapFile(), "utf8")).toBe(restored);
    const dayBeforeFetch = new Date(Date.parse(JSON.parse(restored).fetchedAt) - 86_400_000);
    expect(rowsEnd).toBe(dayBeforeFetch.toISOString().slice(0, 10));
    expect(output).toBe(`until=${rowsEnd}\n`);
  });

  it("keeps the shorter snapshot a day's listing left when there was none before", async () => {
    const since = daysAgo(1);
    stub.state.answer = (method, url) => perDayLimitAnswer(since, method, url);
    const { code, out, note } = await wrapFetch(since);
    expect(out).toMatch(
      /^::warning::metrics fetch stopped at the rate limit: metrics fetch: GET \/repos\/acme\/widgets\/actions\/runs\?created=\S+: 403 rate limit reached after \d+ API calls; .+ metrics fetch: wrote snap\.json for \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d only /,
    );
    expect(out).toContain(`metrics-fetch: ${NEXT.partial}\n`);
    expect(code).toBe(0);
    expect(note).toMatch(/\nmetrics fetch: wrote snap\.json for .+ only .+\n/);
    expect(note).toContain(NEXT.partial);
    expect(JSON.parse(readFileSync(snapFile(), "utf8")).since > since).toBe(true);
  });

  it("puts the restored snapshot back when a day's listing left one of fewer days", async () => {
    const restored = aged(fixture("expected-snapshot.json"), "2026-09-24", 1);
    writeFileSync(snapFile(), restored);
    const since = daysAgo(1);
    stub.state.answer = (method, url) => perDayLimitAnswer(since, method, url);
    const { code, out, note } = await wrapFetch(since);
    expect(code).toBe(0);
    expect(out).toContain(`metrics-fetch: ${NEXT["kept-previous"]}\n`);
    expect(note).toContain(NEXT["kept-previous"]);
    expect(readFileSync(snapFile(), "utf8")).toBe(restored);
  });

  it("keeps the shorter new snapshot when the restored one was fetched two or more days before", async () => {
    writeFileSync(snapFile(), aged(fixture("expected-snapshot.json"), "2026-09-24", 3));
    const since = daysAgo(1);
    stub.state.answer = (method, url) => perDayLimitAnswer(since, method, url);
    const { code, out } = await wrapFetch(since);
    expect(code).toBe(0);
    expect(out).toContain(`metrics-fetch: ${NEXT.partial}\n`);
    expect(JSON.parse(readFileSync(snapFile(), "utf8")).since > since).toBe(true);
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
    const command = ["-e", "console.log('done')", "--", "--out", "snap.json"];
    const { code, out, note } = await wrapFetch("", command);
    expect(out).toBe("done\n::error::metrics fetch failed: exit 0 without its `fetched` line\n");
    expect(code).toBe(1);
    expect(note).toBeNull();
  });

  it("exits 1 with its usage without a command after `--` or without its --out", async () => {
    const usage =
      "usage: node tools/ci/metrics-fetch.mjs -- <command> [args…] (the command names its snapshot with --out <file>)\n";
    for (const args of [[WRAPPER], [WRAPPER, "--", process.execPath, "-e", "0"]]) {
      expect(await node(args, cleanEnv())).toEqual({ code: 1, stdout: "", stderr: usage });
    }
  });
});
