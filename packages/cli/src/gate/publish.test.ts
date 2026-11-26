import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GateResult } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { runPublish } from "./publish.ts";
import type { PublishOptions } from "./publish.ts";

const RED = readFileSync(
  resolve(import.meta.dirname, "../../../../fixtures/gate/results/red.json"),
  "utf8",
);
const HEAD = "1".repeat(40);
const OTHER = "2".repeat(40);
const TOKEN = "test-token-4c1b";
const CALL = "POST /repos/acme/widgets/check-runs";
const ACCESS =
  "gate publish: the token needs write access to Checks (in a workflow: permissions: { checks: write }); a pull request from a fork gets a read-only token";
const NAMES = ["aletha/guardrails", "aletha/evidence", "aletha/feature-map"];
const ENV = { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: "acme/widgets" };

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh directory holding `files` (name → content). */
function dirWith(files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-publish-")));
  temps.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

/** The fixture with `change` applied, as file content. */
function forged(change: (file: GateResult) => void): string {
  const file = JSON.parse(RED) as GateResult;
  change(file);
  return JSON.stringify(file);
}

/** The fixture with as many more green checks of no group as make `total` checks. */
function withChecks(total: number): string {
  return forged((file) => {
    for (let index = file.checks.length; index < total; index += 1) {
      file.checks.push({ id: `more-${String(index)}`, status: "pass", seconds: 0 });
    }
  });
}

const created = (): Response => new Response('{"id":7}', { status: 201 });
const refused = (status: number, message: string, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ message }), { status, headers });

interface Run {
  readonly dir: string;
  readonly results?: string;
  readonly sha?: string;
  readonly options?: Partial<PublishOptions>;
  readonly env?: Record<string, string>;
  /** The stub's answer to the request number `index`, from 0. */
  readonly answer?: (index: number) => Response;
}

/** Runs the command against a stub `fetch`; what it printed and every request it sent. */
async function publish(run: Run) {
  const seen: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPublish(
    { results: run.results ?? "results.json", sha: run.sha ?? HEAD, ...run.options },
    {
      cwd: run.dir,
      env: run.env ?? ENV,
      fetch: (url, init) => {
        seen.push({
          url: url.href,
          method: String(init.method),
          auth: new Headers(init.headers).get("authorization"),
          body: typeof init.body === "string" ? JSON.parse(init.body) : null,
        });
        const index = seen.length - 1;
        return Promise.resolve().then(() => (run.answer ?? created)(index));
      },
      now: () => 0,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
    },
  );
  return { code, out, err, seen };
}

