import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { format } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localFolder } from "../local/index.ts";
import { initScratchGit, metricsHistory, runCli } from "../testing/index.ts";
import { runCorrectSuggest } from "./suggest.ts";
import type { SuggestOptions } from "./suggest.ts";

/** Tests that start the real CLI as a child process, some of them several times. */
const SLOW = { timeout: 60_000 };
const SRC = join(import.meta.dirname, "..");
const BASE = JSON.parse(
  readFileSync(join(SRC, "../../../fixtures/decide/doctor-policy.json"), "utf8"),
) as object;
const QUEUE = ".aletha/corrections.jsonl";
const QUESTIONS = ["forward", "forwardFits", "reverse", "reverseFits"];
const NOTE = "Shipped the fix without a proof run; private-note-marker.";
const ME = "class:missing-evidence";
const WL = "class:wrong-layer";
const USAGE = { model: "kev-1.0", inputTokens: 4211 };
const LOCAL = { provider: "local", model: "kev-latest", baseUrl: "http://127.0.0.1:8009" };
const PENDING = ".aletha/.cache/usage/pending";
const PRIVATE =
  /marker|127\.0\.0\.1|https?:|systemone|forward|reverse|missing-evidence|wrong-layer/i;
const OFF = { code: 0, out: "skipped: not configured\n", err: "" };
const NO_FIT = { exitCode: 0, usage: undefined, out: "no class fits\n", err: "" };
const REFUSED = { exitCode: 1, usage: undefined, out: "" };
const BAD_QUEUE =
  "correct suggest: .aletha/corrections.jsonl is unreadable or invalid; nothing sent\nfix: run aletha correct check (with the same --file, if any) and correct each line it names\n";

function row(name: string, note: string): string {
  const source = `https://example.invalid/private-source-marker/${name}`;
  return `${JSON.stringify({ date: "2026-11-03", class: name, source, note, rule: null })}\n`;
}
const ROWS =
  row("missing-evidence", "Shipped with no proof; private-queue-marker.") +
  row("wrong-layer", "IO in the pure core.") +
  row("unclassified", "revert: private-reserved-marker");

function records(model: string): string {
  return ["forward = missing-evidence", "forwardFits = yes"]
    .concat(["reverse = missing-evidence", "reverseFits = yes"])
    .map((decision) => `decision: ${decision} (model: ${model})\n`)
    .join("");
}

const scratch = new Set<string>();
const servers = new Set<Server>();

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const server of servers) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  servers.clear();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  scratch.clear();
});

/** A fresh repository, its subdirectory and its local folder under a home of their own. */
function repository(branch = "main") {
  const home = mkdtempSync(join(tmpdir(), "aletha-suggest-"));
  scratch.add(home);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    ALETHA_HOME: join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const tree = join(home, "repo");
  const cwd = join(tree, "nested");
  mkdirSync(cwd, { recursive: true });
  initScratchGit({ cwd: tree, env, branch, quiet: true });
  return { home, tree, cwd, env, folder: localFolder(tree, { env }) };
}

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function policy(root: string, decisionModel?: unknown): void {
  write(join(root, ".aletha/policy.json"), JSON.stringify({ ...BASE, decisionModel }));
}

/** Every file under `home` but git's own. */
function files(home: string): string[] {
  const all = readdirSync(home, { recursive: true, encoding: "utf8" });
  return all.filter((path) => !path.includes(".git")).sort();
}

interface Wire {
  readonly model: string;
  readonly state: string;
  readonly questions: Record<string, { readonly criteria: Record<string, string> }>;
}

function options(asked: Wire, order: "forward" | "reverse"): string[] {
  return Object.keys(asked.questions[order]?.criteria ?? {});
}

interface Shape {
  /** The option both orders select; default: the first one offered. */
  readonly forward?: string;
  readonly reverse?: string;
  readonly reverseFits?: number;
  readonly model?: string;
}

