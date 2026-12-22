import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EXPECTED_OPEN, answerOf } from "../../../../fixtures/cockpit/api.ts";
import type { Answer } from "../../../../fixtures/cockpit/api.ts";
import type { FetchFn } from "../github/index.ts";
import { metricsHistory } from "../testing/index.ts";
import { runOpenFetch } from "./fetch.ts";
import type { OpenFetchOptions } from "./fetch.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/cockpit");
const TOKEN = "test-token-7f3a";
const SNAPSHOT = ".aletha/.cache/cockpit/open.json";
const FETCHED_AT = "2026-12-21T08:00:00Z";
const { cleanup, commit, git, tempRepo } = metricsHistory();
afterEach(cleanup);

/** A repository with the fixture's policy, whose origin is acme/widgets. */
function repository(): string {
  const dir = tempRepo();
  mkdirSync(join(dir, ".aletha"));
  copyFileSync(join(FIXTURES, "policy.json"), join(dir, ".aletha/policy.json"));
  commit(dir, "policy", "2026-12-01T10:00:00Z");
  git(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  return dir;
}

type Handler = (method: string, path: string, body: string) => Answer & { headers?: HeadersInit };

/** Runs the command in `dir` against `handler`; what it printed, and every request it sent. */
async function fetched(
  dir: string,
  handler: Handler = answerOf,
  options: Partial<OpenFetchOptions> = {},
) {
  const requests: { call: string; authorization: string | null; query: string }[] = [];
  const stub: FetchFn = (url, init) => {
    const body = typeof init.body === "string" ? init.body : "";
    const path = decodeURIComponent(`${url.pathname}${url.search}`);
    const authorization = new Headers(init.headers).get("authorization");
    requests.push({ call: `${init.method ?? "GET"} ${path}`, authorization, query: body });
    const { status, json, headers = {} } = handler(init.method ?? "GET", path, body);
    return Promise.resolve(new Response(JSON.stringify(json), { status, headers }));
  };
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await runOpenFetch(
    { repo: "acme/widgets", apiUrl: "https://api.github.com", ...options },
    {
      cwd: dir,
      env: { GITHUB_TOKEN: TOKEN },
      fetch: stub,
      now: () => new Date(FETCHED_AT),
      wait: () => Promise.resolve(),
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
    },
  );
  return { code, lines, errors, requests };
}

const snapshotOf = (dir: string) => readFileSync(join(dir, SNAPSHOT), "utf8");

describe("aletha cockpit fetch", () => {
  it("writes the documented keys, over two pages and a paged list", async () => {
    const dir = repository();
    const { code, lines, errors, requests } = await fetched(dir);
    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(JSON.parse(snapshotOf(dir))).toEqual({ ...EXPECTED_OPEN, fetchedAt: FETCHED_AT });
    expect(lines).toEqual([
      `fetched 3 open pull requests (2 with evidence) of acme/widgets: ${SNAPSHOT}`,
      `${String(requests.length)} API calls`,
    ]);
  });

  it("asks for no source file or diff and keeps no body, comment, title of a check or login", async () => {
    const dir = repository();
    const { requests } = await fetched(dir);
    const contents = requests.map(({ call }) => call).filter((call) => call.includes("/contents/"));
    expect(contents.map((call) => call.replace(/\?ref=.*/, ""))).toEqual([
      "GET /repos/acme/widgets/contents/.aletha/evidence/30",
      "GET /repos/acme/widgets/contents/.aletha/evidence/30/evidence.json",
      "GET /repos/acme/widgets/contents/.aletha/evidence/80",
      "GET /repos/acme/widgets/contents/.aletha/evidence/80/evidence.json",
    ]);
    expect(requests.every(({ authorization }) => authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(requests.map(({ query }) => query).join()).not.toMatch(
      /diffHunk|patch|additions|bodyText/,
    );
    // The one planted word left is the unknown key the bundle's problem has to name.
    const text = snapshotOf(dir).replace('Unrecognized key: \\"PLANTED\\"', "");
    expect(text).not.toMatch(/PLANTED|-login|\\u001b/);
  });

  it("reads a folder that is a file, a record that is no JSON and one that is too large as invalid", async () => {
    const problems: Record<string, unknown> = {};
    const file = (content: string, encoding = "base64") => ({ type: "file", encoding, content });
    const answers: Record<string, { folder?: unknown; record?: unknown }> = {
      "no folder": { folder: { type: "symlink", target: "/etc" } },
      "no JSON": { record: file(Buffer.from("{").toString("base64")) },
      "too large": { record: file("", "none") },
    };
    for (const [name, { folder, record }] of Object.entries(answers)) {
      const dir = repository();
      await fetched(dir, (method, path, body) => {
        if (record !== undefined && path.includes("/30/evidence.json")) {
          return { status: 200, json: record };
        }
        if (folder !== undefined && path.includes("/evidence/30?"))
          return { status: 200, json: folder };
        return answerOf(method, path, body);
      });
      const { pulls } = JSON.parse(snapshotOf(dir)) as { pulls: { evidence: unknown }[] };
      problems[name] = pulls[0]?.evidence;
    }
    const bundle = ".aletha/evidence/30/evidence.json";
    expect(problems).toEqual({
      "no folder": { state: "invalid", problem: `${bundle}: not JSON` },
      "no JSON": { state: "invalid", problem: `${bundle}: not JSON` },
      "too large": {
        state: "invalid",
        problem: `${bundle}: larger than the 1 MB the contents API returns`,
      },
    });
  });

  it("leaves the older snapshot in place at a rate limit and says when to come back", async () => {
    const dir = repository();
    await fetched(dir);
    const before = snapshotOf(dir);
    const { code, errors } = await fetched(dir, (method, path, body) =>
      path.includes("/issues/80")
        ? { status: 429, json: {}, headers: { "retry-after": "60" } }
        : answerOf(method, path, body),
    );
    expect(code).toBe(1);
    expect(errors).toEqual([
      "cockpit fetch: GET /repos/acme/widgets/issues/80: 429 rate limit reached after 7 API calls; it resets at 2026-12-21T08:01:00.000Z; not retried",
      `cockpit fetch: nothing written; ${SNAPSHOT} stays as it was; run the same command again after that`,
    ]);
    expect(snapshotOf(dir)).toBe(before);
  });

  it("writes nothing when the call budget is spent or a head moves between two pages", async () => {
    const dir = repository();
    const budget = await fetched(dir, answerOf, { maxCalls: "2" });
    expect(budget.code).toBe(1);
    expect(budget.requests).toHaveLength(2);
    expect(budget.errors[0]).toMatch(/^cockpit fetch: --max-calls 2 reached before GET /);
    const moved = await fetched(dir, (method, path, body) => {
      const { status, json } = answerOf(method, path, body);
      const text = JSON.stringify(json);
      if (!text.includes('"pullRequest"')) return { status, json };
      return {
        status,
        json: JSON.parse(text.replaceAll("3".repeat(40), "4".repeat(40))) as unknown,
      };
    });
    expect(moved.code).toBe(1);
    expect(moved.errors).toEqual([
      "cockpit fetch: the head of #3 moved while it was read; nothing written; run the same command again",
    ]);
    expect(existsSync(join(dir, SNAPSHOT))).toBe(false);
  });

  it("takes the ticket prefix of the default branch, not of a checked-out pull request", async () => {
    const dir = repository();
    const path = join(dir, ".aletha/policy.json");
    writeFileSync(path, readFileSync(path, "utf8").replace("agent/", "other/"));
    await fetched(dir);
    expect(JSON.parse(snapshotOf(dir))).toEqual({ ...EXPECTED_OPEN, fetchedAt: FETCHED_AT });
  });

  it("says when GitHub hides what a base requires", async () => {
    const dir = repository();
    await fetched(dir, (method, path, body) =>
      path.includes("/rules/branches/")
        ? { status: 403, json: { message: "no" } }
        : answerOf(method, path, body),
    );
    const { required } = JSON.parse(snapshotOf(dir)) as { required: unknown };
    expect(required).toEqual([{ base: "main", known: false, checks: ["ci/legacy", "gate"] }]);
  });

  it("refuses a list that says it goes on without saying where", async () => {
    const dir = repository();
    const { code, errors } = await fetched(dir, (method, path, body) => {
      const { status, json } = answerOf(method, path, body);
      const text = JSON.stringify(json).replace('"endCursor":"ZmlsZXMtMg"', '"endCursor":null');
      return { status, json: JSON.parse(text) as unknown };
    });
    expect(code).toBe(1);
    expect(errors.join()).toContain("files.pageInfo.endCursor: must name the next page");
  });

  it("refuses a default branch without a usable policy and writes nothing", async () => {
    const dir = repository();
    writeFileSync(join(dir, ".aletha/policy.json"), "{}");
    commit(dir, "broken", "2026-12-02T10:00:00Z");
    git(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const { code, errors } = await fetched(dir);
    expect(code).toBe(1);
    expect(errors[0]).toBe("cockpit fetch: .aletha/policy.json on origin/main is invalid:");
    expect(existsSync(join(dir, SNAPSHOT))).toBe(false);
  });
});
