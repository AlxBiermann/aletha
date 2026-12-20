import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { format } from "node:util";
import { parsePolicy } from "@aletha/core";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { createProgram } from "../index.ts";
import { localFolder } from "../local/index.ts";
import { initScratchGit, metricsHistory, runCli } from "../testing/index.ts";
import { decide, invocation } from "./index.ts";

// #1133: explicit CLI dispatches staged for the bound work ticket, imported only by `usage
// record`. Temp Git work trees and homes, scrubbed environments, a keyless loopback stub or an
// injected fetch; no provider, credential, DNS or sleep. Every marker is inert text.
const FIXTURES = join(import.meta.dirname, "../../../../fixtures");
const BASE: unknown = JSON.parse(readFileSync(join(FIXTURES, "decide/doctor-policy.json"), "utf8"));
const OMP = readFileSync(join(FIXTURES, "usage/omp-session.jsonl"), "utf8");
const BIN = join(import.meta.dirname, "../bin.ts");
const PREFIX = "work/";
const TICKET = "work/7-doctor-probe";
const UNRELATED = "work/8-unrelated";
const PENDING = ".aletha/.cache/usage/pending";
const CREATED = "2021-01-01T00:00:00Z";
const MODEL = "kev-1.0";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CALL = ["schema", "callId", "issue", "at", "provider", "measurement"];
const MEASURED = [...CALL, "model", "input", "output"];
const answered = { skyBlue: { type: "noul", noul: 0.9 } };
const reply = { model: MODEL, answers: answered, usage: { input_tokens: 9, output_tokens: 2 } };
const probe = {
  state: "The sky is blue.",
  questions: { skyBlue: { type: "noul", instructions: "Does the text say the sky is blue?" } },
} as const;
const { bundle } = metricsHistory();

// A refusal of the file system while the work context is read: off unless a test turns it on.
const refusal = vi.hoisted(() => ({ on: false }));
vi.mock(import("../usage/index.ts"), async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    bindAdvisoryUsage: (...args: Parameters<typeof real.bindAdvisoryUsage>) => {
      if (!refusal.on) return real.bindAdvisoryUsage(...args);
      throw Object.assign(new Error("private-error-marker"), { code: "EACCES" });
    },
  };
});

const scratch: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  refusal.on = false;
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  const identity = ["-c", "user.name=aletha-test", "-c", "user.email=aletha-test@example.invalid"];
  const run = spawnSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
}

const at = (env: NodeJS.ProcessEnv, date: string) => ({
  ...env,
  GIT_AUTHOR_DATE: date,
  GIT_COMMITTER_DATE: date,
});

/**
 * A work tree on ticket branch 7 (prefix `work/`), created at `CREATED`, next to ticket branch 8.
 * `policy` is merged into the fixture's; `local` keeps it in the repository's local folder only.
 */
function ticketRepo(policy: object = {}, inLocalFolder = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "aletha-accounting-")));
  scratch.push(home);
  const tree = join(home, "repo");
  const env = { PATH: process.env.PATH, HOME: home, ALETHA_HOME: join(home, "state") };
  mkdirSync(tree);
  initScratchGit({ cwd: tree, env, branch: "main", quiet: true });
  const state = inLocalFolder ? localFolder(tree, { env }) : tree;
  write(
    join(state, ".aletha/policy.json"),
    JSON.stringify({ ...(BASE as object), branchPrefix: PREFIX, ...policy }),
  );
  write(join(tree, ".gitignore"), ".aletha/.cache/\n");
  git(tree, env, "add", "-A");
  git(tree, at(env, CREATED), "commit", "-qm", "base");
  git(tree, at(env, CREATED), "branch", UNRELATED);
  git(tree, at(env, CREATED), "switch", "-qc", TICKET);
  return { home, tree, env, state };
}