/** Low confidence even at 0.94 and exactly 0.7, except for the confident disagreement. */
function reply(asked: Wire, shape: Shape = {}) {
  const forward = shape.forward ?? options(asked, "forward")[0] ?? "";
  function choice(order: "forward" | "reverse", selected: string, p: number) {
    const probabilities = options(asked, order).map((name) => [name, name === selected ? p : 0]);
    return {
      type: "choice",
      choice: selected,
      confidence: shape.reverse ? 0.95 : 0.2,
      probabilities: Object.fromEntries(probabilities) as Record<string, number>,
    };
  }
  return {
    model: shape.model ?? USAGE.model,
    answers: {
      forward: choice("forward", forward, 0.94),
      forwardFits: { type: "noul", noul: 0.9 },
      reverse: choice("reverse", shape.reverse ?? forward, shape.reverse ? 0.9 : 0.7),
      reverseFits: { type: "noul", noul: shape.reverseFits ?? 0.8 },
    },
    usage: { input_tokens: USAGE.inputTokens, output_tokens: 8 },
  };
}

interface Seen {
  readonly call: string;
  readonly auth: string | undefined;
  body: string;
}

/** What a request names: the policy's model and the queue's classes. */
function sent({ body }: Seen) {
  const asked = JSON.parse(body) as Wire;
  return { model: asked.model, classes: options(asked, "forward") };
}

/** A System One stub on loopback, on a port the OS picks; closed after the test. */
async function provider(shape: Shape = {}) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const request: Seen = {
      call: `${req.method ?? ""} ${req.url ?? ""}`,
      auth: req.headers.authorization,
      body: "",
    };
    seen.push(request);
    req.setEncoding("utf8").on("data", (chunk: string) => {
      request.body += chunk;
    });
    req.on("end", () => {
      res.end(JSON.stringify(reply(JSON.parse(request.body) as Wire, shape)));
    });
  });
  servers.add(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  const baseUrl = `http://127.0.0.1:${String(address.port)}`;
  return { seen, local: (model = "kev-latest") => ({ provider: "local", model, baseUrl }) };
}

/** The real CLI as a child process, so the stub in this process can answer it. */
async function node(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const child = spawn(process.execPath, args, { cwd, env });
  const streams = [text(child.stdout), text(child.stderr)] as const;
  const [out, err] = await Promise.all([...streams, once(child, "close")]);
  return { code: child.exitCode, out, err };
}

function correct(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  return node(cwd, env, join(SRC, "bin.ts"), "correct", ...args);
}

/** The action in this process: its outcome, with every `fetch` replaced when a test stubs it. */
async function inProcess(cwd: string, env: NodeJS.ProcessEnv, options: SuggestOptions) {
  let out = "";
  let err = "";
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    out += `${format(...args)}\n`;
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    err += `${format(...args)}\n`;
  });
  const before = { cwd: process.cwd(), env: process.env };
  try {
    process.chdir(cwd);
    process.env = env;
    return { ...(await runCorrectSuggest(options)), out, err };
  } finally {
    process.env = before.env;
    process.chdir(before.cwd);
  }
}

/** Every fetch of this process, before the client can reach a socket. */
function trapFetch() {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("unexpected fetch"));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

/** A repository whose policy names a local provider that no request can reach. */
function trapped() {
  const repo = repository();
  policy(repo.tree, LOCAL);
  return { ...repo, fetcher: trapFetch() };
}

/** Commit the policy, queue and bundle so a write outside the private handoff is visible. */
function ticket(model: unknown, queue = ROWS, branch = "feature/7-suggest") {
  const repo = repository(branch);
  const { tree, env } = repo;
  policy(tree, model);
  write(join(tree, QUEUE), queue);
  write(join(tree, ".gitignore"), ".aletha/.cache/\n");
  const bundle = metricsHistory().bundle(7, {}, ["review.json"]);
  for (const [path, content] of Object.entries(bundle)) write(join(tree, path), content);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: tree, env, encoding: "utf8" });
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");
  function clean() {
    expect(git("status", "--porcelain")).toBe("");
  }
  return { ...repo, clean };
}

/** Verify both complete lines and the exact allowlist before comparing with the import. */
function staged(tree: string, unknown = false) {
  const root = join(tree, PENDING);
  const bindings = readdirSync(root);
  expect(bindings).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)]);
  const [binding = ""] = bindings;
  return readdirSync(join(root, binding)).map((file) => {
    const raw = readFileSync(join(root, binding, file), "utf8");
    expect(raw).not.toMatch(PRIVATE);
    const [head, line = "", ...rest] = raw.split("\n");
    expect([head, ...rest]).toEqual([JSON.stringify({ binding, usage: "commit" }), ""]);
    const { callId, at } = JSON.parse(line) as { callId: string; at: string };
    expect(file).toBe(`${callId}.json`);
    expect(callId).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    expect(at).toBe(new Date(at).toISOString());
    const usage = unknown
      ? { measurement: "unknown" }
      : { measurement: "measured", model: USAGE.model, input: USAGE.inputTokens, output: 8 };
    const call = { schema: 2, callId, issue: 7, at, provider: "local", ...usage };
    expect(JSON.parse(line)).toEqual(call);
    return line;
  });
}

