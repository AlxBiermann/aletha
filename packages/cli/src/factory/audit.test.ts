import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AUDIT_BRANCH, auditLine, parseAuditLog, parsePolicy } from "@aletha/core";
import type { AuditEntry } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import type { FetchFn } from "../github/index.ts";
import { initScratchGit } from "../testing/index.ts";
import { runAdmit, runSettle } from "./admit.ts";
import { auditTarget, recordAudit } from "./audit.ts";
import { FactoryFailure, reported } from "./config.ts";
import type { FactoryContext } from "./config.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/factory/automations");
const TOKEN = "test-token-91ac";
const FILE = "audit/2026-12.jsonl";
const POLICY = {
  schema: 1,
  board: { repo: "acme/shop" },
  branchPrefix: "bot/",
  wip: { maxInProgress: 1 },
  protectedPaths: [".aletha/policy.json"],
  autoMerge: { enabled: false, mode: "native", method: "squash" },
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sha = (text: string) => createHash("sha1").update(text).digest("hex");
const base64 = (text: string) => Buffer.from(text).toString("base64");

/** GitHub's contents and git data API for one repository, with its compare-and-swap on a blob. */
class Github {
  files: Map<string, string> | null;
  readonly calls: string[] = [];
  /** Answers a PUT instead of the API; `apply` is what the API would have done. */
  readonly onPut: ((apply: () => Response) => Response)[] = [];
  /** GitHub leaves the content of a file over 1 MB out of its answer. */
  large = false;
  /** How many of the next GETs get a 503. */
  failing = 0;

  constructor(files: Record<string, string> | null = null) {
    this.files = files === null ? null : new Map(Object.entries(files));
  }

  text(file = FILE): string {
    return this.files?.get(file) ?? "";
  }

  readonly fetch: FetchFn = (url, init) => {
    const call = `${init.method ?? "GET"} ${url.pathname.replace("/repos/acme/shop/", "")}`;
    this.calls.push(call);
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as never) : null;
    return Promise.resolve().then(() => this.#answer(call, url, body));
  };

  #answer(call: string, url: URL, body: { content: string; sha?: string; branch: string } | null) {
    const missing = Response.json({ message: "Not Found" }, { status: 404 });
    const file = url.pathname.split("/contents/")[1];
    if (call.startsWith("GET ") && this.failing > 0) {
      this.failing -= 1;
      return Response.json({ message: "unavailable" }, { status: 503 });
    }
    if (call.startsWith("GET contents/")) {
      expect(url.searchParams.get("ref")).toBe(AUDIT_BRANCH);
      const text = this.files?.get(file ?? "");
      if (text === undefined) return missing;
      const content = this.large ? { encoding: "none", content: "" } : { encoding: "base64" };
      return Response.json({ type: "file", sha: sha(text), content: base64(text), ...content });
    }
    if (call.startsWith("GET git/blobs/")) {
      return Response.json({ encoding: "base64", content: base64(this.text()) });
    }
    if (call.startsWith("GET git/ref/")) return this.files === null ? missing : Response.json({});
    if (call === "POST git/refs") {
      if (this.files !== null) {
        return Response.json({ message: "Reference already exists" }, { status: 422 });
      }
      this.files = new Map();
      return Response.json({}, { status: 201 });
    }
    if (call.startsWith("POST git/")) return Response.json({ sha: sha(call) }, { status: 201 });
    const apply = () => this.#put(file ?? "", body ?? { content: "", branch: "" });
    return (this.onPut.shift() ?? ((run) => run()))(apply);
  }

  #put(file: string, body: { content: string; sha?: string; branch: string }): Response {
    expect(body.branch).toBe(AUDIT_BRANCH);
    if (this.files === null) return Response.json({ message: "Branch not found" }, { status: 404 });
    const before = this.files.get(file);
    if (before !== undefined && body.sha === undefined) {
      return Response.json({ message: '"sha" wasn\'t supplied' }, { status: 422 });
    }
    if (before !== undefined && body.sha !== sha(before)) {
      return Response.json({ message: "does not match" }, { status: 409 });
    }
    this.files.set(file, Buffer.from(body.content, "base64").toString("utf8"));
    return Response.json({ content: {} });
  }
}

function contextOf(github: Github, cwd = ".", env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const waits: number[] = [];
  const context: FactoryContext = {
    cwd,
    env: { PATH: process.env.PATH, GITHUB_TOKEN: TOKEN, ...env },
    fetch: github.fetch,
    now: () => new Date("2026-12-22T10:00:00Z"),
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  };
  return { context, out, err, waits };
}

const targetOf = (github: Github) =>
  auditTarget({}, parsePolicy(POLICY), contextOf(github).context);