describe("gate publish", () => {
  it("creates the three check runs in order on the commit of --sha, with the token", async () => {
    const { code, out, err, seen } = await publish({ dir: dirWith({ "results.json": RED }) });
    expect([code, err]).toEqual([0, []]);
    expect(out).toEqual([
      "published aletha/guardrails: success",
      "published aletha/evidence: failure",
      "published aletha/feature-map: neutral",
    ]);
    expect(seen.map(({ url, method, auth }) => [url, method, auth])).toEqual(
      NAMES.map(() => [
        "https://api.github.com/repos/acme/widgets/check-runs",
        "POST",
        `Bearer ${TOKEN}`,
      ]),
    );
    expect(seen.map(({ body }) => body)).toMatchObject([
      { name: NAMES[0], head_sha: HEAD, status: "completed", conclusion: "success" },
      { name: NAMES[1], head_sha: HEAD, status: "completed", conclusion: "failure" },
      { name: NAMES[2], head_sha: HEAD, status: "completed", conclusion: "neutral" },
    ]);
  });

  it("takes the commit from --sha, never from the runner's event file or GITHUB_SHA", async () => {
    const dir = dirWith({
      "results.json": RED,
      "event.json": JSON.stringify({ pull_request: { head: { sha: OTHER } } }),
    });
    const env = { ...ENV, GITHUB_EVENT_PATH: join(dir, "event.json"), GITHUB_SHA: OTHER };
    const { code, seen } = await publish({ dir, env });
    expect(code).toBe(0);
    expect(seen.map(({ body }) => body)).toMatchObject([
      { head_sha: HEAD },
      { head_sha: HEAD },
      { head_sha: HEAD },
    ]);
  });

  it("takes repository and API base from the options, else from the environment", async () => {
    const dir = dirWith({ "results.json": RED });
    const env = { ...ENV, GITHUB_API_URL: "https://ghe.example.test/api/v3" };
    const fromEnv = await publish({ dir, env });
    expect(fromEnv.seen[0]?.url).toBe(
      "https://ghe.example.test/api/v3/repos/acme/widgets/check-runs",
    );
    const options = { repo: "other/repo", apiUrl: "http://127.0.0.1:9" };
    const fromOptions = await publish({ dir, env, options });
    expect(fromOptions.seen[0]?.url).toBe("http://127.0.0.1:9/repos/other/repo/check-runs");
  });

  it("still sends the other groups when one request is refused, then exits 1 naming it", async () => {
    const answer = (index: number) => (index === 1 ? refused(500, "boom") : created());
    const { code, out, err, seen } = await publish({
      dir: dirWith({ "results.json": RED }),
      answer,
    });
    expect(seen).toHaveLength(3);
    expect(out).toEqual([
      "published aletha/guardrails: success",
      "published aletha/feature-map: neutral",
    ]);
    expect(err).toEqual([
      `gate publish: ${CALL}: 500 boom`,
      "gate publish: not published: aletha/evidence",
    ]);
    expect(code).toBe(1);
  });

  it("prints a message of the API without escape sequences or ##[", async () => {
    const message = `no ##[error]x \u001b[31m ${"y".repeat(300)}`;
    const answer = (index: number) => (index === 0 ? refused(422, message) : created());
    const { code, err } = await publish({ dir: dirWith({ "results.json": RED }), answer });
    expect(code).toBe(1);
    // The client keeps 199 characters of the message and marks the cut.
    expect(err).toEqual([
      `gate publish: ${CALL}: 422 no #?[error]x ?[31m ${"y".repeat(179)}...`,
      "gate publish: not published: aletha/guardrails",
    ]);
  });

  it("never prints a part of the token when the API's message is cut inside it", async () => {
    // 206 characters: the client's cut at 199 would fall inside the token.
    const message = `${"y".repeat(190)} ${TOKEN}`;
    const answer = (index: number) => (index === 0 ? refused(422, message) : created());
    const { err } = await publish({ dir: dirWith({ "results.json": RED }), answer });
    expect(err[0]).toBe(`gate publish: ${CALL}: 422 ${"y".repeat(190)} ***`);
  });

  it("blanks the token before it cuts a line about a refused request", async () => {
    // A line of 405 characters with the token at its end: cut at 400 first, a part of it stays.
    const statusText = `${"y".repeat(335)}${TOKEN}`;
    const answer = () => new Response("no JSON", { status: 500, statusText });
    const { err } = await publish({ dir: dirWith({ "results.json": RED }), answer });
    expect(err[0]).toBe(`gate publish: ${CALL}: 500 ${"y".repeat(335)}***`);
  });

  it("still sends the other groups when a request gets no answer or its answer ends early", async () => {
    const unreachable = (): Response => {
      throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    };
    const body = new ReadableStream({
      start: (controller) => {
        controller.error(new TypeError("terminated"));
      },
    });
    for (const [failing, line] of [
      [unreachable, "no response: connect ECONNREFUSED"],
      [() => new Response(body, { status: 201 }), "201 the response ended early: terminated"],
    ] as const) {
      const answer = (index: number) => (index === 1 ? failing() : created());
      const { code, out, err, seen } = await publish({
        dir: dirWith({ "results.json": RED }),
        answer,
      });
      expect([code, seen.length, out.length]).toEqual([1, 3, 2]);
      expect(err).toEqual([
        `gate publish: ${CALL}: ${line}`,
        "gate publish: not published: aletha/evidence",
      ]);
    }
  });

  it("names the needed access once when every request is refused with 403", async () => {
    const answer = () => refused(403, `Resource not accessible by integration (${TOKEN})`);
    const { code, out, err, seen } = await publish({
      dir: dirWith({ "results.json": RED }),
      answer,
    });
    const line = `gate publish: ${CALL}: 403 Resource not accessible by integration (***)`;
    expect([code, out, seen.length]).toEqual([1, [], 3]);
    expect(err).toEqual([
      line,
      line,
      line,
      ACCESS,
      `gate publish: not published: ${NAMES.join(", ")}`,
    ]);
  });

  it("ends the requests at a rate limit, naming its reset and every group not published", async () => {
    const limit = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1795000000" };
    const answer = (index: number) => (index === 1 ? refused(403, "limit", limit) : created());
    const { code, out, err, seen } = await publish({
      dir: dirWith({ "results.json": RED }),
      answer,
    });
    expect([code, seen.length]).toEqual([1, 2]);
    expect(out).toEqual(["published aletha/guardrails: success"]);
    expect(err).toEqual([
      `gate publish: ${CALL}: 403 rate limit reached; it resets at 2026-11-18T11:06:40.000Z; not retried, and the groups after it are not sent`,
      "gate publish: not published: aletha/evidence, aletha/feature-map",
    ]);
  });

  it("counts an answer that names no created check run as not published", async () => {
    const answer = (index: number) => (index === 0 ? new Response("{}") : created());
    const { code, err } = await publish({ dir: dirWith({ "results.json": RED }), answer });
    expect(code).toBe(1);
    expect(err).toEqual([
      `gate publish: ${CALL}: the response lacks the expected fields:`,
      "  id: expected the number of the created check run",
      "gate publish: not published: aletha/guardrails",
    ]);
  });

  it("publishes a results file of exactly 1 MiB with 2000 checks", async () => {
    const padded = withChecks(2000).padEnd(1024 * 1024, " ");
    const { code, seen } = await publish({ dir: dirWith({ "results.json": padded }) });
    expect([code, seen.length]).toEqual([0, 3]);
  });
});