describe("suggest opt-in and roots", () => {
  it("skips without a policy, before the queue is read", SLOW, async () => {
    const { tree, cwd, env } = repository();
    write(join(tree, QUEUE), "private-queue-marker\nnot JSON");
    expect(await correct(cwd, env, "suggest", "--note", NOTE)).toEqual(OFF);
  });

  it(
    "skips when the work tree's policy omits the provider its local folder names",
    SLOW,
    async () => {
      const { tree, cwd, env, folder } = repository();
      const { seen, local } = await provider();
      policy(folder, local());
      write(join(folder, QUEUE), ROWS);
      policy(tree);
      write(join(tree, QUEUE), "private-queue-marker\nnot JSON");
      expect(await correct(cwd, env, "suggest", "--note", NOTE)).toEqual(OFF);
      expect(seen).toEqual([]);
    },
  );

  it(
    "takes the work tree's policy and queue over the local folder's, from a subdirectory",
    SLOW,
    async () => {
      const { tree, cwd, env, folder } = repository();
      const tracked = await provider();
      const competing = await provider();
      policy(tree, tracked.local("tree-alias"));
      write(join(tree, QUEUE), row("tree-class", "In the work tree."));
      policy(folder, competing.local("folder-alias"));
      write(join(folder, QUEUE), row("folder-class", "In the local folder."));
      const result = await correct(cwd, env, "suggest", "--note", NOTE);
      expect(result).toMatchObject({ code: 0, out: "tree-class p=0.7\n" });
      expect(tracked.seen.map(sent)).toEqual([
        { model: "tree-alias", classes: ["class:tree-class"] },
      ]);
      expect(competing.seen).toEqual([]);
    },
  );

  it(
    "works from the local folder alone and leaves the work tree without Aletha files",
    SLOW,
    async () => {
      const { tree, cwd, env, folder } = repository();
      const { seen, local } = await provider();
      policy(folder, local("folder-alias"));
      write(join(folder, QUEUE), row("folder-class", "In the local folder."));
      const result = await correct(cwd, env, "suggest", "--note", NOTE);
      expect(result).toMatchObject({ code: 0, out: "folder-class p=0.7\n" });
      expect(seen.map(sent)).toEqual([{ model: "folder-alias", classes: ["class:folder-class"] }]);
      expect(existsSync(join(tree, ".aletha"))).toBe(false);
    },
  );

  it("lets a relative --file change the queue, never the policy", SLOW, async () => {
    const { home, tree, cwd, env } = repository();
    const tracked = await provider();
    const beside = await provider();
    policy(tree, tracked.local("tree-alias"));
    write(join(tree, QUEUE), row("tree-class", "In the work tree."));
    policy(join(home, "elsewhere"), beside.local("beside-alias"));
    write(join(home, "elsewhere", QUEUE), row("other-class", "Beside another policy."));
    const file = join("../../elsewhere", QUEUE);
    const result = await correct(cwd, env, "suggest", "--note", NOTE, "--file", file);
    expect(result).toMatchObject({ code: 0, out: "other-class p=0.7\n" });
    expect(tracked.seen.map(sent)).toEqual([
      { model: "tree-alias", classes: ["class:other-class"] },
    ]);
    expect(beside.seen).toEqual([]);
  });
});