function entry(subject: string, change: Partial<AuditEntry> = {}): AuditEntry {
  return {
    schema: 1,
    at: "2026-12-22T09:00:00.000Z",
    run: "7.1",
    automation: "maps",
    action: "agent-run",
    subject,
    head: null,
    level: null,
    policy: "b".repeat(64),
    outcome: "intended",
    reason: "test",
    ...change,
  };
}

const subjects = (github: Github) => parseAuditLog(github.text()).map(({ subject }) => subject);
const offline = (): Response => {
  throw new Error("offline");
};

describe("concurrent writers", () => {
  it("of one base both end up in the file, in the order GitHub took them", async () => {
    const github = new Github({ [FILE]: auditLine(entry("#1")) });
    const other = entry("#2");
    // The second writer read the same file and wrote it before the first one's PUT arrives.
    github.onPut.push((apply) => {
      github.files?.set(FILE, github.text() + auditLine(other));
      return apply();
    });
    await recordAudit(targetOf(github), entry("#3"));
    expect(subjects(github)).toEqual(["#1", "#2", "#3"]);
  });

  it("started together lose no line, also when neither the file nor the branch exists", async () => {
    const github = new Github();
    const all = ["#1", "#2", "#3"];
    await Promise.all(all.map((subject) => recordAudit(targetOf(github), entry(subject))));
    expect(subjects(github).sort()).toEqual(all);
    expect(github.calls.filter((call) => call === "POST git/refs").length).toBeGreaterThan(1);
  });

  it("wait longer before each of five more reads, then name GitHub's last answer", async () => {
    const github = new Github({ [FILE]: "" });
    const rule = { message: "Repository rule violations found" };
    github.onPut.push(
      ...Array.from({ length: 9 }, () => () => Response.json(rule, { status: 409 })),
    );
    const { context, waits } = contextOf(github);
    const target = auditTarget({}, parsePolicy(POLICY), context);
    const failed = recordAudit(target, entry("#1"));
    await expect(failed).rejects.toThrow(FactoryFailure);
    await expect(failed).rejects.toThrow("409 Repository rule violations found");
    expect(github.calls.filter((call) => call.startsWith("GET contents"))).toHaveLength(6);
    expect(waits).toHaveLength(5);
    for (const [index, ms] of waits.entries()) {
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThan(500 * 2 ** index);
    }
    expect(github.text()).toBe("");
  });

  it("keep a file over 1 MB, whose content GitHub sends only as a blob", async () => {
    const github = new Github({ [FILE]: auditLine(entry("#1")) });
    github.large = true;
    await recordAudit(targetOf(github), entry("#2"));
    expect(subjects(github)).toEqual(["#1", "#2"]);
  });
});

