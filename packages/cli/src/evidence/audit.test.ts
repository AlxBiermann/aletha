import { spawnSync } from "node:child_process";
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
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { format } from "node:util";
import type { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decide, invocation } from "../decide/index.ts";
import { createProgram } from "../program.ts";
import { initScratchGit, runCli } from "../testing/index.ts";
import { auditEvidence } from "./audit.ts";
import type { EvidenceAdvisor, EvidenceInvocation } from "./audit.ts";
import { prepareEvidenceAudit } from "./audit-source.ts";
import { evidenceCommand } from "./index.ts";

// `aletha evidence audit` (#1110) in this process on scratch histories, with every request
// intercepted by an injected transport before any IO: no service, socket, credential or key.
// The command asks through #1133's real bound invocation (#1139), staging under the scratch
// work tree's ignored usage cache. Secret-shaped markers are built at run time.

const PREFIX = "feat/";
const BRANCH = `${PREFIX}7-audit`;
const MARK = `${["gh", "p_"].join("")}${"Q7".repeat(18)}`;
const PENDING = ".aletha/.cache/usage/pending";
const LEDGER = ".aletha/evidence/7/usage.jsonl";
const LEAK = "private-reply-marker";
const KEY = "synthetic-test-key";
const LOOPBACK = { provider: "local", model: "kev-latest", baseUrl: "http://127.0.0.1:9" };
const HOSTED = { provider: "typesafe", model: "jev-1.0.0" };
const POLICY = {
  schema: 1,
  board: { repo: "o/r" },
  branchPrefix: PREFIX,
  wip: { maxInProgress: 1 },
  protectedPaths: [".aletha/policy.json"],
  autoMerge: { enabled: false, mode: "native", method: "squash" },
  decisionModel: LOOPBACK,
};

let dir = "";
let env: NodeJS.ProcessEnv = {};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-audit-cli-")));
  env = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
  };
  initScratchGit({ cwd: dir, env, quiet: true, branch: "main" });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

function git(...args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

function write(path: string, content: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function commit(message: string): void {
  git("add", "-A");
  git("commit", "-qm", message);
}

/** Commits `policy` on main as `origin/main`, then branches off to the ticket branch. */
function base(policy: object = POLICY): void {
  write(".aletha/policy.json", JSON.stringify(policy));
  write(".gitignore", ".aletha/.cache/\n");
  write("src/a.ts", "export const a = 1;\n");
  commit("base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-qb", BRANCH);
}

/** Writes a record of runs `ids` (in that order), each claim `claim <id>` and transcript `ok <id>`. */
function evidence(ids: readonly string[], transcript = (id: string) => `ok ${id}\n`): void {
  const runs = ids.map((id) => ({
    id,
    claim: `claim ${id}`,
    command: `echo ${id}`,
    expectExit: 0,
    exitCode: 0,
    transcript: `.aletha/evidence/7/${id}.txt`,
    sourceHash: "0".repeat(64),
  }));
  write(".aletha/evidence/7/evidence.json", JSON.stringify({ schema: 1, issue: 7, runs }));
  for (const id of ids) write(`.aletha/evidence/7/${id}.txt`, transcript(id));
}

function committed(ids: readonly string[] = ["P1", "P2"]): void {
  evidence(ids);
  commit("evidence");
}

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: { model: string; state: string; questions: object };
}

type Answer = Response | Promise<Response>;

/** A reply naming `model` with one answer `name`, or `{ answers }` as given. */
function reply(noul: number, model = "kev-1.0", name = "demonstrated", tokens = 300): Response {
  const answers = { [name]: { type: "noul", noul } };
  return Response.json({ model, answers, usage: { input_tokens: tokens, output_tokens: 2 } });
}

/**
 * An injected transport: each request's answer by its claim; everything sent is kept. `advise`
 * is the command's bound invocation over it, `advisor` the plain `decide` over it.
 */
function transport(answers: Record<string, () => Answer>) {
  const sent: Sent[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(await new Response(init?.body).text()) as Sent["body"];
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    sent.push({ url: href, init: init ?? {}, body });
    const { claim } = JSON.parse(body.state) as { claim: string };
    return (answers[claim] ?? (() => Response.json({})))();
  });
  const advisor: EvidenceAdvisor = (policy, callerEnv, request) =>
    decide(policy, callerEnv, request, fetcher);
  const advise: EvidenceInvocation = (context) => {
    const call = invocation({ ...context, home: dir });
    return {
      decide: (policy, callerEnv, request) => call.decide(policy, callerEnv, request, fetcher),
      accounting: call.accounting,
    };
  };
  return { sent, fetcher, advise, advisor };
}

