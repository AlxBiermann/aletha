import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { liveGithub } from "../../../../fixtures/cockpit/live.ts";
import { SCENE_DAY, buildScene, copyMedia } from "../../../../fixtures/cockpit/scene.ts";
import { branchChangeKey } from "../evidence/index.ts";
import type { FetchFn } from "../github/index.ts";
import { metricsApi, metricsHistory } from "../testing/index.ts";
import { interrupted, startCockpit } from "./serve.ts";
import type { Cockpit, ServeOptions } from "./serve.ts";

const TOKEN = "test-token-51c0-of-the-reviewer";
const SNAPSHOT = ".aletha/.cache/cockpit/open.json";
const { ENV } = metricsHistory();
let dir = "";
let snapshot = "";
let running: Cockpit | undefined;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "aletha-serve-"));
  const heads = buildScene({ dir, env: ENV, keyOf: (root) => branchChangeKey(root) });
  execFileSync("git", ["checkout", "-q", "--detach", heads[11] ?? ""], { cwd: dir, env: ENV });
  copyMedia(dir);
  snapshot = readFileSync(join(dir, SNAPSHOT), "utf8");
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  writeFileSync(join(dir, SNAPSHOT), snapshot);
});

interface Sent {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}
interface Got {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
  readonly text: string;
}

/** Sends exactly `path` and `headers`: `fetch` would tidy both. */
function call(port: number, path: string, { method = "GET", headers = {}, body }: Sent = {}) {
  return new Promise<Got>((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, path, method, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const all = Buffer.concat(chunks);
        const { statusCode: status = 0, headers: got } = response;
        resolve({ status, headers: got, body: all, text: all.toString("utf8") });
      });
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

/** What the server answers to the bytes of `text`, which no HTTP client would send. */
async function raw(port: number, text: string): Promise<string> {
  const socket = connect(port, "127.0.0.1");
  socket.end(text);
  let got = "";
  for await (const chunk of socket.setEncoding("utf8") as AsyncIterable<string>) got += chunk;
  return got;
}

/** Starts the cockpit against a stub; every response text is kept to look for the token in. */
async function start(
  options: Partial<ServeOptions> = {},
  token = TOKEN,
  cwd = dir,
  other?: FetchFn,
) {
  const github = liveGithub(cwd);
  const calls: string[] = [];
  const stub: FetchFn = (url, init) => {
    const path = `${url.pathname}${url.search}`;
    calls.push(`${init.method ?? "GET"} ${url.pathname}`);
    if (other !== undefined) return other(url, init);
    const body = typeof init.body === "string" ? init.body : "";
    const answer = github.answer(init.method ?? "GET", decodeURIComponent(path), body);
    if (answer === null) return Promise.reject(new Error(`socket hang up near ${TOKEN}`));
    const text = answer.raw ?? JSON.stringify(answer.json);
    const response = new Response(text, { status: answer.status });
    return url.pathname.endsWith("/reviews")
      ? github.now.onReview().then(() => response)
      : Promise.resolve(response);
  };
  const printed: string[] = [];
  const log = (line: string) => printed.push(line);
  running = await startCockpit(
    { apiUrl: "https://api.github.com", media: [], ...options },
    {
      cwd,
      env: token === "" ? {} : { GITHUB_TOKEN: token },
      fetch: stub,
      now: () => new Date(`${SCENE_DAY}T12:00:00Z`),
      wait: () => Promise.resolve(),
      log,
      error: log,
    },
  );
  const address = new URL(running.address);
  const port = Number(address.port);
  const texts: string[] = [];
  const get = async (path: string, sent: Sent = {}) => {
    const got = await call(port, path, sent);
    texts.push(got.text);
    return got;
  };
  return { address, port, get, github, calls, printed, texts };
}

/** Opens the session as the browser does; what every later request sends, and the form token. */
async function opened(
  options: Partial<ServeOptions> = {},
  token = TOKEN,
  cwd = dir,
  other?: FetchFn,
) {
  const cockpit = await start(options, token, cwd, other);
  const first = await cockpit.get(cockpit.address.pathname);
  const queue = String(first.headers.location);
  const [cookie = ""] = String(first.headers["set-cookie"]).split(";");
  const base = queue.slice(0, -"/queue".length);
  const read = (path: string, headers: Record<string, string> = {}) =>
    cockpit.get(`${base}${path}`, { headers: { cookie, ...headers } });
  const page = (await read("/queue")).text;
  const form = /name="form" value="([^"]+)"/.exec(page)?.[1] ?? "";
  const post = (
    path: string,
    fields: Record<string, string>,
    headers: Record<string, string> = {},
  ) =>
    cockpit.get(`${base}${path}`, {
      method: "POST",
      headers: {
        cookie,
        origin: cockpit.address.origin,
        "content-type": "application/x-www-form-urlencoded",
        "content-length": String(Buffer.byteLength(new URLSearchParams(fields).toString())),
        ...headers,
      },
      body: new URLSearchParams(fields).toString(),
    });
  /** The page a form ends in. */
  const outcomeOf = async (path: string, fields: Record<string, string>) => {
    const outcome = String((await post(path, { form, ...fields })).headers.location);
    return (await read(outcome.slice(outcome.indexOf("/outcome")))).text;
  };
  const head = cockpit.github.now.pulls.find(({ number }) => number === 11)?.headSha ?? "";
  const approval = { decision: "approve", head, base: "main" };
  return { ...cockpit, first, base, cookie, read, post, form, outcomeOf, approval };
}