/** A refusal: what lies in the directory, the call, and the lines expected on stderr. */
interface Refusal {
  readonly name: string;
  readonly files?: Record<string, string>;
  /** Puts what a file cannot be into the directory. */
  readonly prepare?: (dir: string) => void;
  readonly run?: Partial<Run>;
  readonly err: readonly string[];
}

const INVALID = "gate publish: results invalid: results.json";
const hostile = "##[error]x\n::warning::y\u001b[31m";

const REFUSALS: Refusal[] = [
  {
    name: "a missing results file, whatever else lies in its directory",
    files: { "other.json": RED, "results.json.bak": RED },
    err: ["gate publish: results not readable: results.json (ENOENT)"],
  },
  {
    name: "a symbolic link at the path, also one to a valid results file",
    files: { "real.json": RED },
    prepare: (dir) => {
      symlinkSync(join(dir, "real.json"), join(dir, "results.json"));
    },
    err: [
      "gate publish: results not a regular file: results.json is a symbolic link, which is not followed",
    ],
  },
  {
    name: "a directory at the path",
    prepare: (dir) => {
      mkdirSync(join(dir, "results.json"));
    },
    err: ["gate publish: results not a regular file: results.json is a directory"],
  },
  {
    name: "a FIFO at the path, without waiting for a writer",
    prepare: (dir) => {
      expect(spawnSync("mkfifo", [join(dir, "results.json")]).status).toBe(0);
    },
    err: ["gate publish: results not a regular file: results.json is a FIFO"],
  },
  {
    name: "a results file over 1 MiB, before it is parsed",
    files: { "results.json": RED.padEnd(1024 * 1024 + 1, " ") },
    err: ["gate publish: results too large: results.json: 1048577 bytes, at most 1048576"],
  },
  {
    name: "a file that is not JSON, printing none of it",
    files: { "results.json": `${hostile} not json` },
    err: [INVALID, "  (root): not JSON"],
  },
  {
    name: "a fourth group",
    files: {
      "results.json": forged((file) => {
        file.groups.push(...file.groups.slice(0, 1));
      }),
    },
    err: [INVALID, "  groups: must list exactly guardrails, evidence, feature-map, in this order"],
  },
  {
    name: "a missing group",
    files: { "results.json": forged((file) => file.groups.pop()) },
    err: [INVALID, "  groups: must list exactly guardrails, evidence, feature-map, in this order"],
  },
  {
    name: "another check run name on a group",
    files: {
      "results.json": forged((file) => {
        Object.assign(file.groups[0] ?? {}, { name: "ci/required-by-the-ruleset" });
      }),
    },
    err: [INVALID, "  groups.0.name: must be aletha/guardrails"],
  },
  {
    name: "another group name",
    files: {
      "results.json": forged((file) => {
        Object.assign(file.groups[0] ?? {}, { group: "other", name: "aletha/other" });
      }),
    },
    err: [INVALID, "  groups.0.group: must be one of guardrails, evidence, feature-map"],
  },
  {
    name: "the groups in another order",
    files: { "results.json": forged((file) => file.groups.reverse()) },
    err: [INVALID, "  groups.0.group: must be guardrails", "  groups.2.group: must be feature-map"],
  },
  {
    name: "a consistent file with more ids in a group than are validated",
    files: {
      "results.json": forged((file) => {
        const ids = Array.from({ length: 2001 }, (_, index) => `check-${String(index)}`);
        Object.assign(file.groups[2] ?? {}, { conclusion: "failure", checks: ids, missing: ids });
      }),
    },
    err: [
      INVALID,
      "  groups.2.checks: more than 2000 entries",
      "  groups.2.missing: more than 2000 entries",
    ],
  },
  {
    name: "a consistent file with more checks than are validated",
    files: { "results.json": withChecks(2001) },
    err: [INVALID, "  checks: more than 2000 entries"],
  },
  {
    name: "results that judged another commit",
    files: { "results.json": RED },
    run: { sha: OTHER },
    err: [`gate publish: the results judge ${HEAD}, not ${OTHER}; nothing was published`],
  },
  {
    name: "results that judged no commit",
    files: { "results.json": forged((file) => Object.assign(file, { head: null })) },
    err: [
      `gate publish: the results judge no commit (head is null), not ${HEAD}; nothing was published`,
    ],
  },
  {
    name: "a --sha that is no full commit id",
    files: { "results.json": RED },
    run: { sha: "1111111" },
    err: ['gate publish: --sha "1111111" is not a full commit id (40 hex digits)'],
  },
  {
    name: "no repository",
    files: { "results.json": RED },
    run: { env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: " " } },
    err: ["gate publish: --repo <owner/name> is required: GITHUB_REPOSITORY is not set"],
  },
  {
    name: "a repository that would change the API path",
    files: { "results.json": RED },
    run: { env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: "acme/.." } },
    err: ['gate publish: GITHUB_REPOSITORY "acme/.." is not <owner>/<name>'],
  },
  {
    name: "an API base in the environment that would send the token over plain http",
    files: { "results.json": RED },
    run: { env: { ...ENV, GITHUB_API_URL: "http://api.example.test" } },
    err: [
      "gate publish: refusing to send a token over plain http to api.example.test; use https (plain http only on 127.0.0.1, localhost or [::1])",
    ],
  },
  {
    name: "an API base in the environment that is no URL",
    files: { "results.json": RED },
    run: { env: { ...ENV, GITHUB_API_URL: "nope" } },
    err: ['gate publish: GITHUB_API_URL "nope" is not a URL'],
  },
  {
    name: "no token",
    files: { "results.json": RED },
    run: { env: { GITHUB_REPOSITORY: "acme/widgets" } },
    err: [
      "gate publish: no token: set GITHUB_TOKEN or GH_TOKEN in the environment; this command never creates or looks one up",
      ACCESS,
    ],
  },
];