/** Every call staged under the work tree: its file's text and its usage line, parsed. */
function staged() {
  const root = join(dir, PENDING);
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((binding) =>
    readdirSync(join(root, binding)).map((name) => {
      const text = readFileSync(join(root, binding, name), "utf8");
      return { text, call: JSON.parse(text.split("\n")[1] ?? "") as Record<string, unknown> };
    }),
  );
}

/** `usage record --allow-none`, the one importer, then the advisory calls in ticket 7's file. */
function record() {
  const run = runCli(["usage", "record", "--allow-none"], { cwd: dir, env });
  expect(run.status, run.stderr).toBe(0);
  const text = existsSync(join(dir, LEDGER)) ? readFileSync(join(dir, LEDGER), "utf8") : "";
  const lines = text.split("\n").filter(Boolean);
  return { stdout: run.stdout, text, calls: lines.map((l) => JSON.parse(l) as object) };
}

/** Every fetch of this process, before the client can reach a socket. */
function trapFetch() {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("unexpected fetch"));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

/** Runs `args` on a fresh `program()` in this process: exit code and both streams. */
async function cli(program: () => Command, args: string[], callerEnv = env) {
  let out = "";
  let err = "";
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    out += `${format(...parts)}\n`;
  });
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    err += `${format(...parts)}\n`;
  });
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  const before = { cwd: process.cwd(), env: process.env, exitCode: process.exitCode };
  try {
    process.chdir(dir);
    process.env = callerEnv;
    process.exitCode = 0;
    await program().parseAsync(args, { from: "user" });
    return { code: process.exitCode, out, err };
  } finally {
    write.mockRestore();
    process.env = before.env;
    process.exitCode = before.exitCode;
    process.chdir(before.cwd);
  }
}

const audit = (advise: EvidenceInvocation, args: string[] = [], callerEnv = env) =>
  cli(() => evidenceCommand(advise), ["audit", ...args], callerEnv);