/** Every staged file under `state`: its two lines, the second parsed. */
function staged(state: string) {
  const root = join(state, PENDING);
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((binding) =>
    readdirSync(join(root, binding)).map((name) => {
      const text = readFileSync(join(root, binding, name), "utf8");
      const [head = "", line = ""] = text.split("\n");
      const fields = (json: string) => JSON.parse(json) as Record<string, unknown>;
      return { name, text, head: fields(head), call: fields(line) };
    }),
  );
}

const record = (cwd: string, env: NodeJS.ProcessEnv) =>
  runCli(["usage", "record", "--allow-none"], { cwd, env });

const local = (baseUrl = "http://127.0.0.1:9") =>
  parsePolicy({
    ...(BASE as object),
    decisionModel: { provider: "local", model: "kev-latest", baseUrl },
  });

const stub = (body: unknown = reply) =>
  vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(body)));

/** The omp fixture as a session of `tree` that began now, its user prompt `prompt`. */
function ompSession(home: string, tree: string, prompt = "probe") {
  const [header = "", ...rest] = OMP.replace(
    '"text":"probe"',
    JSON.stringify({ text: prompt }).slice(1, -1),
  ).split("\n");
  const head = {
    ...(JSON.parse(header) as object),
    cwd: tree,
    timestamp: new Date().toISOString(),
  };
  write(
    join(home, ".omp/agent/sessions/-repo/s-omp.jsonl"),
    [JSON.stringify(head), ...rest].join("\n"),
  );
}

/** A keyless loopback System One stub answering every POST with `body`. */
async function serve(body: unknown) {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8").on("data", (chunk: string) => {
      text += chunk;
    });
    req.on("end", () => {
      requests.push(
        `${req.method ?? ""} ${req.url ?? ""} ${req.headers.authorization ?? "keyless"} ${text}`,
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    requests,
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

/** `aletha decide doctor` as its own process in `cwd`. */
async function doctorProcess(cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [BIN, "decide", "doctor"], { cwd, env });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    out += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    err += text;
  });
  await once(child, "close");
  return { code: child.exitCode, out, err };
}

describe("doctor to PR", () => {
  it("stages one measured probe, imports it once and reports one mixed total for PR 42", async () => {
    const server = await serve(reply);
    try {
      const { home, tree, env } = ticketRepo({
        decisionModel: { provider: "local", model: "kev-latest", baseUrl: server.url },
      });
      const nested = join(tree, "src/deep");
      mkdirSync(nested, { recursive: true });
      expect(await doctorProcess(nested, env)).toEqual({
        code: 0,
        out: `decision model: local kev-latest: answered\ndecision: skyBlue = yes (model: ${MODEL})\n`,
        err: "",
      });
      const [one, ...more] = staged(tree);
      expect(more).toEqual([]);
      expect(one?.call).toEqual({
        schema: 2,
        callId: expect.stringMatching(ID) as unknown,
        issue: 7,
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) as unknown,
        provider: "local",
        measurement: "measured",
        model: MODEL,
        input: 9,
        output: 2,
      });
      expect(existsSync(join(tree, ".aletha/evidence"))).toBe(false);
      expect(git(tree, env, "status", "--porcelain")).toBe("");

      ompSession(home, tree);
      const file = join(tree, ".aletha/evidence/7/usage.jsonl");
      const first = record(tree, env);
      expect([first.status, first.stdout]).toEqual([
        0,
        expect.stringContaining(
          "usage record: 1 advisory call imported into .aletha/evidence/7/usage.jsonl\n",
        ),
      ]);
      const ledger = readFileSync(file, "utf8");
      const second = record(tree, env);
      expect([second.status, second.stdout]).toEqual([0, expect.not.stringContaining("advisory")]);
      expect(readFileSync(file, "utf8")).toBe(ledger);
      const schemas = ledger
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown);
      expect(schemas).toEqual([
        expect.objectContaining({ schema: 1 }),
        expect.objectContaining({ schema: 2 }),
      ]);
      expect(staged(tree)).toEqual([]);

      const merged = at(env, "2021-01-05T09:00:00Z");
      for (const [path, text] of Object.entries(bundle(7))) write(join(tree, path), text);
      git(tree, env, "add", ".aletha/evidence/7");
      git(tree, merged, "commit", "-qm", "feat: probe the decision model (#42)");
      git(tree, env, "switch", "-q", "main");
      git(tree, merged, "merge", "-q", "--ff-only", TICKET);
      const changes = () => {
        const run = runCli(["metrics", "changes", "--format", "csv"], { cwd: tree, env });
        expect([run.status, run.stderr]).toEqual([0, ""]);
        return run.stdout;
      };
      const report = changes();
      expect(changes()).toBe(report);
      const row = report
        .split("\n")
        .find((line) => line.split(",")[2] === "42")
        ?.split(",");
      const tokens = 43875 + 917 + 9 + 2;
      expect([row?.[5], row?.[14], row?.[15], row?.[16]]).toEqual([
        "7",
        String(tokens),
        `claude-opus-5-5=43875;claude-haiku-4-5=917;${MODEL}=11`,
        "",
      ]);
      const day = ["--until", "2021-01-05", "--window", "1", "--days", "1", "--format", "csv"];
      const summary = runCli(["metrics", "summary", ...day], { cwd: tree, env });
      expect(summary.stdout.trimEnd().split("\n")[1]?.split(",").slice(0, 3)).toEqual([
        "2021-01-05",
        "1",
        "1",
      ]);
      expect(summary.stdout.trimEnd().split("\n")[1]?.split(",").slice(18, 20)).toEqual([
        String(tokens),
        "1",
      ]);
      expect(server.requests).toEqual([
        `POST /v1/systemone keyless ${JSON.stringify({ model: "kev-latest", ...probe })}`,
      ]);
    } finally {
      await server.close();
    }
  });
});