describe("suggest before dispatch", () => {
  it.each([
    ["a missing note", [], "error: required option '--note <note>' not specified\n"],
    [
      "a blank note",
      ["--note", " \t\n"],
      'correct suggest: --note is blank; nothing sent\nfix: describe the mistake: --note "<one sentence>"\n',
    ],
    [
      "an unquoted note without repeating its words",
      ["--note", "Shipped", "private-note-marker", "unproven"],
      'correct suggest: 2 unexpected argument(s); nothing sent\nfix: quote the note as one argument: --note "<one sentence>"\n',
    ],
  ])("refuses %s", SLOW, async (_name, args, err) => {
    const { tree, cwd, env } = repository();
    const { seen, local } = await provider();
    policy(tree, local());
    write(join(tree, QUEUE), ROWS);
    expect(await correct(cwd, env, "suggest", ...args)).toEqual({ code: 1, out: "", err });
    expect(seen).toEqual([]);
  });

  it("refuses an invalid policy above a valid local one", async () => {
    const { tree, cwd, env, folder, fetcher } = trapped();
    policy(folder, LOCAL);
    write(join(folder, QUEUE), ROWS);
    write(join(tree, ".aletha/policy.json"), "private-policy-marker {");
    write(join(tree, QUEUE), ROWS);
    expect(await inProcess(cwd, env, { note: NOTE })).toEqual({
      ...REFUSED,
      err: "correct suggest: invalid policy; nothing sent\nfix: run aletha policy check .aletha/policy.json from the work tree root\n",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["malformed JSONL beside a valid row", `${ROWS}private-queue-marker`],
    ["an invalid class", row("Missing Evidence", "private-queue-marker")],
  ])("refuses %s without quoting the queue", async (_name, queue) => {
    const { tree, cwd, env, fetcher } = trapped();
    write(join(tree, QUEUE), queue);
    const result = await inProcess(cwd, env, { note: NOTE });
    expect(result).toEqual({ ...REFUSED, err: BAD_QUEUE });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing queue", undefined],
    ["an empty queue", ""],
    ["a queue of reserved classes only", row("unclassified", "x") + row("dismissed", "y")],
  ])("finds no class in %s, without a request or a new file", async (_name, queue) => {
    const { home, tree, cwd, env, fetcher } = trapped();
    if (queue !== undefined) write(join(tree, QUEUE), queue);
    const before = files(home);
    expect(await inProcess(cwd, env, { note: NOTE })).toEqual(NO_FIT);
    expect(fetcher).not.toHaveBeenCalled();
    expect(files(home)).toEqual(before);
  });
});

describe("suggest result and usage", () => {
  it(
    "prints the consensus of a local alias answered by another model, and its decisions",
    SLOW,
    async () => {
      const { tree, cwd, env } = repository();
      const { seen, local } = await provider();
      policy(tree, local());
      write(join(tree, QUEUE), ROWS);
      expect(await correct(cwd, env, "suggest", "--note", NOTE)).toEqual({
        code: 0,
        out: "missing-evidence p=0.7\n",
        err: records("kev-1.0"),
      });
      expect(seen.map(({ call, auth }) => ({ call, auth }))).toEqual([
        { call: "POST /v1/systemone", auth: undefined },
      ]);
      const body = seen[0]?.body ?? "";
      const asked = JSON.parse(body) as Wire;
      expect(asked).toMatchObject({ model: "kev-latest", state: JSON.stringify({ note: NOTE }) });
      expect(Object.keys(asked)).toEqual(["model", "state", "questions"]);
      expect(Object.keys(asked.questions)).toEqual(QUESTIONS);
      expect(options(asked, "forward")).toEqual([ME, WL]);
      expect(options(asked, "reverse")).toEqual([WL, ME]);
      for (const hidden of [
        "private-source-marker",
        "private-reserved-marker",
        "2026-11-03",
        QUEUE,
      ]) {
        expect(body).not.toContain(hidden);
      }
      expect(readFileSync(join(tree, QUEUE), "utf8")).toBe(ROWS);
    },
  );
});

describe("suggest usage by dispatch: suggest result and usage", () => {
  it.each([
    ["agreement", {}, "missing-evidence p=0.7\n", records("kev-1.0")],
    ["a companion at the cutoff", { reverseFits: 0.7 }, "no class fits\n", ""],
    ["a confident disagreement", { reverse: WL }, "no class fits\n", ""],
  ])("exposes the answering model and input count once for %s", async (_name, shape, out, err) => {
    const { seen, local } = await provider({ forward: ME, ...shape });
    const { tree, cwd, env, clean } = ticket(local());
    const result = await inProcess(cwd, env, { note: NOTE });
    expect(result).toEqual({ exitCode: 0, usage: USAGE, out, err });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.call).toBe("POST /v1/systemone");
    const asked = JSON.parse(seen[0]?.body ?? "") as Wire;
    expect(Object.keys(asked.questions)).toEqual(QUESTIONS);
    expect(result.out + result.err).not.toMatch(/private-|wrong-layer/);
    expect(readFileSync(join(tree, QUEUE), "utf8")).toBe(ROWS);
    clean();
    expect(staged(tree)).toHaveLength(1);
  });

  it("keeps both IDs of identical invocations across two imports", async () => {
    const { tree, cwd, env, clean } = ticket(LOCAL);
    const post = answerFetch();
    const first = await inProcess(cwd, env, { note: NOTE });
    const original = staged(tree);
    expect(original).toHaveLength(1);
    expect(post).toHaveBeenCalledOnce();
    expect(await inProcess(cwd, env, { note: NOTE })).toEqual(first);
    clean();
    const calls = staged(tree).sort();
    expect(calls).toHaveLength(2);
    expect(calls).toContain(original[0]);
    for (const attempt of [1, 2]) {
      const result = runCli(["usage", "record", "--allow-none"], { cwd, env });
      expect(result.status, `import ${String(attempt)}`).toBe(0);
      expect(result.output).not.toMatch(PRIVATE);
      const ledger = readFileSync(join(tree, ".aletha/evidence/7/usage.jsonl"), "utf8");
      expect(ledger.trimEnd().split("\n").sort()).toEqual(calls);
    }
    expect(post).toHaveBeenCalledTimes(2);
  });
});

function answerFetch(missing = false) {
  return trapFetch().mockImplementation(async (_url, init) => {
    const asked = JSON.parse(await new Response(init?.body).text()) as Wire;
    const { model, answers, usage } = reply(asked);
    return Response.json({ model, answers, usage: missing ? undefined : usage });
  });
}

describe("suggest accounting boundaries", () => {
  it.each([
    [undefined, ROWS, "skipped: not configured\n", ""],
    [{ provider: "typesafe", model: "jev-1.14.0" }, ROWS, "skipped: no access\n", ""],
    [LOCAL, row("dismissed", "private-marker"), NO_FIT.out, ""],
    [LOCAL, "private-invalid-marker", "", BAD_QUEUE],
  ])("suggest opt-in and roots: preflight %# never fetches", async (model, queue, out, err) => {
    const { tree, cwd, env, clean } = ticket(model, queue);
    const post = trapFetch();
    const result = await inProcess(cwd, env, { note: NOTE });
    expect(result).toEqual({ exitCode: err ? 1 : 0, usage: undefined, out, err });
    expect(post).not.toHaveBeenCalled();
    expect(existsSync(join(tree, PENDING))).toBe(false);
    clean();
  });

  it("a reply without usage skips safely but counts as unknown", async () => {
    const { tree, cwd, env, clean } = ticket(LOCAL);
    const post = answerFetch(true);
    const result = await inProcess(cwd, env, { note: NOTE });
    expect(result).toEqual({ ...NO_FIT, out: "skipped: invalid response\n" });
    expect(post).toHaveBeenCalledOnce();
    expect(staged(tree, true)).toHaveLength(1);
    clean();
  });

  it.each(["foreign queue", "off ticket", "write failure"])("%s: no redirect", async (mode) => {
    const work = ticket(LOCAL, "", mode === "off ticket" ? "main" : undefined);
    const other = ticket(LOCAL, ROWS, "feature/8-other");
    const file = join(other.tree, QUEUE);
    const path = join(work.tree, PENDING);
    const failed = mode === "write failure";
    if (failed) write(path, "private-error-marker");
    const post = answerFetch();
    const result = await inProcess(work.cwd, work.env, { note: `${NOTE} #8`, file });
    const err = (failed ? "correct suggest: usage not staged\n" : "") + records(USAGE.model);
    expect(result).toEqual({ exitCode: 0, usage: USAGE, out: "missing-evidence p=0.7\n", err });
    expect(post).toHaveBeenCalledOnce();
    expect(existsSync(join(other.tree, PENDING))).toBe(false);
    if (failed) expect(readFileSync(path, "utf8")).toBe("private-error-marker");
    else if (mode === "off ticket") expect(existsSync(path)).toBe(false);
    else expect(staged(work.tree)).toHaveLength(1);
    work.clean();
    other.clean();
  });
});

describe("suggest safe skips", () => {
  it.each([
    ["timeout", () => Promise.reject(new DOMException("private-marker", "TimeoutError"))],
    ["HTTP 503", () => new Response(`private-marker ${NOTE}`, { status: 503 })],
    ["invalid JSON", () => new Response("private-marker {")],
    [
      "invalid response",
      (asked: Wire) => {
        const { answers, ...rest } = reply(asked, { forward: ME });
        const { forward, forwardFits, reverseFits } = answers;
        return Response.json({ ...rest, answers: { forward, forwardFits, reverseFits } });
      },
    ],
  ])("turns %s into one sanitized skip line without advice or usage", async (reason, respond) => {
    const { tree, cwd, env, fetcher } = trapped();
    write(join(tree, QUEUE), ROWS);
    fetcher.mockImplementationOnce(async (_url, init) =>
      respond(JSON.parse(await new Response(init?.body).text()) as Wire),
    );
    const result = await inProcess(cwd, env, { note: NOTE });
    expect(result).toEqual({ ...NO_FIT, out: `skipped: ${reason}\n` });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("suggest accounting boundaries: suggest safe skips", () => {
  it.each([
    "kev\n1.0\r\u001b[2Kwrong-layer p=1\u2028",
    "private-note-marker",
    "http://127.0.0.1:8009/v1/systemone",
  ])("keeps control characters and echoes out of every line: model %j", async (model) => {
    const { tree, cwd, env, clean } = ticket(LOCAL);
    const fetcher = trapFetch();
    fetcher.mockImplementationOnce(async (_url, init) => {
      const asked = JSON.parse(await new Response(init?.body).text()) as Wire;
      return Response.json(reply(asked, { forward: ME, model }));
    });
    const note = `${NOTE}\nwrong-layer p=1\u001b[0m`;
    expect(await inProcess(cwd, env, { note })).toEqual({
      exitCode: 0,
      usage: { ...USAGE, model },
      out: "missing-evidence p=0.7\n",
      err: records("[redacted]"),
    });
    expect(staged(tree, true)).toHaveLength(1);
    clean();
  });
});

it(
  "suggest only on request: registration, help and the other commands stay offline",
  SLOW,
  async () => {
    const { tree, env } = repository();
    const { seen, local } = await provider({ forward: ME });
    policy(tree, local());
    write(join(tree, QUEUE), ROWS);
    const run = (...args: string[]) => correct(tree, env, ...args);
    const entry = JSON.stringify(pathToFileURL(join(SRC, "index.ts")).href);
    const load = `import { createProgram } from ${entry}; createProgram();`;
    const loaded = await node(tree, env, "--input-type=module", "-e", load);
    expect(loaded).toEqual({ code: 0, out: "", err: "" });
    const help = await run("suggest", "--help");
    expect(help.out.replace(/\s+/g, " ")).toContain("privately stages usage per request");
    expect(help.out.replace(/\s+/g, " ")).toContain(
      "A hosted provider receives the note and the shortlisted class names with their notes, nothing else; a local provider keeps them on loopback",
    );
    const fetchHelp = await run("fetch", "--help");
    expect(fetchHelp.out.replace(/\s+/g, " ")).toContain(
      "the only correct command that calls GitHub",
    );
    expect((await run("--help")).out).toContain("suggest");
    expect(await run("check")).toMatchObject({ code: 0, err: "" });
    expect(await run("report")).toMatchObject({ code: 0, err: "" });
    const add = (source: string, ...args: string[]) =>
      run("add", "--source", source, "--note", NOTE, ...args);
    const source = "https://example.invalid/acme/widgets/pull/1";
    expect(await add(source, "--class", "a-class")).toMatchObject({ code: 0, err: "" });
    const flag = await run("suggest", "--note", NOTE, "--endpoint", "http://127.0.0.1");
    expect(flag).toMatchObject({ code: 1, out: "" });
    expect(flag.err).toContain("unknown option '--endpoint'");
    expect(seen).toEqual([]);

    const advice = await run("suggest", "--note", NOTE);
    expect(advice).toEqual({ code: 0, out: "missing-evidence p=0.7\n", err: records("kev-1.0") });
    expect(seen).toHaveLength(1);
    const before = readFileSync(join(tree, QUEUE), "utf8");
    const other = "https://example.invalid/acme/widgets/pull/2";
    const unclassed = await add(other);
    expect(unclassed).toMatchObject({ code: 1, out: "" });
    expect(unclassed.err).toContain("required option '--class <class>' not specified");
    expect(readFileSync(join(tree, QUEUE), "utf8")).toBe(before);
    const chosen = await add(other, "--class", "wrong-layer");
    expect(chosen).toMatchObject({ code: 0, err: "" });
    const after = readFileSync(join(tree, QUEUE), "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(JSON.parse(after.slice(before.length))).toMatchObject({
      class: "wrong-layer",
      source: other,
    });
    expect(seen).toHaveLength(1);
  },
);