describe("audit disclosure", () => {
  it.each([
    ["missing access with consent", HOSTED, ["--allow-hosted-transcripts"], {}, "no access"],
    [
      "missing consent with access",
      HOSTED,
      [],
      { TYPESAFE_API_KEY: KEY },
      "hosted provider not authorized",
    ],
    ["no model", undefined, [], {}, "not configured"],
    ["an invalid issue", LOOPBACK, ["7x"], {}, "no issue"],
    ["a zero issue", LOOPBACK, ["0"], {}, "no issue"],
    ["the gate", LOOPBACK, [], { ALETHA_GATE_JUDGE: "/judge" }, "inside the gate"],
    ["a proof run", LOOPBACK, [], { ALETHA_EVIDENCE_RUN: "1" }, "inside a proof run"],
    ["CI", LOOPBACK, [], { CI: "true" }, "in CI"],
    ["GitHub Actions", LOOPBACK, [], { GITHUB_ACTIONS: "true" }, "in CI"],
  ] as const)("%s: one safe skip, no dispatch", async (_name, model, args, extra, reason) => {
    base({ ...POLICY, decisionModel: model });
    committed();
    const { advise, fetcher } = transport({});
    const result = await audit(advise, [...args], { ...env, ...extra });
    expect(result).toEqual({ code: 0, out: `skipped: ${reason}\n`, err: "" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("local task mode: one safe skip, no dispatch", async () => {
    base({ ...POLICY, board: undefined, tracker: { adapter: "local" } });
    committed();
    const { advise, fetcher } = transport({});
    expect(await audit(advise)).toEqual({ code: 0, out: "skipped: local task storage\n", err: "" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uncommitted-only evidence: one safe skip, no dispatch", async () => {
    base();
    evidence(["P1", "P2"]);
    const { advise, fetcher } = transport({});
    expect(await audit(advise)).toEqual({
      code: 0,
      out: "skipped: no committed evidence\n",
      err: "",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("an unsafe final transcript: one safe skip, no dispatch, no marker shown", async () => {
    base();
    evidence(["P1", "P2", "P3"], (id) => (id === "P3" ? `token ${MARK}\n` : `ok ${id}\n`));
    commit("evidence");
    const { advise, fetcher } = transport({});
    const result = await audit(advise);
    expect(result).toEqual({ code: 0, out: "skipped: secret-shaped text\n", err: "" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends a consented hosted request with exactly the approved state, before IO", async () => {
    base({ ...POLICY, decisionModel: HOSTED });
    committed(["P2", "P1"]);
    write(".aletha/evidence/7/P1.txt", "work tree only\n");
    const callerEnv = { ...env, TYPESAFE_API_KEY: KEY };
    const approved = prepareEvidenceAudit({ cwd: dir, env: callerEnv, authorizeHosted: true });
    if ("skipped" in approved) throw new Error(approved.skipped);
    const { advise, sent } = transport({
      "claim P1": () => reply(0.9),
      "claim P2": () => reply(0.1),
    });
    const result = await audit(advise, ["--allow-hosted-transcripts"], callerEnv);
    expect(result.out).toBe("P1 supported p=0.90\nP2 not shown p=0.10\n");
    const byId = new Map(approved.questions.map((q) => [q.id, q]));
    expect(sent.map(({ body }) => body)).toEqual(
      ["P1", "P2"].map((id) => {
        const question = byId.get(id);
        if (question === undefined || !("request" in question)) throw new Error(id);
        return { model: HOSTED.model, ...question.request };
      }),
    );
    expect(JSON.parse(sent[0]?.body.state ?? "")).toEqual({
      claim: "claim P1",
      command: "echo P1",
      transcript: "ok P1",
    });
    for (const { url, init } of sent) {
      expect(url).toBe("https://api.typesafe.ai/v1/systemone");
      expect(init).toMatchObject({ method: "POST", redirect: "manual", credentials: "omit" });
      expect(init.headers).toEqual({
        "Content-Type": "application/json",
        Authorization: `Bearer ${KEY}`,
      });
    }
  });

  it("sends to the base's destination when the branch substitutes the policy's model", async () => {
    base();
    const substitute = { provider: "local", model: "branch-model", baseUrl: "http://127.0.0.1:7" };
    write(".aletha/policy.json", JSON.stringify({ ...POLICY, decisionModel: substitute }));
    committed(["P1"]);
    const { advise, sent } = transport({ "claim P1": () => reply(0.9) });
    expect((await audit(advise)).out).toBe("P1 supported p=0.90\n");
    expect(sent.map(({ url, body }) => [url, body.model])).toEqual([
      ["http://127.0.0.1:9/v1/systemone", LOOPBACK.model],
    ]);
  });
});

describe("audit outcomes", () => {
  it("asks P2 before P10 and routes each answer back to its own id", async () => {
    base();
    committed(["P10", "P2", "P1"]);
    const { advise, sent } = transport({
      "claim P1": () => reply(0.2),
      "claim P2": () => reply(0.5),
      "claim P10": () => reply(0.8),
    });
    const result = await audit(advise);
    expect(sent.map(({ body }) => (JSON.parse(body.state) as { claim: string }).claim)).toEqual([
      "claim P1",
      "claim P2",
      "claim P10",
    ]);
    expect(result.out).toBe("P1 not shown p=0.20\nP2 unsure p=0.50\nP10 supported p=0.80\n");
  });

  it.each([
    ["a timeout", () => Promise.reject(new DOMException(LEAK, "TimeoutError")), "timeout"],
    ["an HTTP error", () => new Response(LEAK, { status: 500 }), "HTTP 500"],
    ["a wrong answer id", () => reply(0.99, "kev-1.0", "supported"), "invalid response"],
    ["a malformed reply", () => new Response(`{${LEAK}`), "invalid JSON"],
  ] as const)("%s skips only its proof, with no score or leaked text", async (_n, fail, reason) => {
    base();
    committed(["P1", "P2", "P3"]);
    const { advise, sent } = transport({
      "claim P1": () => reply(0.75),
      "claim P2": fail,
      "claim P3": () => reply(0.25),
    });
    const result = await audit(advise);
    expect(sent).toHaveLength(3);
    expect(result).toEqual({
      code: 0,
      out: `P1 supported p=0.75\nP2 skipped: ${reason}\nP3 not shown p=0.25\n`,
      err: [
        "decision: P1 demonstrated = yes (model: kev-1.0)\n",
        "decision: P3 demonstrated = no (model: kev-1.0)\n",
      ].join(""),
    });
    expect(result.out + result.err).not.toContain(LEAK);
  });

  it("keeps the actual model, counts and raw probabilities, near the boundaries and for an abstention", async () => {
    base();
    committed(["P1", "P2", "P3", "P4", "P5"]);
    const probabilities = [0.7000000001, 0.7, 0.5, 0.3, 0.2999999999];
    const { advise, advisor } = transport(
      Object.fromEntries(
        probabilities.map((p, i) => [
          `claim P${String(i + 1)}`,
          () => reply(p, "kev-1.0", "demonstrated", 100 + i),
        ]),
      ),
    );
    const report = await auditEvidence({ cwd: dir, env }, advisor);
    if ("skipped" in report) throw new Error(report.skipped);
    expect(report.commit).toBe(git("rev-parse", "HEAD"));
    const approved = prepareEvidenceAudit({ cwd: dir, env });
    expect("digest" in approved && approved.digest).toBe(report.digest);
    expect(report.issue).toBe(7);
    expect(report.results).toEqual([
      { id: "P1", support: "supported", probability: 0.7000000001 },
      { id: "P2", support: "unsure", probability: 0.7 },
      { id: "P3", support: "unsure", probability: 0.5 },
      { id: "P4", support: "unsure", probability: 0.3 },
      { id: "P5", support: "not shown", probability: 0.2999999999 },
    ]);
    expect(report.calls).toEqual(
      probabilities.map((_, i) => ({
        id: `P${String(i + 1)}`,
        model: "kev-1.0",
        inputTokens: 100 + i,
      })),
    );
    const shown = await audit(advise);
    expect(shown.out).toBe(
      "P1 supported p=0.70\nP2 unsure p=0.70\nP3 unsure p=0.50\nP4 unsure p=0.30\nP5 not shown p=0.30\n",
    );
    expect(shown.err.split("\n").filter(Boolean)).toHaveLength(5);
  });

  it("shows an answering model that repeats the request as redacted, and keeps it raw in the report", async () => {
    base();
    committed(["P1"]);
    const { advise, advisor } = transport({ "claim P1": () => reply(0.9, "claim P1") });
    expect((await audit(advise)).err).toBe("decision: P1 demonstrated = yes (model: [redacted])\n");
    const report = await auditEvidence({ cwd: dir, env }, advisor);
    expect("calls" in report && report.calls).toEqual([
      { id: "P1", model: "claim P1", inputTokens: 300 },
    ]);
  });
});

/** The bundle's and transcripts' bytes, the commit and the work tree's status. */
function snapshot() {
  const folder = join(dir, ".aletha/evidence/7");
  const bytes = ["evidence.json", "P1.txt", "P2.txt"].map((name) =>
    readFileSync(join(folder, name), "utf8"),
  );
  return { bytes, head: git("rev-parse", "HEAD"), status: git("status", "--porcelain") };
}

describe("advice only", () => {
  it("never asks the provider on registration, help, summary or check", async () => {
    base();
    committed();
    const fetcher = trapFetch();
    const advise = vi.fn<EvidenceInvocation>();
    const program = createProgram();
    const evidence = program.commands.find((c) => c.name() === "evidence");
    const auditHelp = evidence?.commands.find((c) => c.name() === "audit");
    let help = "";
    auditHelp?.configureOutput({ writeOut: (text) => (help += text) }).outputHelp();
    expect(help).toMatch(/claim, the command[\s\S]*transcript[\s\S]*no proof[\s\S]*trusted/);
    expect(evidence?.helpInformation()).toContain("audit");
    for (const args of [
      ["evidence", "summary"],
      ["evidence", "check"],
    ]) {
      const { code } = await cli(createProgram, args);
      expect([0, 1]).toContain(code);
      await cli(() => evidenceCommand(advise), args.slice(1));
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(advise).not.toHaveBeenCalled();
  });

  it("cannot pass a failing proof with a high answer nor fail a valid one with a low answer", async () => {
    base();
    const run = (...args: string[]) => cli(() => evidenceCommand(vi.fn()), ["run", ...args]);
    expect((await run("P1", "claim P1", "--", "exit 3")).code).toBe(1);
    expect((await run("P2", "claim P2", "--expect-output", "ok", "--", "echo ok")).code).toBe(0);
    commit("evidence");
    const check = () => cli(() => evidenceCommand(vi.fn()), ["check"]);
    const before = { check: await check(), files: snapshot() };
    expect(before.check.code).toBe(1);
    expect(before.check.out).toContain("P1");
    expect(before.check.out).not.toContain("P2");
    const { advise, sent } = transport({
      "claim P1": () => reply(0.99),
      "claim P2": () => reply(0.01),
    });
    const advice = await audit(advise);
    expect(advice).toMatchObject({ code: 0, out: "P1 supported p=0.99\nP2 not shown p=0.01\n" });
    expect(sent).toHaveLength(2);
    expect({ check: await check(), files: snapshot() }).toEqual(before);
  });
});

const MEASURED = { schema: 2, issue: 7, provider: "local", measurement: "measured", output: 2 };
const TRACE = (...decisions: string[]) => decisions.map((d) => `decision: ${d}\n`).join("");

describe("audit call accounting", () => {
  it("stages one distinct call per dispatch, measured or unknown, and imports each once", async () => {
    base();
    committed(["P1", "P2", "P3", "P4"]);
    const { advise, sent } = transport({
      "claim P1": () => reply(0.9, "kev-1.0", "demonstrated", 301),
      "claim P2": () => reply(0.5, "kev-1.1", "demonstrated", 302),
      "claim P3": () => reply(0.1, "kev-1.2", "demonstrated", 303),
      "claim P4": () => new Response(LEAK, { status: 500 }),
    });
    expect(await audit(advise)).toEqual({
      code: 0,
      out: "P1 supported p=0.90\nP2 unsure p=0.50\nP3 not shown p=0.10\nP4 skipped: HTTP 500\n",
      err: TRACE(
        "P1 demonstrated = yes (model: kev-1.0)",
        "P2 demonstrated = unsure (model: kev-1.1)",
        "P3 demonstrated = no (model: kev-1.2)",
      ),
    });
    const calls = staged();
    const ids = calls.map(({ call }) => call.callId);
    expect(new Set(ids).size).toBe(4);
    const rest = calls.map(({ call }) =>
      Object.fromEntries(Object.entries(call).filter(([key]) => key !== "callId" && key !== "at")),
    );
    expect(rest.sort((a, b) => Number(a.input ?? 999) - Number(b.input ?? 999))).toEqual([
      { ...MEASURED, model: "kev-1.0", input: 301 },
      { ...MEASURED, model: "kev-1.1", input: 302 },
      { ...MEASURED, model: "kev-1.2", input: 303 },
      { schema: 2, issue: 7, provider: "local", measurement: "unknown" },
    ]);
    const approved = prepareEvidenceAudit({ cwd: dir, env });
    if ("skipped" in approved) throw new Error(approved.skipped);
    for (const { text } of calls) {
      expect(Object.keys(JSON.parse(text.split("\n")[0] ?? "") as object)).toEqual([
        "binding",
        "usage",
      ]);
      for (const marker of ["claim", "echo", "ok P", "P1", "P4", LEAK, approved.digest, "latest"]) {
        expect(text).not.toContain(marker);
      }
    }
    const first = record();
    expect(first.stdout).toContain("usage record: 4 advisory calls imported");
    expect(first.calls).toHaveLength(4);
    expect(first.calls).toEqual(expect.arrayContaining(calls.map(({ call }) => call)));
    const second = record();
    expect(second.stdout).not.toContain("advisory");
    expect(second.text).toBe(first.text);
    expect(staged()).toEqual([]);
    expect(sent).toHaveLength(4);
  });

  it("a refused staging keeps the advice and exit, adds one fixed line and sends nothing again", async () => {
    base();
    committed(["P1"]);
    write(PENDING, "not a folder\n");
    const { advise, sent } = transport({ "claim P1": () => reply(0.9) });
    expect(await audit(advise)).toEqual({
      code: 0,
      out: "P1 supported p=0.90\n",
      err: `${TRACE("P1 demonstrated = yes (model: kev-1.0)")}evidence audit: usage not staged\n`,
    });
    expect(sent).toHaveLength(1);
  });
});

describe("audit usage ownership", () => {
  it("charges the matching ticket only: never another issue's branch, a detached HEAD or a later switch", async () => {
    base();
    committed();
    const { advise, sent } = transport({
      "claim P1": () => reply(0.9),
      "claim P2": () => reply(0.1),
    });
    const lines = "P1 supported p=0.90\nP2 not shown p=0.10\n";
    expect((await audit(advise)).out).toBe(lines);
    const control = staged().map(({ call }) => call);
    expect(control).toHaveLength(2);
    git("checkout", "-qb", `${PREFIX}8-other`);
    expect(await audit(advise, ["7"])).toMatchObject({ code: 0, out: lines });
    expect(record().calls).toEqual([]);
    expect(existsSync(join(dir, ".aletha/evidence/8"))).toBe(false);
    git("checkout", "-q", "--detach");
    expect(await audit(advise, ["7"])).toMatchObject({ code: 0, out: lines });
    expect(sent).toHaveLength(6);
    expect(staged()).toHaveLength(2);
    git("checkout", "-q", BRANCH);
    const imported = record().calls;
    expect(imported).toHaveLength(2);
    expect(imported).toEqual(expect.arrayContaining(control));
    expect(record().calls).toEqual(imported);
  });

  it.each([
    ["missing consent", HOSTED, false, { TYPESAFE_API_KEY: KEY }, "hosted provider not authorized"],
    ["a failed final scan", LOOPBACK, true, {}, "secret-shaped text"],
    ["the gate", LOOPBACK, false, { ALETHA_GATE_JUDGE: "/judge" }, "inside the gate"],
    ["a proof run", LOOPBACK, false, { ALETHA_EVIDENCE_RUN: "1" }, "inside a proof run"],
    ["CI", LOOPBACK, false, { CI: "true" }, "in CI"],
  ] as const)("%s: neither dispatch nor usage", async (_name, model, unsafe, extra, reason) => {
    base({ ...POLICY, decisionModel: model });
    evidence(["P1", "P2"], (id) => (unsafe && id === "P2" ? `token ${MARK}\n` : `ok ${id}\n`));
    commit("evidence");
    const { advise, fetcher } = transport({});
    const bound = vi.fn(advise);
    const result = await audit(bound, [], { ...env, ...extra });
    expect(result).toEqual({ code: 0, out: `skipped: ${reason}\n`, err: "" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(bound).not.toHaveBeenCalled();
    expect(staged()).toEqual([]);
    expect(record().calls).toEqual([]);
  });
});
