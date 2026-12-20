import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  CORRECTION_CONTEXT_PULLS_QUERY,
  CORRECTION_CONTEXT_THREADS_QUERY,
  CORRECTION_PULLS_QUERY,
  CORRECTION_THREADS_QUERY,
  parseCorrectionSnapshot,
  serializeCorrectionSnapshot,
} from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import type { FetchFn } from "../github/index.ts";
import { runCorrectFetch } from "./fetch.ts";
import type { CorrectFetchContext, CorrectFetchOptions } from "./fetch.ts";
import { runContextCapture } from "./fetch-context.ts";

const ROOT = resolve(import.meta.dirname, "../../../..");
const API = join(ROOT, "fixtures/corrections/api");
const fixture = (name: string) => readFileSync(join(API, name), "utf8");
const PAGES = JSON.parse(fixture("context-pages.json")) as Record<string, unknown>;
const TOKEN = "test-token-71c3";
const KEY = "synthetic-hosted-key-marker";
const NOW = "2026-11-23T12:00:00Z";
const CACHE = ".aletha/.cache/corrections";
const OUT = `${CACHE}/review-context.json`;
const DEFAULT = `${CACHE}/github.json`;
const ACCESS =
  "correct fetch: the token needs read access to Pull requests and Contents (in a workflow: `permissions: { contents: read, pull-requests: read }`)";
const HOSTED = { provider: "typesafe", model: "jev-1.14.0" };
const LOCAL = { provider: "local", model: "kev-latest", baseUrl: "http://127.0.0.1:8009/" };
const POLICY = {
  schema: 1,
  board: { repo: "acme/widgets" },
  branchPrefix: "agent/",
  wip: { maxInProgress: 1 },
  protectedPaths: [".aletha/policy.json"],
  autoMerge: { enabled: false, mode: "native", method: "squash" },
};
const WITH_LOCAL = { ...POLICY, decisionModel: LOCAL };