describe("the session", () => {
  it("opens once with the printed address, and never again", async () => {
    const { first, get, address, base } = await opened();
    expect(first.status).toBe(303);
    expect(String(first.headers["set-cookie"])).toMatch(
      new RegExp(`^aletha_cockpit=[\\w-]{43}; Path=${base}; HttpOnly; SameSite=Strict$`),
    );
    const again = await get(address.pathname);
    expect([again.status, again.headers["set-cookie"]]).toEqual([403, undefined]);
  });

  it("answers nothing about a page without its cookie, whether the path exists or not", async () => {
    const { get, base, cookie } = await opened();
    const refused = [
      await get("/"),
      await get("/queue"),
      await get(`${base}/queue`),
      await get(`${base}/queue`, { headers: { cookie: "aletha_cockpit=guess" } }),
      await get(`/other/queue`, { headers: { cookie } }),
    ];
    expect(new Set(refused.map(({ status, text }) => `${String(status)} ${text}`)).size).toBe(1);
    expect(refused[0]?.status).toBe(403);
  });

  it("finds its cookie next to one another port has set under the same name", async () => {
    const { get, base, cookie } = await opened();
    const both = { cookie: `aletha_cockpit=planted; ${cookie}` };
    expect((await get(`${base}/queue`, { headers: both })).status).toBe(200);
  });

  it.each([
    ["localhost", (port: number) => `localhost:${String(port)}`],
    ["a name that resolves to loopback", (port: number) => `evil.example:${String(port)}`],
    ["no port", () => "127.0.0.1"],
    ["another port", () => "127.0.0.1:1"],
  ])("refuses a Host that is %s, with the key and with the cookie", async (_name, hostOf) => {
    const { get, port, address } = await start();
    const host = hostOf(port);
    const refused = await get(address.pathname, { headers: { host } });
    expect([refused.status, refused.headers["set-cookie"]]).toEqual([421, undefined]);
    const good = await get(address.pathname);
    const [cookie = ""] = String(good.headers["set-cookie"]).split(";");
    const page = await get(String(good.headers.location), { headers: { host, cookie } });
    expect(page.status).toBe(421);
  });

  it("refuses a second Host and an address with a scheme in the request line", async () => {
    const { get, address, port } = await start();
    const hosts = `Host: 127.0.0.1:${String(port)}\r\nHost: evil.example`;
    expect(await raw(port, `GET ${address.pathname} HTTP/1.1\r\n${hosts}\r\n\r\n`)).toMatch(
      /^HTTP\/1\.1 (?:400|421) /,
    );
    expect((await get(address.href)).status).toBe(403);
  });

  it("answers no other method and sets no cookie for it", async () => {
    const { get, address } = await start();
    const head = await get(address.pathname, { method: "HEAD" });
    expect([head.status, head.headers["set-cookie"]]).toEqual([405, undefined]);
    expect((await get(address.pathname)).status).toBe(303);
  });
});