const batch = {
  state: "Forty comments of one pull request.",
  questions: Object.fromEntries(
    Array.from({ length: 40 }, (_, i) => [
      `c${String(i)}`,
      { type: "noul" as const, instructions: "Fix?" },
    ]),
  ),
};
const batchReply = {
  model: MODEL,
  answers: Object.fromEntries(
    Object.keys(batch.questions).map((name) => [name, { type: "noul", noul: 0.5 }]),
  ),
  usage: { input_tokens: 400, output_tokens: 40 },
};

describe("bound advisory context", () => {
  it("stages one ID per batch POST and distinct IDs for identical separate invocations", async () => {
    const { home, tree, env } = ticketRepo();
    const fetcher = stub(batchReply);
    const call = invocation({ cwd: tree, env, home });
    const advice = await call.decide(local(), {}, batch, fetcher);
    expect(advice).toMatchObject({ model: MODEL });
    expect([fetcher.mock.calls.length, staged(tree).length, call.accounting()]).toEqual([
      1,
      1,
      "staged",
    ]);
    const sent = fetcher.mock.calls[0]?.[1];
    expect(await new Response(sent?.body).json()).toEqual({ model: "kev-latest", ...batch });
    expect(sent?.headers).toEqual({ "Content-Type": "application/json" });
    await invocation({ cwd: tree, env, home }).decide(local(), {}, probe, stub());
    await invocation({ cwd: tree, env, home }).decide(local(), {}, probe, stub());
    const ids = staged(tree).map(({ call: { callId } }) => callId);
    expect(new Set(ids).size).toBe(3);
  });

  it.each([
    "detached HEAD",
    "ordinary branch",
    "target mismatch",
    "workspace decide",
    "changed ticket mid-flight",
  ] as const)(
    "%s, then ticket 8 checked out mid-flight, leaves ticket 8 empty",
    async (situation) => {
      const { home, tree, env } = ticketRepo();
      if (situation === "detached HEAD") git(tree, env, "switch", "-q", "--detach");
      if (situation === "ordinary branch") git(tree, env, "switch", "-qc", "topic");
      if (situation === "workspace decide") git(tree, env, "switch", "-q", UNRELATED);
      const ticket = situation === "target mismatch" ? { ticket: 8 } : {};
      const call = invocation({ cwd: tree, env, home, ...ticket });
      const held: ((response: Response) => void)[] = [];
      const fetcher = vi.fn<typeof fetch>().mockImplementation(
        () =>
          new Promise((resolve) => {
            held.push(resolve);
          }),
      );
      const asked = situation === "workspace decide" ? decide : call.decide;
      const first = asked(local(), {}, probe, fetcher);
      // The first reply is still awaited: a second decision of the same invocation starts on 8.
      git(tree, env, "switch", "-q", UNRELATED);
      const second = asked(local(), {}, probe, fetcher);
      for (const release of held) release(Response.json(reply));
      const advice = expect.objectContaining({ model: MODEL, answers: answered }) as unknown;
      expect(await Promise.all([first, second])).toEqual([advice, advice]);
      expect(fetcher).toHaveBeenCalledTimes(2);
      const moved = situation === "changed ticket mid-flight";
      expect(staged(tree).map(({ call: { issue } }) => issue)).toEqual(moved ? [7, 7] : []);
      if (situation !== "workspace decide")
        expect(call.accounting()).toBe(moved ? "staged" : "unattached");
      expect(record(tree, env).stdout).not.toContain("advisory");
      expect(existsSync(join(tree, ".aletha/evidence/8"))).toBe(false);
      git(tree, env, "switch", "-q", TICKET);
      expect(record(tree, env).stdout.includes("2 advisory calls imported")).toBe(moved);
    },
  );

  it.each([
    [7, "staged", 1],
    [0, "unattached", 0],
    [7.5, "unattached", 0],
  ] as const)("an explicit ticket %s on ticket branch 7 is %s", async (ticket, status, count) => {
    const { home, tree, env } = ticketRepo();
    const call = invocation({ cwd: tree, env, home, ticket });
    await call.decide(local(), {}, probe, stub());
    expect([call.accounting(), staged(tree).length]).toEqual([status, count]);
  });

  it("a caller's GIT_DIR of another ticket's repository leaves both unattached", async () => {
    const { home, tree, env } = ticketRepo();
    const other = ticketRepo();
    git(tree, env, "switch", "-qc", "topic");
    const foreign = { ...env, GIT_DIR: join(other.tree, ".git"), GIT_WORK_TREE: other.tree };
    const call = invocation({ cwd: tree, env: foreign, home });
    await call.decide(local(), {}, probe, stub());
    expect([call.accounting(), staged(tree), staged(other.tree)]).toEqual(["unattached", [], []]);
  });

  it("a local-policy run stays in the local folder through import", async () => {
    const { home, tree, env, state } = ticketRepo({ usage: "local" }, true);
    const call = invocation({ cwd: tree, env, home });
    await call.decide(local(), {}, probe, stub());
    expect([staged(tree), staged(state).map(({ head }) => head)]).toEqual([
      [],
      [{ binding: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown, usage: "local" }],
    ]);
    const run = record(tree, env);
    const ledger = join(state, ".aletha/.cache/usage/7.jsonl");
    expect([run.status, run.stdout]).toEqual([
      0,
      expect.stringContaining(`1 advisory call imported into ${ledger}\n`),
    ]);
    expect(JSON.parse(readFileSync(ledger, "utf8"))).toMatchObject({
      issue: 7,
      measurement: "measured",
    });
    expect([
      existsSync(join(tree, ".aletha")),
      existsSync(join(state, ".aletha/evidence")),
    ]).toEqual([false, false]);
  });
});