describe("gate publish refuses, before any request", () => {
  it.each(REFUSALS)("$name", async ({ files, prepare, run, err: expected }) => {
    const dir = dirWith(files);
    prepare?.(dir);
    const { code, out, err, seen } = await publish({ dir, ...run });
    expect(err).toEqual(expected);
    expect([code, out, seen]).toEqual([1, [], []]);
  });

  it("prints a key of the file's own choosing without line breaks, escapes or ##[", async () => {
    const file = forged((result) => Object.assign(result, { [`${hostile}${"z".repeat(300)}`]: 1 }));
    const { code, err, seen } = await publish({ dir: dirWith({ "results.json": file }) });
    expect([code, seen]).toEqual([1, []]);
    // 200 characters of the problem: 197 of it, then the three dots.
    const shown = `(root): Unrecognized key: "#?[error]x?::warning::y?[31m${"z".repeat(300)}`;
    expect(err).toEqual([INVALID, `  ${shown.slice(0, 197)}...`]);
  });

  it("prints at most 20 problems of an invalid file", async () => {
    const file = forged((result) =>
      Object.assign(result, { checks: Array.from({ length: 30 }, () => ({ id: "X" })) }),
    );
    const { code, err, seen } = await publish({ dir: dirWith({ "results.json": file }) });
    expect([code, seen]).toEqual([1, []]);
    expect(err).toHaveLength(22);
    expect(err.slice(0, 2)).toEqual([
      INVALID,
      "  checks.0.status: must be one of pass, skip, fail",
    ]);
    expect(err.at(-1)).toMatch(/^ {2}and [1-9][0-9]* more$/);
  });
});