describe("no record, no action", () => {
  /** A repository with the automations of `valid.json` and a stub of its GitHub. */
  function repository(github: Github) {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aletha-factory-audit-")));
    temps.push(cwd);
    const env = { PATH: process.env.PATH, HOME: cwd };
    mkdirSync(join(cwd, ".aletha"));
    writeFileSync(join(cwd, ".aletha/policy.json"), JSON.stringify(POLICY));
    cpSync(join(FIXTURES, "valid.json"), join(cwd, ".aletha/automations.json"));
    initScratchGit({ cwd, env, quiet: true, branch: "main" });
    const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    execFileSync("git", [...identity, "commit", "-q", "--allow-empty", "-m", "base"], { cwd, env });
    const actions = { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "9", GITHUB_RUN_ATTEMPT: "2" };
    const { context, out, err } = contextOf(github, cwd, { ...actions, HOME: cwd });
    const admit = (subject = "#5") =>
      reported(context, () => runAdmit("maps", { subject }, context));
    const settle = (result: string) =>
      reported(context, () => runSettle("maps", { subject: "#5", result }, context));
    return { cwd, admit, settle, out, err };
  }

  it("a refused intended line stops the run: exit 1, nothing admitted", async () => {
    const github = new Github({ [FILE]: "" });
    github.onPut.push(() => Response.json({ message: "Resource not accessible" }, { status: 403 }));
    const { admit, out, err } = repository(github);
    expect(await admit()).toBe(1);
    expect(out).toEqual([]);
    expect(err.join("\n")).toContain("403 Resource not accessible");
    expect(err.join("\n")).toContain("contents: write");
    expect(github.text()).toBe("");
  });

  it("an unknown answer is settled by reading: a line that arrived is not written twice", async () => {
    const github = new Github({ [FILE]: "" });
    github.onPut.push((apply) => {
      apply();
      return offline();
    });
    const { admit, out } = repository(github);
    expect(await admit()).toBe(0);
    expect(subjects(github)).toEqual(["#5"]);
    expect(out[0]).toMatch(/^admitted: 2026-12-22T10:00:00.000Z maps agent-run #5 intended/);
    expect(github.calls.filter((call) => call.startsWith("PUT"))).toHaveLength(1);
  });

  it.each([200, 502])(
    "an answer of status %i that breaks off after the write is settled by reading, too",
    async (status) => {
      const github = new Github({ [FILE]: "" });
      github.onPut.push((apply) => {
        apply();
        const broken = new ReadableStream({
          pull(controller) {
            controller.error(new Error("terminated"));
          },
        });
        return new Response(broken, { status });
      });
      const { admit, out } = repository(github);
      expect(await admit()).toBe(0);
      expect(out[0]).toMatch(/^admitted: /);
      expect(subjects(github)).toEqual(["#5"]);
      expect(github.calls.filter((call) => call.startsWith("PUT"))).toHaveLength(1);
    },
  );

  it("an answer that is not JSON is settled by reading, and a read without one is repeated", async () => {
    const github = new Github({ [FILE]: "" });
    const { admit } = repository(github);
    github.onPut.push((apply) => {
      apply();
      github.failing = 2;
      return new Response("<html>");
    });
    expect(await admit()).toBe(0);
    expect(subjects(github)).toEqual(["#5"]);
  });

  it("an unknown answer to a write that got lost is written again, once", async () => {
    const github = new Github({ [FILE]: "" });
    github.onPut.push(offline);
    expect(await repository(github).admit()).toBe(0);
    expect(subjects(github)).toEqual(["#5"]);
  });

  it("a day without room writes the refusal with its numbers instead, exit 1", async () => {
    const used = entry("#1", { outcome: "done", tokens: 2500 });
    const github = new Github({ [FILE]: auditLine(used) });
    const { admit, err } = repository(github);
    expect(await admit()).toBe(1);
    const reason = "day budget: 500 of 3000 tokens left on 2026-12-22, a run may use 1000";
    expect(parseAuditLog(github.text()).at(-1)).toMatchObject({
      action: "refuse",
      outcome: "done",
      subject: "#5",
      run: "9.2",
      reason,
    });
    expect(err[0]).toContain(reason);
  });

  it("a run of last month that ended in this one uses nothing of this month's days", async () => {
    const start = entry("#1", { at: "2026-11-30T23:50:00.000Z" });
    const end = entry("#1", { outcome: "done", tokens: 2500 });
    const github = new Github({
      "audit/2026-11.jsonl": auditLine(start),
      [FILE]: auditLine(end),
    });
    expect(await repository(github).admit()).toBe(0);
    expect(subjects(github)).toEqual(["#1", "#5"]);
  });

  it("two runs that race for the last room of a day are not both admitted", async () => {
    const used = entry("#1", { outcome: "done", tokens: 1500 });
    const github = new Github({ [FILE]: auditLine(used) });
    const { admit } = repository(github);
    const codes = await Promise.all([admit("#5"), admit("#6")]);
    expect(codes.sort()).toEqual([0, 1]);
    const actions = parseAuditLog(github.text()).map(({ action }) => action);
    expect(actions).toEqual(["agent-run", "agent-run", "refuse"]);
  });

  it("a log with an invalid line admits nothing", async () => {
    const github = new Github({ [FILE]: "{}\n" });
    const { admit, err } = repository(github);
    expect(await admit()).toBe(1);
    expect(err[0]).toBe("factory: the audit log is invalid:");
    expect(github.text()).toBe("{}\n");
  });

  it("the outcome takes the tokens and the failure code of the result, never its words", async () => {
    const github = new Github({ [FILE]: "" });
    const { cwd, settle } = repository(github);
    const result = {
      schema: 1,
      automation: "maps",
      subject: "#5",
      run: "9.2",
      base: "a".repeat(40),
      branch: "bot/5-maps-9-2",
      commits: [],
      gate: "not-run",
      tokens: 700,
      minutes: 1,
      failure: "no-commit",
      reason: "words of whoever wrote the file",
    };
    const last = () => parseAuditLog(github.text()).at(-1);
    writeFileSync(join(cwd, "result.json"), JSON.stringify(result));
    expect(await settle("result.json")).toBe(0);
    expect(last()).toMatchObject({
      outcome: "failed",
      reason: "agent run: no-commit",
      tokens: 700,
    });
    for (const [text, reason] of [
      [JSON.stringify({ ...result, run: "9.1" }), "agent run: the result file is another run's"],
      ["{", "agent run: the result file is invalid"],
    ] as const) {
      writeFileSync(join(cwd, "result.json"), text);
      expect(await settle("result.json")).toBe(0);
      expect(last()).toMatchObject({ outcome: "failed", reason });
      expect(last()).not.toHaveProperty("tokens");
    }
    expect(await settle("missing.json")).toBe(0);
    expect(last()).toMatchObject({ outcome: "failed", reason: "agent run: no result file" });
  });
});