/** `aletha decide doctor` in this process from `cwd` with `env`, the global fetch `fetcher`. */
async function doctorHere(cwd: string, env: NodeJS.ProcessEnv, fetcher: Mock<typeof fetch>) {
  vi.stubGlobal("fetch", fetcher);
  let out = "";
  let err = "";
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    out += `${format(...args)}\n`;
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    err += `${format(...args)}\n`;
  });
  const before = { cwd: process.cwd(), env: process.env, code: process.exitCode };
  try {
    process.chdir(cwd);
    process.env = env;
    process.exitCode = 0;
    await createProgram().parseAsync(["decide", "doctor"], { from: "user" });
    return { code: process.exitCode, out, err };
  } finally {
    process.env = before.env;
    process.chdir(before.cwd);
    process.exitCode = before.code;
  }
}

const MARKERS = /marker|127\.0\.0\.1|typesafe\.ai|https?:|bearer|systemone|private/i;

describe("accounting privacy", () => {
  it("a forced staging failure keeps the result, sends once and says only that", async () => {
    const decisionModel = { provider: "local", model: "kev-latest", baseUrl: "http://127.0.0.1:9" };
    const control = ticketRepo({ decisionModel });
    const sent = stub();
    const kept = await doctorHere(control.tree, control.env, sent);
    expect([kept.code, kept.err, sent.mock.calls.length, staged(control.tree).length]).toEqual([
      0,
      "",
      1,
      1,
    ]);
    const broken = ticketRepo({ decisionModel });
    write(join(broken.tree, PENDING), "not a folder\n");
    const once = stub();
    const failed = await doctorHere(broken.tree, broken.env, once);
    expect(failed).toEqual({ ...kept, err: "decision model: usage not staged\n" });
    expect(once).toHaveBeenCalledOnce();
    expect(readFileSync(join(broken.tree, PENDING), "utf8")).toBe("not a folder\n");
  });

  it("a refused work context keeps the advice, stages nothing and reads as failed", async () => {
    const { home, tree, env } = ticketRepo();
    const fetcher = stub();
    const control = await invocation({ cwd: tree, env, home }).decide(local(), {}, probe, stub());
    refusal.on = true;
    const call = invocation({ cwd: tree, env, home });
    expect(await call.decide(local(), {}, probe, fetcher)).toEqual(control);
    expect([call.accounting(), fetcher.mock.calls.length, staged(tree).length]).toEqual([
      "failed",
      1,
      1,
    ]);
  });

  it("pending data, the imported file and diagnostics hold allowlisted fields and no private text", async () => {
    const { home, tree, env } = ticketRepo();
    ompSession(home, tree, "private-transcript-marker");
    const hosted = parsePolicy({
      ...(BASE as object),
      decisionModel: { provider: "typesafe", model: "jev-1.14.0" },
    });
    const keyed = { TYPESAFE_API_KEY: "synthetic-credential-marker" };
    const asked = {
      state: "private-state-marker",
      questions: {
        privateQuestionMarker: { type: "noul", instructions: "private-question-marker?" },
      },
    } as const;
    const replies = [
      () =>
        Promise.resolve(
          Response.json({ ...reply, answers: { privateQuestionMarker: answered.skyBlue } }),
        ),
      () => Promise.reject(new Error("private-error-marker https://private-url-marker.invalid")),
      () => Promise.resolve(new Response("private-answer-marker")),
    ];
    const call = invocation({ cwd: tree, env, home });
    for (const respond of replies) {
      await call.decide(hosted, keyed, asked, vi.fn<typeof fetch>().mockImplementation(respond));
    }
    expect(call.accounting()).toBe("staged");
    const files = staged(tree);
    expect(files.map(({ call: line }) => [Object.keys(line), line.measurement]).sort()).toEqual([
      [MEASURED, "measured"],
      [CALL, "unknown"],
      [CALL, "unknown"],
    ]);
    for (const { name, text, head, call: line } of files) {
      expect(Object.keys(head)).toEqual(["binding", "usage"]);
      expect(name).toBe(`${String(line.callId)}.json`);
      expect(text).not.toMatch(MARKERS);
    }
    const run = record(tree, env);
    const ledger = readFileSync(join(tree, ".aletha/evidence/7/usage.jsonl"), "utf8");
    const keys = (line: object) => Object.keys(line).join();
    const lines = ledger
      .trimEnd()
      .split("\n")
      .map((line) => keys(JSON.parse(line) as object));
    expect(lines.sort()).toEqual(
      ["schema,session,harness,at,models", ...files.map(({ call: line }) => keys(line))].sort(),
    );
    expect(`${ledger}${run.stdout}${run.stderr}${call.accounting()}`).not.toMatch(MARKERS);
  });
});
