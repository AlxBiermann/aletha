import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { devNull, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { orderPostMergeSample } from "@aletha/core";
import type { AuditedSnapshot, MergedBundle, PostMergeCandidate } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decide } from "../decide/index.ts";
import { initScratchGit, runCli } from "../testing/index.ts";
import type { EvidenceAdvisor } from "./audit.ts";
import { auditEvidence, prepareEvidenceAudit } from "./index.ts";

// K-3's sample order (#1112) fed by the evidence audit (#1110) on a scratch history: each ticket
// is audited on its branch with an in-memory replay through `decide`, squash-merged, and the
// merged changes (`aletha metrics changes`) are ordered by those very reports. The merged bundles
// are bound by #1109's digest read at each merged commit, which asks nothing. No socket,
// credential or key.

const PREFIX = "feat/";
const LOOPBACK = { provider: "local", model: "kev-latest", baseUrl: "http://127.0.0.1:9" };
const POLICY = {
  schema: 1,
  board: { repo: "o/r" },
  branchPrefix: PREFIX,
  wip: { maxInProgress: 1 },
  protectedPaths: [".aletha/policy.json"],
  autoMerge: { enabled: false, mode: "native", method: "squash" },
  decisionModel: LOOPBACK,
};
/** The replay's answer to each claim: issue 7's P2 is the one weak proof. */
const REPLAY: Record<string, number> = {
  "claim 7 P1": 0.91,
  "claim 7 P2": 0.05,
  "claim 8 P1": 0.62,
  "claim 9 P1": 0.88,
};

let dir = "";
let env: NodeJS.ProcessEnv = {};
let fetchTrap = vi.fn<typeof fetch>();
let connectTrap = vi.fn();
/** Requests the in-memory replay received. */
let dispatched = 0;

beforeEach(() => {
  dispatched = 0;
  dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-post-merge-")));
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
  fetchTrap = vi.fn<typeof fetch>().mockRejectedValue(new Error("network trapped"));
  vi.stubGlobal("fetch", fetchTrap);
  connectTrap = vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
    throw new Error("network trapped");
  });
});