const temps: string[] = [];
const systemOne = vi.fn<typeof fetch>(() => Promise.reject(new Error("no System One call")));
beforeEach(() => {
  vi.stubGlobal("fetch", systemOne);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(systemOne).not.toHaveBeenCalled();
  for (const dir of temps.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-fetch-context-")));
  temps.push(dir);
  return dir;
}

const HOME = tempDir();
const GIT_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, env: GIT_ENV });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(result.stderr)}`);
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

interface RepoOptions {
  /** The policy committed on `origin/main`; null: none. */
  readonly main?: object | null;
  /** A policy committed on the branch `agent/1-x` after main; null: removed from the work tree. */
  readonly branch?: object | null;
  readonly origin?: string;
  readonly ignore?: string;
  readonly tracked?: string;
  /** A policy committed on the local `main` after `origin/main`. */
  readonly local?: object;
  /** The work tree's policy text after all commits. */
  readonly tree?: string;
}

/** A scratch repository with `refs/remotes/origin/main` and an `origin` on GitHub. */
function repo(options: RepoOptions = {}): string {
  const { main = WITH_LOCAL, origin = "git@github.com:acme/widgets.git" } = options;
  const dir = tempDir();
  initScratchGit({ cwd: dir, env: GIT_ENV, quiet: true, branch: "main" });
  write(dir, ".gitignore", options.ignore ?? ".aletha/.cache/\n");
  write(dir, "src/app.txt", "a\n");
  if (main !== null) write(dir, ".aletha/policy.json", JSON.stringify(main));
  if (options.tracked !== undefined) write(dir, options.tracked, "tracked\n");
  git(dir, "add", "-A", "-f");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "remote", "add", "origin", origin);
  if (options.branch === null) rmSync(join(dir, ".aletha/policy.json"));
  else if (options.branch !== undefined) {
    git(dir, "checkout", "-q", "-b", "agent/1-x");
    write(dir, ".aletha/policy.json", JSON.stringify(options.branch));
    git(dir, "commit", "-q", "-am", "opt in on the branch only");
  }
  if (options.local !== undefined) {
    write(dir, ".aletha/policy.json", JSON.stringify(options.local));
    git(dir, "commit", "-q", "-am", "main moves without origin");
  }
  if (options.tree !== undefined) write(dir, ".aletha/policy.json", options.tree);
  return dir;
}

interface Seen {
  readonly url: URL;
  readonly query: string;
  readonly variables: Record<string, unknown>;
}
type Handler = (request: Seen) => Response;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const isThreads = (query: string) => query.includes("reviewThreads(first: 100, after:");

const contextPages: Handler = ({ query, variables }) => {
  if (isThreads(query)) return json(PAGES["threads-12-page-2"]);
  if (variables.cursor === null) return json(PAGES["page-1"]);
  if (variables.cursor === "Y3R4LXBhZ2UtMg") return json(PAGES["page-2"]);
  return json({ errors: [{ message: "unexpected" }] });
};

/** The env names a run read: a hosted key must stay unread where nothing needs it. */
function watched(env: Record<string, string>) {
  const reads = new Set<string | symbol>();
  const proxy = new Proxy(env, {
    get: (target, name) => {
      reads.add(name);
      return typeof name === "string" ? target[name] : undefined;
    },
  });
  return { env: proxy, reads };
}

async function run(
  dir: string,
  handler: Handler,
  options: { repo?: string; apiUrl?: string; out?: string | null; plain?: true } = {},
  env: CorrectFetchContext["env"] = { PATH: process.env.PATH, GITHUB_TOKEN: TOKEN },
) {
  const seen: Seen[] = [];
  const fetch: FetchFn = (url, init) => {
    const text = typeof init.body === "string" ? init.body : "{}";
    const body = JSON.parse(text) as Omit<Seen, "url">;
    seen.push({ url, ...body });
    return Promise.resolve(handler({ url, ...body }));
  };
  const out: string[] = [];
  const err: string[] = [];
  const context = {
    cwd: dir,
    env,
    fetch,
    now: () => new Date(NOW),
    log: (line: string) => out.push(line),
    error: (line: string) => err.push(line),
  };
  const { repo: asked, out: file = OUT, apiUrl = "https://api.github.com" } = options;
  const all: CorrectFetchOptions = {
    since: "2026-11-01",
    apiUrl,
    ...(asked === undefined ? {} : { repo: asked }),
    ...(file === null ? {} : { out: file }),
  };
  const code = await (options.plain
    ? runCorrectFetch(all, context)
    : runContextCapture(all, context));
  return { code, out, err, seen };
}

const cache = (dir: string) =>
  existsSync(join(dir, CACHE)) ? readdirSync(join(dir, CACHE)).sort() : [];

describe("capture consent", () => {
  it("a default fetch under an active model asks for no text and writes the exact schema-1 snapshot", async () => {
    const dir = repo({ main: { ...POLICY, decisionModel: HOSTED } });
    const metadata: Handler = ({ query, variables }) => {
      if (isThreads(query)) return json(JSON.parse(fixture("threads-8-page-2.json")));
      const page = variables.cursor === null ? "graphql-page-1.json" : "graphql-page-2.json";
      return json(JSON.parse(fixture(page)));
    };
    const { env, reads } = watched({ GITHUB_TOKEN: TOKEN, TYPESAFE_API_KEY: KEY });
    const result = await run(dir, metadata, { plain: true, out: null }, env);
    expect(result.err).toEqual([]);
    expect(result.out).toEqual([
      `fetched 3 pull requests (2 reviews, 4 review threads) of acme/widgets since 2026-11-01: ${DEFAULT}`,
      "3 API calls",
    ]);
    const expected = JSON.parse(fixture("expected-snapshot.json")) as object;
    const snapshot = parseCorrectionSnapshot({ ...expected, fetchedAt: NOW });
    expect(readFileSync(join(dir, DEFAULT), "utf8")).toBe(serializeCorrectionSnapshot(snapshot));
    expect(result.seen.map((s) => s.query)).toEqual([
      CORRECTION_PULLS_QUERY,
      CORRECTION_THREADS_QUERY,
      CORRECTION_PULLS_QUERY,
    ]);
    for (const { query } of result.seen) expect(query).not.toMatch(/\b(body\w*|diffHunk|title)\b/);
    expect(reads.has("TYPESAFE_API_KEY")).toBe(false);
  });

  const base = "correct fetch: --with-review-context refused:";
  const ON_MAIN = "on refs/remotes/origin/main";
  const OPT_IN =
    "opt in on main: a reviewed change to .aletha/policy.json that names a decisionModel and lists the file in protectedPaths";
  const NO_MODEL = `no decisionModel in .aletha/policy.json ${ON_MAIN}`;
  const env = { PATH: process.env.PATH, GITHUB_TOKEN: TOKEN, TYPESAFE_API_KEY: KEY };
  const ordinary = "capture from an ordinary shell";
  /** `[setup, options, extra env, reason, fix]` of each refusal. */
  type Refusal = [RepoOptions, { repo?: string; apiUrl?: string }, object, string, string];
  const refusals: Record<string, Refusal> = {
    "absent opt-in": [{ main: POLICY }, {}, {}, NO_MODEL, OPT_IN],
    "branch-only opt-in": [
      { main: POLICY, branch: { ...POLICY, decisionModel: HOSTED } },
      {},
      {},
      NO_MODEL,
      OPT_IN,
    ],
    "changed destination": [
      { main: { ...POLICY, decisionModel: HOSTED }, branch: WITH_LOCAL },
      {},
      {},
      `the work tree's decisionModel differs from the one ${ON_MAIN}`,
      "capture with the policy main has: git restore --source refs/remotes/origin/main .aletha/policy.json",
    ],
    "a local main without the opt-in": [
      { local: POLICY },
      {},
      {},
      `the decisionModel committed on refs/heads/main differs from the one ${ON_MAIN}`,
      "bring main up to date with origin/main, whose history collect reads, then capture again",
    ],
    "an invalid work-tree policy": [
      { tree: "{" },
      {},
      {},
      "the work tree's .aletha/policy.json is not valid",
      "check it from the work tree root: aletha policy check .aletha/policy.json",
    ],
    "wrong repository by --repo": [
      {},
      { repo: "acme/gadgets" },
      {},
      "--repo is not the repository of the policy's board.repo",
      "leave out --repo: a capture is always of the policy's own repository",
    ],
    "wrong repository by origin": [
      { origin: "https://github.com/acme/gadgets.git" },
      {},
      {},
      "the origin remote is not the GitHub repository of the policy's board.repo",
      "capture in a clone of that repository",
    ],
    "another API host": [
      {},
      { apiUrl: "https://ghe.example/api/v3" },
      {},
      "--api-url is not the GitHub API of the origin remote",
      "leave out --api-url: a capture asks https://api.github.com (a loopback stub only for tests)",
    ],
    "missing hosted access": [
      { main: { ...POLICY, decisionModel: HOSTED } },
      {},
      { TYPESAFE_API_KEY: "" },
      "decision model: no access",
      "check access with aletha decide doctor",
    ],
    "local task mode by tracker": [
      { main: { ...WITH_LOCAL, board: undefined, tracker: { adapter: "local" } } },
      {},
      {},
      'local task mode: tracker.adapter is "local" on main',
      OPT_IN,
    ],
    "local task mode without a work-tree policy": [
      { branch: null },
      {},
      {},
      "local task mode: the work tree has no .aletha/policy.json",
      "capture only in a tracked setup whose policy is committed on main",
    ],
    "unprotected policy": [
      { main: { ...WITH_LOCAL, protectedPaths: ["src/**"] } },
      {},
      {},
      `.aletha/policy.json is not in protectedPaths ${ON_MAIN}`,
      OPT_IN,
    ],
    "gate marker": [
      {},
      {},
      { ALETHA_GATE_ROOT: "/x" },
      "inside the gate",
      `${ordinary}, never from a gate check`,
    ],
    "proof marker": [
      {},
      {},
      { ALETHA_EVIDENCE_RUN: "1" },
      "inside a proof run",
      `${ordinary}, never from a proof`,
    ],
    "CI marker": [{}, {}, { CI: "1" }, "in CI", `${ordinary} on your machine, never in CI`],
  };
  it.each(Object.entries(refusals))("refuses %s before any request", async (_name, row) => {
    const [setup, options, extra, reason, fix] = row;
    const dir = repo(setup);
    const result = await run(dir, contextPages, options, { ...env, ...extra });
    expect(result.err).toEqual([`${base} ${reason}; nothing requested`, `fix: ${fix}`]);
    expect(result).toMatchObject({ code: 1, out: [], seen: [] });
    expect(cache(dir)).toEqual([]);
  });

  it("refuses without origin/main and captures a hosted model only with the caller's key", async () => {
    const dir = repo({ main: { ...POLICY, decisionModel: HOSTED } });
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    const none = await run(dir, contextPages, {}, env);
    expect(none.err[0]).toBe(`${base} no refs/remotes/origin/main; nothing requested`);
    expect(none.seen).toEqual([]);
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    const hosted = await run(dir, contextPages, {}, env);
    expect(hosted.err).toEqual([]);
    expect(hosted.code).toBe(0);
  });

  it("a local provider captures without looking up a hosted key", async () => {
    const dir = repo();
    const { env: watchedEnv, reads } = watched({ GITHUB_TOKEN: TOKEN, TYPESAFE_API_KEY: KEY });
    const result = await run(dir, contextPages, {}, watchedEnv);
    expect(result.code).toBe(0);
    expect(reads.has("TYPESAFE_API_KEY")).toBe(false);
    expect(result.seen.every((s) => s.url.href === "https://api.github.com/graphql")).toBe(true);
  });
});