describe("the pages", () => {
  it("are the queue, an evidence view and the overview, from the snapshots, without a call", async () => {
    const { read, calls, base } = await opened();
    const queue = await read("/queue");
    expect(queue.text).toContain("7 pull requests wait for a person");
    expect(queue.text).toContain(`href="${base}/pull/11"`);
    const view = await read("/pull/11");
    expect(view.text).toContain("Every proof passed on this head");
    const overview = await read("/overview");
    expect(overview.text).toMatch(/<h1>\s*(?:No level reached yet|Level \d)/);
    expect([queue, view, overview].map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(calls).toEqual([]);
  });

  it("carry a strict policy, are not cached and cannot be framed", async () => {
    const { read, get } = await opened();
    for (const { headers } of [await read("/queue"), await get("/"), await read("/none")]) {
      expect(headers["content-security-policy"]).toMatch(
        /^default-src 'none'; style-src 'sha256-[^']+'; .*form-action 'self'; base-uri 'none'; frame-ancestors 'none'$/,
      );
      expect(headers["cache-control"]).toBe("no-store");
      expect(headers["referrer-policy"]).toBe("same-origin");
      expect(headers["x-content-type-options"]).toBe("nosniff");
    }
    const { text } = await read("/pull/16");
    expect(text).toContain("&lt;script&gt;alert(1)");
    expect(text).not.toMatch(/<script|<img src=x/);
  });

  it("offer no decision where the evidence is not enough, and say so for one not in the queue", async () => {
    const { read } = await opened();
    expect((await read("/pull/12")).text).not.toContain("/review/12");
    expect((await read("/pull/13")).text).not.toContain("/review/13");
    const gone = await read("/pull/18");
    expect([gone.status, gone.text.includes("It does not wait for a person")]).toEqual([404, true]);
  });

  it("offer a fetch when there is no snapshot, and show what it brings", async () => {
    const { read, post, form, calls } = await opened();
    rmSync(join(dir, SNAPSHOT));
    const none = await read("/queue");
    expect(none.status).toBe(500);
    expect(none.text).toContain("cannot read .aletha/.cache/cockpit/open.json");
    expect(none.text).toContain("Fetch the open pull requests again");
    const fetched = await post("/fetch", { form, what: "open" });
    expect(fetched.status).toBe(303);
    expect(calls).toContain("POST /graphql");
    const outcome = String(fetched.headers.location);
    expect((await read(outcome.slice(outcome.indexOf("/outcome")))).text).toContain(
      "The open pull requests were fetched",
    );
    expect((await read("/queue")).status).toBe(200);
  });

  it("send no form without a token, and say how to get one", async () => {
    const { read, post, calls } = await opened({}, "");
    const { text } = await read("/pull/11");
    expect(text).toContain("start the cockpit with your own token");
    expect(text).not.toContain("<form");
    expect((await post("/fetch", { form: "", what: "open" })).status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("media", () => {
  it("come from the checked bundle by index, whole or in part", async () => {
    const { read, base } = await opened();
    const { text } = await read("/pull/11");
    const [video = "", image = ""] = [...text.matchAll(/src="([^"]+)"/g)].map(([, src]) => src);
    expect(video).toMatch(new RegExp(`^${base}/media/11-[0-9a-f]{40}/0$`));
    const whole = await read(video.slice(base.length));
    const file = readFileSync(join(dir, ".aletha/.cache/drive/greeting/greeting.webm"));
    expect(whole.headers["content-type"]).toBe("video/webm");
    expect(whole.body.equals(file)).toBe(true);
    const part = await read(video.slice(base.length), { range: "bytes=4-9" });
    expect([part.status, part.headers["content-range"]]).toEqual([
      206,
      `bytes 4-9/${String(file.length)}`,
    ]);
    expect(part.body.equals(file.subarray(4, 10))).toBe(true);
    expect((await read(image.slice(base.length))).headers["content-type"]).toBe("image/png");
  });

  it.each([
    "/media/.aletha/.cache/drive/greeting/greeting.png",
    "/media/../../../../README.md",
    "/media/%2e%2e%2f%2e%2e%2fREADME.md",
    `/media/11-${"a".repeat(40)}/0`,
  ])("are not found by a path or for a head nobody was shown: %s", async (path) => {
    const { read } = await opened();
    await read("/pull/11");
    expect((await read(path)).status).toBe(404);
  });
});

describe("a form", () => {
  const FIELDS = { what: "open" };

  it.each<[string, Record<string, string>, Record<string, string>]>([
    ["of another origin", {}, { origin: "http://127.0.0.1:1" }],
    ["of localhost", {}, { origin: "http://localhost" }],
    ["of a page without one", {}, { origin: "null" }],
    ["with a wrong session token", { form: "guess" }, {}],
    ["that is no form", {}, { "content-type": "text/plain" }],
    ["that is too long", { note: "x".repeat(20_000) }, {}],
  ])("%s changes nothing", async (_name, fields, headers) => {
    const { post, form, calls } = await opened();
    const refused = await post("/fetch", { form, ...FIELDS, ...fields }, headers);
    expect(refused.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("without an Origin changes nothing", async () => {
    const { get, base, cookie, form, calls } = await opened();
    const body = new URLSearchParams({ form, ...FIELDS }).toString();
    const headers = {
      cookie,
      "content-type": "application/x-www-form-urlencoded",
      "content-length": String(body.length),
    };
    const refused = await get(`${base}/fetch`, { method: "POST", headers, body });
    expect([refused.status, calls]).toEqual([403, []]);
  });

  it("is never read from the address of a page", async () => {
    const { read, form, calls } = await opened();
    expect((await read(`/fetch?form=${form}&what=open`)).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe("a second look at a merged change", () => {
  it("is recorded once by its form on the queue, and a finding gives the correction line", async () => {
    const clone = join(mkdtempSync(join(tmpdir(), "aletha-serve-")), "clone");
    cpSync(dir, clone, { recursive: true });
    const at = "2026-12-18T10:00:00Z";
    const env = { ...ENV, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: clone, env }).toString();
    git("checkout", "-q", "main");
    git("commit", "-q", "--allow-empty", "-m", "Merged by itself (#9)");
    const commit = git("rev-parse", "HEAD").trim();
    const merged = {
      number: 9,
      headRefName: "agent/9-x",
      headSha: "a".repeat(40),
      createdAt: at,
      mergedAt: at,
      mergeCommit: commit,
      firstCommitAt: null,
      review: { mergedBy: "bot", approvals: [] },
    };
    mkdirSync(join(clone, ".aletha/.cache/metrics"), { recursive: true });
    const snapshot9 = { schema: 1, repo: "acme/widgets", since: "2026-12-01", pulls: [merged] };
    writeFileSync(
      join(clone, ".aletha/.cache/metrics/github.json"),
      JSON.stringify({ ...snapshot9, fetchedAt: `${SCENE_DAY}T08:00:00Z`, runs: [] }),
    );
    const { read, post, form } = await opened({}, "", clone);
    expect((await read("/queue")).text).toContain(`name="commit" value="${commit}"`);
    const fields = { form, commit, on: SCENE_DAY, outcome: "finding", note: "It's wrong." };
    const outcomeOf = async () => {
      const outcome = String((await post("/sample", fields)).headers.location);
      return (await read(outcome.slice(outcome.indexOf("/outcome")))).text;
    };
    const told = await outcomeOf();
    expect(told).toContain("The second look was recorded");
    expect(told).toContain(
      `--source &#39;https://github.com/acme/widgets/commit/${commit}&#39; --note &#39;It&#39;\\&#39;&#39;s wrong.&#39;`,
    );
    const file = readFileSync(join(clone, ".aletha/samples.jsonl"), "utf8");
    expect(JSON.parse(file)).toMatchObject({ commit, outcome: "finding" });
    expect(await outcomeOf()).toContain("The second look was not recorded");
    expect(readFileSync(join(clone, ".aletha/samples.jsonl"), "utf8")).toBe(file);
    rmSync(join(clone, ".."), { recursive: true, force: true });
  });
});

describe("two forms at once", () => {
  it("are worked on one after the other, so a double click sends one review", async () => {
    const { read, post, form, github } = await opened();
    const head = github.now.pulls.find(({ number }) => number === 11)?.headSha ?? "";
    const fields = { form, decision: "approve", head, base: "main" };
    await Promise.all([post("/review/11", fields), post("/review/11", fields)]);
    expect(github.now.sent).toHaveLength(1);
    // The snapshot is older than the review, and the queue knows it all the same.
    expect((await read("/queue")).text).not.toContain("/pull/11");
  });
});

describe("the token", () => {
  it("is in no response and no line, also when GitHub or the network repeats it", async () => {
    const { read, post, form, github, texts, printed } = await opened();
    github.now.creates = "lost";
    const head = github.now.pulls.find(({ number }) => number === 11)?.headSha ?? "";
    const sent = await post("/review/11", { form, decision: "approve", head, base: "main" });
    const outcome = String(sent.headers.location);
    const { text } = await read(outcome.slice(outcome.indexOf("/outcome")));
    expect(text).toContain("it may be there or not");
    await read("/queue");
    await read("/overview");
    await read("/pull/11");
    expect(texts.length).toBeGreaterThan(6);
    expect([...texts, ...printed].join("\n")).not.toContain(TOKEN);
  });
});

describe("the port", () => {
  it.each(["80", "70000", "x"])("%s is refused", async (port) => {
    await expect(start({ port })).rejects.toThrow("--port must be a whole number from 1024");
  });

  it("that is taken is refused by name", async () => {
    const { port } = await start();
    const first = running;
    await expect(start({ port: String(port) })).rejects.toThrow(
      `cannot listen on port ${String(port)}`,
    );
    running = first;
  });
});

describe("a review without a clear answer", () => {
  it.each(["cut", "page", "broken"] as const)(
    "is told as not known, never as not approved: %s",
    async (creates) => {
      const { outcomeOf, approval, github } = await opened();
      github.now.creates = creates;
      const text = await outcomeOf("/review/11", approval);
      expect(text).toContain("Nobody knows whether #11 is approved");
      expect(text).not.toMatch(/was not approved|No review was created/);
      expect(github.now.sent).toHaveLength(1);
    },
  );
});

describe("the merged pull requests", () => {
  const { fixtures, refusing } = metricsApi;
  const FILE = ".aletha/.cache/metrics/github.json";
  /** One request as the stub of the metrics API reads it. */
  const seen = (url: URL, init: RequestInit) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : null;
    const path = decodeURIComponent(`${url.pathname}${url.search}`);
    // The stub knows the runs since its own day only.
    const call = path.replace("created=>=2026-10-22", "created=>=2026-11-01");
    return { method, url, call, headers: new Headers(init.headers), body, redirect: init.redirect };
  };
  afterEach(() => {
    rmSync(join(dir, FILE), { force: true });
  });

  it("are fetched again by the button of the overview", async () => {
    // The fixture's second page is asked for once: this fetch reaches back further than its own.
    const { read, outcomeOf } = await opened({}, TOKEN, dir, async (url, init) => {
      const answer = fixtures(seen(url, init));
      if (!url.pathname.endsWith("/graphql")) return answer;
      const page = (await answer.text()).replace(
        /("hasNextPage": )true(,\s+"endCursor": "[^"]*MC0z)/,
        "$1false$2",
      );
      return new Response(page);
    });
    expect((await read("/overview")).text).toContain("Fetch the merged pull requests again");
    expect(await outcomeOf("/fetch", { what: "merged" })).toContain(
      "The merged pull requests were fetched",
    );
    expect(JSON.parse(readFileSync(join(dir, FILE), "utf8"))).toMatchObject({
      repo: "acme/widgets",
      since: "2026-10-22",
    });
  });

  it("stay as they were when GitHub refuses, and the page says why", async () => {
    const refuse = refusing(["/graphql"], 401);
    const { outcomeOf } = await opened({}, TOKEN, dir, (url, init) =>
      Promise.resolve(refuse(seen(url, init))),
    );
    const text = await outcomeOf("/fetch", { what: "merged" });
    expect(text).toContain("The merged pull requests were not fetched");
    expect(text).toContain("POST /graphql: 401");
    expect(existsSync(join(dir, FILE))).toBe(false);
  });
});

describe("the end of the cockpit", () => {
  it("sends no review that was still being checked", async () => {
    const { post, form, approval, github, printed } = await opened();
    let closed: Promise<void> | undefined;
    github.now.beforeLast = () => {
      closed ??= running?.close();
    };
    await post("/review/11", { form, ...approval }).catch(() => undefined);
    await closed;
    running = undefined;
    expect(github.now.sent).toEqual([]);
    expect(printed).toContain("cockpit: #11 was not approved");
  });

  it("waits for a review that is on its way, and says what came of it", async () => {
    let answerNow = (): void => undefined;
    const { post, form, approval, github, printed } = await opened();
    const answered = new Promise<void>((resolve) => {
      answerNow = resolve;
    });
    const sent = new Promise<void>((resolve) => {
      github.now.onReview = () => {
        resolve();
        return answered;
      };
    });
    const posted = post("/review/11", { form, ...approval }).catch(() => undefined);
    await Promise.race([sent, posted]);
    const closed = running?.close();
    expect(printed).toEqual([]);
    answerNow();
    await Promise.all([closed, posted]);
    running = undefined;
    expect(github.now.sent).toHaveLength(1);
    expect(printed).toContain("cockpit: #11 is approved");
  });
});

describe("Ctrl-C while an approval is on its way", () => {
  /** The lines and exit codes of signals that come at the times `at`, in ms. */
  async function signalled(...at: number[]) {
    const listeners: (() => void)[] = [];
    const seen: (string | number)[] = [];
    let clock = 0;
    const stopped = interrupted(
      { on: (_name, act) => listeners.push(act), now: () => clock, exit: (n) => seen.push(n) },
      (line) => seen.push(line),
      () => "approval of #11",
    );
    for (clock of at) listeners[0]?.();
    await stopped;
    return seen;
  }
  const WAITS = "cockpit: waiting for GitHub's answer to the approval of #11";

  it("waits for GitHub although npm sends the signal twice", async () => {
    expect(await signalled(10, 12)).toEqual([WAITS]);
  });

  it("ends at once on a second one, and says that nobody knows", async () => {
    const unknown = "cockpit: nobody knows whether GitHub has the approval of #11";
    expect(await signalled(10, 12, 3000)).toEqual([WAITS, unknown, 1]);
  });
});

describe("what the cockpit is started with", () => {
  it("is refused at once when a --media folder is no checkout", async () => {
    const folder = mkdtempSync(join(tmpdir(), "aletha-serve-"));
    await expect(start({ media: [folder] })).rejects.toThrow(`--media ${folder}: `);
    rmSync(folder, { recursive: true });
  });

  it("may be a repository whose default branch is not main", async () => {
    const clone = join(mkdtempSync(join(tmpdir(), "aletha-serve-")), "clone");
    cpSync(dir, clone, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: clone, env: ENV });
    git("branch", "-m", "main", "master");
    git("update-ref", "refs/remotes/origin/master", "refs/remotes/origin/main");
    const file = join(clone, SNAPSHOT);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(/("defaultBranch": ?)"main"/, '$1"master"'),
    );
    const { read } = await opened({}, TOKEN, clone);
    expect((await read("/overview")).status).toBe(200);
    expect((await read("/queue")).status).toBe(200);
    rmSync(join(clone, ".."), { recursive: true, force: true });
  });
});

describe("a form that never ends", () => {
  it("holds up no other form", async () => {
    const { port, base, cookie, outcomeOf } = await opened();
    const socket = connect(port, "127.0.0.1");
    const type = "Content-Type: application/x-www-form-urlencoded\r\nContent-Length: 90";
    const lines = `Host: 127.0.0.1:${String(port)}\r\nCookie: ${cookie}\r\n${type}`;
    await new Promise<void>((resolve) => {
      socket.write(`POST ${base}/fetch HTTP/1.1\r\n${lines}\r\n\r\nform=`, () => {
        resolve();
      });
    });
    expect(await outcomeOf("/fetch", { what: "open" })).toContain("were fetched");
    socket.destroy();
  });
});