afterEach(() => {
  expect(fetchTrap).not.toHaveBeenCalled();
  expect(connectTrap).not.toHaveBeenCalled();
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

/** sha256 of every file of the scratch repository, `.git` included, by path. */
function files(): Record<string, string> {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  return Object.fromEntries(
    entries
      .filter((e) => e.isFile())
      .map((e) => {
        const path = join(e.parentPath, e.name);
        return [relative(dir, path), createHash("sha256").update(readFileSync(path)).digest("hex")];
      }),
  );
}

/** The replay, served to #228's `decide` as its transport. */
const advise: EvidenceAdvisor = (policy, callerEnv, request) =>
  decide(policy, callerEnv, request, async (_url, init) => {
    dispatched++;
    const body = JSON.parse(await new Response(init?.body).text()) as { state: string };
    const { claim } = JSON.parse(body.state) as { claim: string };
    const answers = { demonstrated: { type: "noul", noul: REPLAY[claim] } };
    return Response.json({
      model: "kev-1.0",
      answers,
      usage: { input_tokens: 9, output_tokens: 1 },
    });
  });

/**
 * Ticket `issue` with runs `ids` on its branch, audited there (no file may change), then
 * squash-merged as PR `pr`; the audit's report, or its skip.
 */
async function ship(issue: number, pr: number, ids: readonly string[]) {
  git("checkout", "-qb", `${PREFIX}${String(issue)}-work`, "main");
  const runs = ids.map((id) => ({
    id,
    claim: `claim ${String(issue)} ${id}`,
    command: `echo ${id}`,
    expectExit: 0,
    exitCode: 0,
    transcript: `.aletha/evidence/${String(issue)}/${id}.txt`,
    sourceHash: "0".repeat(64),
  }));
  write(
    `.aletha/evidence/${String(issue)}/evidence.json`,
    JSON.stringify({ schema: 1, issue, runs }),
  );
  for (const id of ids) write(`.aletha/evidence/${String(issue)}/${id}.txt`, `ok ${id}\n`);
  git("add", "-A");
  git("commit", "-qm", `evidence ${String(issue)}`);
  const before = files();
  const report = await auditEvidence({ cwd: dir, env }, advise);
  expect(files()).toEqual(before);
  git("checkout", "-q", "main");
  git("merge", "-q", "--squash", `${PREFIX}${String(issue)}-work`);
  git("commit", "-qm", `feat: ticket ${String(issue)} (#${String(pr)})`);
  return report;
}

/** Base with `policy` as `origin/main`; #21 (8), #22 (7, two proofs), #23 (none), #24 (9). */
async function history(policy: object) {
  write(".aletha/policy.json", JSON.stringify(policy));
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const reports = [await ship(8, 21, ["P1"]), await ship(7, 22, ["P1", "P2"])];
  write("docs.md", "notes\n");
  git("add", "-A");
  git("commit", "-qm", "docs: notes (#23)");
  reports.push(await ship(9, 24, ["P1"]));
  const rows = mergedChanges();
  const audits = reports.flatMap((r) => ("skipped" in r ? [] : [r]));
  return { rows, audits, skips: reports.flatMap((r) => ("skipped" in r ? [r.skipped] : [])) };
}

/** The merged changes of `main` as `aletha metrics changes --format csv` reports them. */
function mergedChanges(): PostMergeCandidate[] {
  const result = runCli(["metrics", "changes", "--format", "csv"], { cwd: dir, env });
  expect(result.status, result.output).toBe(0);
  const [header = "", ...lines] = result.stdout.trimEnd().split("\n");
  const columns = header.split(",");
  return lines.map((line) => {
    const cell = (name: string) => line.split(",")[columns.indexOf(name)] ?? "";
    const issues = cell("evidence_issues");
    return {
      commit: cell("commit"),
      pr: cell("pr") === "" ? null : Number(cell("pr")),
      evidenceIssues: issues === "" ? [] : issues.split(" ").map(Number),
    };
  });
}

/**
 * Each bundle of `rows` as read at its merged commit, the caller's binding, which sends nothing;
 * none without an audit to bind.
 */
function mergedBundles(rows: readonly PostMergeCandidate[], audits: readonly AuditedSnapshot[]) {
  if (audits.length === 0) return [];
  const bundles = rows.flatMap((row): MergedBundle[] =>
    row.evidenceIssues.flatMap((issue) => {
      git("checkout", "-q", "--detach", row.commit);
      const read = prepareEvidenceAudit({ cwd: dir, env, issue });
      if ("skipped" in read) return [];
      return [{ commit: row.commit, issue, digest: read.digest, proofs: read.proofs }];
    }),
  );
  git("checkout", "-q", "main");
  return bundles;
}

/** The caller's uniform draw, fixed here: #24, #21, #23, #22. */
const drawOf = (rows: readonly PostMergeCandidate[]) =>
  [24, 21, 23, 22].map((pr) => rows.find((row) => row.pr === pr) ?? expect.unreachable());

describe("post-merge sample: audit to sample", () => {
  it("orders the merged changes by the audit's own scores, weakest proof first, with no new request", async () => {
    const { rows, audits, skips } = await history(POLICY);
    expect(skips).toEqual([]);
    expect(dispatched).toBe(4);
    const bundles = mergedBundles(rows, audits);
    // The squash gave new commits; the audited bytes survived them.
    expect(audits.map((a) => a.issue)).toEqual([8, 7, 9]);
    for (const audit of audits) {
      const merged = bundles.find((b) => b.issue === audit.issue);
      expect(merged?.digest).toBe(audit.digest);
      expect(audit.commit).not.toBe(merged?.commit);
    }
    expect(audits[1]?.results).toEqual([
      { id: "P1", support: "supported", probability: 0.91 },
      { id: "P2", support: "not shown", probability: 0.05 },
    ]);
    const draw = drawOf(rows);
    const { sample, order } = orderPostMergeSample({ draw, size: 2, bundles, audits });
    expect(sample.map((r) => r.pr)).toEqual([22, 21]);
    expect(order.map((r) => r.pr)).toEqual([22, 21, 23, 24]);
    expect(dispatched).toBe(4);
    expect(git("status", "--porcelain", "--ignored")).toBe("");
  });

  it("keeps the ordinary draw for a caller with the audit switched off, with no request or write", async () => {
    const off = Object.fromEntries(Object.entries(POLICY).filter(([k]) => k !== "decisionModel"));
    const { rows, audits, skips } = await history(off);
    expect(skips).toEqual(["not configured", "not configured", "not configured"]);
    const before = files();
    const bundles = mergedBundles(rows, audits);
    expect(bundles).toEqual([]);
    const draw = drawOf(rows);
    const { sample, order } = orderPostMergeSample({ draw, size: 2, bundles, audits });
    expect(order).toEqual(draw);
    expect(sample.map((r) => r.pr)).toEqual([24, 21]);
    expect(dispatched).toBe(0);
    expect(files()).toEqual(before);
  });
});