interface Envelope {
  schema: number;
  snapshot: { since: string; pulls: { number: number }[] };
  contexts: { pull: number; source: string; body: string; diffHunk: string }[];
}
/** The contexts the fixture's pages give, in snapshot order: #10's, then #12's two. */
const CONTEXTS = PAGES["expected-contexts"] as Envelope["contexts"];
const envelope = (dir: string, out = OUT) =>
  JSON.parse(readFileSync(join(dir, out), "utf8")) as Envelope;
const ownerOnly = (path: string) => statSync(path).mode & 0o777;

const BIN = join(ROOT, "packages/cli/src/bin.ts");
const NO_NETWORK = "data:text/javascript,globalThis.fetch=()=>process.exit(97)";

/** `correct collect --github <file>` in a child whose every `fetch` ends it with exit 97. */
function collect(dir: string, file: string, queue: string) {
  const args = ["--import", NO_NETWORK, BIN, "correct", "collect", "--since", "2026-11-01"];
  const result = spawnSync(process.execPath, [...args, "--github", file, "--file", queue], {
    cwd: dir,
    env: { ...GIT_ENV, ALETHA_HOME: join(HOME, "aletha") },
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("private context pages", () => {
  it("captures each human start with its hunk across two pages into a new owner-only file", async () => {
    const dir = repo();
    write(dir, DEFAULT, "metadata, untouched\n");
    const result = await run(dir, contextPages);
    expect(result.err).toEqual([]);
    expect(result.out).toEqual([
      `fetched 3 pull requests (1 reviews, 8 review threads) with 3 review contexts of acme/widgets since 2026-11-01: ${OUT}`,
      `${OUT} is private (owner-only, git-ignored) and holds review text: remove it once screened: rm ${OUT}`,
      "3 API calls",
    ]);
    expect(result.seen.map((s) => [s.query, s.variables])).toEqual([
      [CORRECTION_CONTEXT_PULLS_QUERY, { owner: "acme", name: "widgets", cursor: null }],
      [
        CORRECTION_CONTEXT_THREADS_QUERY,
        { owner: "acme", name: "widgets", number: 12, cursor: "Y3R4LXRocmVhZHMtMTI" },
      ],
      [
        CORRECTION_CONTEXT_PULLS_QUERY,
        { owner: "acme", name: "widgets", cursor: "Y3R4LXBhZ2UtMg" },
      ],
    ]);
    const text = readFileSync(join(dir, OUT), "utf8");
    expect(text).not.toMatch(/EXCLUDED|synthetic-/);
    const captured = envelope(dir);
    expect(captured.schema).toBe(2);
    expect(captured.contexts).toEqual(CONTEXTS);
    expect(captured.snapshot.pulls.map((p) => p.number)).toEqual([10, 11, 12]);
    expect(ownerOnly(join(dir, OUT))).toBe(0o600);
    expect(readFileSync(join(dir, DEFAULT), "utf8")).toBe("metadata, untouched\n");
    expect(cache(dir)).toEqual(["github.json", "review-context.json"]);
  });

  it("collect reads the envelope as metadata only: the entries and output of its schema-1 snapshot, no network", async () => {
    const dir = repo();
    expect((await run(dir, contextPages)).code).toBe(0);
    const { snapshot } = envelope(dir);
    write(dir, "plain.json", serializeCorrectionSnapshot(parseCorrectionSnapshot(snapshot)));
    const plain = collect(dir, "plain.json", "plain.jsonl");
    const captured = collect(dir, OUT, "captured.jsonl");
    expect(plain.code).toBe(0);
    expect(captured).toEqual({
      ...plain,
      stdout: plain.stdout.replace("plain.jsonl", "captured.jsonl"),
    });
    const queue = readFileSync(join(dir, "captured.jsonl"), "utf8");
    expect(queue).toBe(readFileSync(join(dir, "plain.jsonl"), "utf8"));
    expect(queue.trim().split("\n")).toHaveLength(6);
    expect(captured.stdout + queue).not.toMatch(/CONTEXT-|EXCLUDED|@@/);
  });

  it("a rate limit after a whole page writes only its complete days and their contexts", async () => {
    const dir = repo();
    const result = await run(dir, (request) =>
      request.variables.cursor === "Y3R4LXBhZ2UtMg"
        ? json({ message: "slow down" }, 429, { "retry-after": "60" })
        : contextPages(request),
    );
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      "correct fetch: POST /graphql: 429 rate limit reached after 3 API calls; it resets at 2026-11-23T12:01:00.000Z; not retried",
      `correct fetch: wrote ${OUT} for pull requests updated from 2026-11-16 to 2026-11-23 only (1 pull requests (1 reviews, 4 review threads) with 2 review contexts); run the same command again with a new --out after 2026-11-23T12:01:00.000Z for the range from 2026-11-01`,
      `correct fetch: ${OUT} is private (owner-only, git-ignored) and holds review text: remove it once screened: rm ${OUT}`,
    ]);
    const captured = envelope(dir);
    expect(captured.snapshot.since).toBe("2026-11-16");
    expect(captured.contexts).toEqual(CONTEXTS.slice(1));
    expect(ownerOnly(join(dir, OUT))).toBe(0o600);
    const first = await run(repo(), () => json({ message: "x" }, 429, { "retry-after": "60" }));
    expect(first.err[1]).toBe(
      `correct fetch: nothing written: no whole day was complete; ${OUT} was not made; run the same command again with a new --out after 2026-11-23T12:01:00.000Z`,
    );
  });
});

describe("refuse unsafe context output", () => {
  const fix = `fix: name a new file under ${CACHE}/ other than github.json, e.g. --out ${CACHE}/review-context.json`;
  it.each<[string, RepoOptions, string | null, (dir: string) => void, string]>([
    [
      "an omitted output",
      {},
      null,
      () => undefined,
      `--with-review-context needs --out <a new file under ${CACHE}/>`,
    ],
    [
      "the default path",
      {},
      DEFAULT,
      () => undefined,
      `--out ${DEFAULT} is the metadata snapshot's default path`,
    ],
    ["a non-ignored file", { ignore: "" }, OUT, () => undefined, `--out ${OUT} is not git-ignored`],
    [
      "a tracked file",
      { tracked: `${CACHE}/kept.json` },
      `${CACHE}/kept.json`,
      () => undefined,
      `--out ${CACHE}/kept.json is tracked by git`,
    ],
    [
      "a path outside the cache",
      {},
      "elsewhere.json",
      () => undefined,
      `--out elsewhere.json is not under ${CACHE}/ of the repository`,
    ],
    [
      "a traversal",
      {},
      `${CACHE}/../corrections/x.json`,
      () => undefined,
      `--out ${CACHE}/../corrections/x.json has a .. segment`,
    ],
    [
      "a link in a parent",
      {},
      OUT,
      (dir) => {
        mkdirSync(join(dir, "real"));
        mkdirSync(join(dir, ".aletha/.cache"), { recursive: true });
        symlinkSync(join(dir, "real"), join(dir, CACHE));
      },
      `--out ${OUT} has a symbolic link in its path (corrections)`,
    ],
    [
      "a final symlink",
      {},
      OUT,
      (dir) => {
        mkdirSync(join(dir, CACHE), { recursive: true });
        symlinkSync(join(dir, "src/app.txt"), join(dir, OUT));
      },
      `--out ${OUT} is a symbolic link`,
    ],
    [
      "an existing file",
      {},
      OUT,
      (dir) => {
        write(dir, OUT, "earlier\n");
      },
      `--out ${OUT} exists; a capture never replaces a file`,
    ],
  ])("refuses %s before any request", async (_name, setup, out, prepare, first) => {
    const dir = repo(setup);
    prepare(dir);
    const before = cache(dir);
    const result = await run(dir, contextPages, { out });
    expect(result).toMatchObject({ code: 1, out: [], seen: [] });
    expect(result.err[0]).toBe(`correct fetch: ${first}; nothing requested`);
    if (out !== null) expect(result.err[1]).toBe(fix);
    expect(cache(dir)).toEqual(before);
    expect(readFileSync(join(dir, "src/app.txt"), "utf8")).toBe("a\n");
  });

  it("refuses a failed write without residue or disclosure", async () => {
    const dir = repo();
    mkdirSync(join(dir, CACHE), { recursive: true });
    chmodSync(join(dir, CACHE), 0o500);
    const result = await run(dir, contextPages);
    chmodSync(join(dir, CACHE), 0o700);
    expect(result.code).toBe(1);
    expect(result.seen).toHaveLength(3);
    expect(result.err).toEqual([`correct fetch: cannot write ${OUT}: EACCES; nothing written`]);
    expect(cache(dir)).toEqual([]);
  });

  it("refuses a folder swapped for a link during the fetch and writes nothing through it", async () => {
    const dir = repo();
    mkdirSync(join(dir, CACHE), { recursive: true });
    const result = await run(dir, (request) => {
      if (request.variables.cursor === "Y3R4LXBhZ2UtMg") {
        rmSync(join(dir, CACHE), { recursive: true });
        symlinkSync(join(dir, "src"), join(dir, CACHE));
      }
      return contextPages(request);
    });
    expect(result.err).toEqual([
      `correct fetch: the folder of ${OUT} changed while fetching; nothing written`,
    ]);
    expect(readdirSync(join(dir, "src"))).toEqual(["app.txt"]);
  });

  it.each([
    ["a GraphQL error", json({ errors: [{ message: "MARKER-7 echoes CONTEXT-ONE" }] }), []],
    ["an HTTP error", json({ message: "MARKER-7 echoes CONTEXT-ONE" }, 502), []],
    ["a 401", json({ message: "MARKER-7 Bad credentials" }, 401), [ACCESS]],
  ])("withholds the message of %s", async (_name, reply, access) => {
    const dir = repo();
    const result = await run(dir, (request) =>
      isThreads(request.query) ? reply : contextPages(request),
    );
    expect(result.err).toEqual([
      "correct fetch: a GitHub request of the private capture failed; its message is withheld, as it may quote review text; nothing written",
      ...access,
      "fix: see GitHub's message with a metadata fetch, which asks for no text: aletha correct fetch --since 2026-11-01 --out <another file>",
    ]);
    expect(result.err.join("\n")).not.toContain("MARKER-7");
    expect(cache(dir)).toEqual([]);
  });

  it("a malformed envelope never reveals the injected marker", async () => {
    const dir = repo();
    expect((await run(dir, contextPages)).code).toBe(0);
    const good = envelope(dir);
    const marker = "MARKER-9 private text";
    const colon = `note: ${marker}`;
    const cases = {
      "key.json": { ...good, contexts: [{ ...good.contexts[0], [marker]: marker }] },
      "colon.json": { ...good, [colon]: 1, contexts: [{ ...good.contexts[0], [colon]: 1 }] },
      "dangling.json": {
        ...good,
        contexts: [{ ...good.contexts[0], source: marker, body: marker }],
      },
      "blank.json": { ...good, contexts: [{ ...good.contexts[0], diffHunk: " ", body: marker }] },
    };
    for (const [file, value] of Object.entries(cases)) write(dir, file, JSON.stringify(value));
    write(dir, "broken.json", `{"schema": 2, "contexts": [{"body": "${marker}" ]}`);
    for (const file of [...Object.keys(cases), "broken.json"]) {
      const result = collect(dir, file, "q.jsonl");
      expect(result.code, file).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr, file).toMatch(
        /^correct collect: --github \S+ is not (?:a valid snapshot|JSON)/,
      );
      expect(result.stderr, file).not.toContain("MARKER-9");
    }
    expect(existsSync(join(dir, "q.jsonl"))).toBe(false);
  });
});
