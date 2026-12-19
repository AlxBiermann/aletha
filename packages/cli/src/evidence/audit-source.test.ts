import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureScratchGit, initScratchGit } from "../testing/index.ts";
import { prepareEvidenceAudit } from "./audit-source.ts";
import type {
  EvidenceAuditOptions,
  EvidenceAuditPreparation,
  EvidenceAuditSkipped,
} from "./audit-source.ts";

// The evidence audit's source (#1109) on scratch histories: one committed snapshot, the policy of
// the base commit, a scan before anything is released. No service, credential or network; every
// secret-shaped marker is built at run time.

const PREFIX = "feat/";
const BRANCH = `${PREFIX}7-audit`;
const MARK = `${["gh", "p_"].join("")}${"Q7".repeat(18)}`;
const LOOPBACK = { provider: "local", model: "m-1", baseUrl: "http://127.0.0.1:9" };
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
let gitEnv: NodeJS.ProcessEnv = {};
const ENV = { PATH: process.env.PATH };

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-audit-")));
  gitEnv = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
  };
  initScratchGit({ cwd: dir, env: gitEnv, quiet: true, branch: "main" });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function git(...args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, env: gitEnv, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

function write(path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function commit(message: string): void {
  git("add", "-A");
  git("commit", "-qm", message);
}

interface Run {
  readonly id: string;
  readonly claim?: string;
  readonly command?: string;
  readonly expectOutput?: string;
  readonly transcript: string | Buffer;
  readonly path?: string;
}

const CLEAN: readonly Run[] = [
  { id: "P1", transcript: "ok: one" },
  { id: "P2", transcript: "ok: two\n", expectOutput: "two" },
];

function recordOf(runs: readonly Run[], issue = 7): string {
  const entries = runs.map((run) => ({
    id: run.id,
    claim: run.claim ?? `${run.id} holds`,
    command: run.command ?? `echo ${run.id}`,
    expectExit: 0,
    ...(run.expectOutput === undefined ? {} : { expectOutput: run.expectOutput }),
    exitCode: 0,
    transcript: run.path ?? `.aletha/evidence/7/${run.id}.txt`,
    sourceHash: "0".repeat(64),
  }));
  return `${JSON.stringify({ schema: 1, issue, runs: entries }, null, 2)}\n`;
}

/** Commits `policy` (none for null) on main as `origin/main`, then branches off to `branch`. */
function base(policy: object | string | null = POLICY, branch = BRANCH): void {
  if (policy !== null) {
    write(".aletha/policy.json", typeof policy === "string" ? policy : JSON.stringify(policy));
  }
  write("src/deep/a.ts", "export const a = 1;\n");
  commit("base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-qb", branch);
}

/** Writes the record and transcripts of `runs` (or `record`) to the work tree. */
function evidence(runs: readonly Run[] = CLEAN, record = recordOf(runs)): void {
  write(".aletha/evidence/7/evidence.json", record);
  for (const run of runs) write(`.aletha/evidence/7/${run.id}.txt`, run.transcript);
}

/** Commits the evidence of `runs` (or `record`), with the `extra` files beside it. */
function committed(runs: readonly Run[] = CLEAN, record?: string, extra: string[] = []): void {
  evidence(runs, record);
  for (const path of extra) write(path, "n\n");
  commit("evidence");
}

const prepare = (options: Partial<EvidenceAuditOptions> = {}) =>
  prepareEvidenceAudit({ cwd: dir, env: ENV, ...options });

function released(
  result: EvidenceAuditPreparation | EvidenceAuditSkipped,
): EvidenceAuditPreparation {
  if ("skipped" in result) throw new Error(`skipped: ${result.skipped}`);
  return result;
}

/** The decoded state of each released request (or the skip), by proof id. */
function states(result: EvidenceAuditPreparation): Record<string, unknown> {
  const decoded: Record<string, unknown> = {};
  for (const q of result.questions) {
    decoded[q.id] = "request" in q ? (JSON.parse(q.request.state) as unknown) : q;
  }
  return decoded;
}

const lines = (n: number, at = (i: number) => `line ${String(i)}`) =>
  Array.from({ length: n }, (_, i) => at(i)).join("\n") + "\n";

describe("committed snapshot", () => {
  it("selects the same runs from a subfolder by the base's prefix as by an explicit issue off the branch", () => {
    base();
    committed();
    const inferred = released(prepare({ cwd: join(dir, "src/deep") }));
    git("checkout", "-qb", "elsewhere");
    const explicit = released(prepare({ issue: "7" }));
    expect(explicit).toEqual(inferred);
    expect(inferred).toMatchObject({
      issue: 7,
      commit: git("rev-parse", "HEAD"),
      proofs: ["P1", "P2"],
    });
    expect(states(inferred)).toEqual({
      P1: { claim: "P1 holds", command: "echo P1", transcript: "ok: one" },
      P2: { claim: "P2 holds", command: "echo P2", transcript: "ok: two" },
    });
    for (const q of inferred.questions) {
      const sent = JSON.stringify(q);
      for (const local of [inferred.digest, inferred.commit, "P1.txt", PREFIX]) {
        expect(sent).not.toContain(local);
      }
    }
  });

  it("ignores staged and unstaged substitutes and a work-tree symlink", () => {
    base();
    committed();
    const before = released(prepare());
    write(
      ".aletha/evidence/7/evidence.json",
      recordOf([{ id: "P1", claim: "staged", transcript: "" }]),
    );
    git("add", "-A");
    write(".aletha/evidence/7/P1.txt", "unstaged substitute\n");
    write("outside.txt", "linked substitute\n");
    rmSync(join(dir, ".aletha/evidence/7/P2.txt"));
    symlinkSync(join(dir, "outside.txt"), join(dir, ".aletha/evidence/7/P2.txt"));
    expect(prepare()).toEqual(before);
  });

  it("reads every input from the commit HEAD named when it began, after HEAD moved", () => {
    base();
    committed();
    const start = git("rev-parse", "HEAD");
    let moved = false;
    const result = released(
      prepare({
        extraScan: () => {
          if (!moved) {
            moved = true;
            write(".aletha/evidence/7/P1.txt", "moved on\n");
            commit("move HEAD");
          }
          return false;
        },
      }),
    );
    expect(git("rev-parse", "HEAD")).not.toBe(start);
    expect(result.commit).toBe(start);
    expect(states(result).P1).toMatchObject({ transcript: "ok: one" });
  });

  it("changes the digest for a committed transcript edit outside the excerpt, not the request", () => {
    base();
    committed([{ id: "P1", transcript: lines(60) }]);
    const before = released(prepare());
    committed([
      { id: "P1", transcript: lines(60, (i) => (i === 3 ? "edited" : `line ${String(i)}`)) },
    ]);
    const after = released(prepare());
    expect(after.questions).toEqual(before.questions);
    expect(after.digest).not.toBe(before.digest);
    expect(after.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never runs a stored command", () => {
    base();
    const marker = join(dir, "ran");
    committed([{ id: "P1", command: `touch ${marker}`, transcript: "x\n" }]);
    released(prepare());
    expect(existsSync(marker)).toBe(false);
  });
});

describe("trusted opt in", () => {
  it.each<[string, object | string | null, string]>([
    ["no base ref", POLICY, "no trusted base"],
    ["no policy on the base", null, "no trusted policy"],
    ["invalid policy", "{", "no trusted policy"],
    ["schema-invalid policy", { ...POLICY, wip: {} }, "no trusted policy"],
    ["oversize policy", JSON.stringify(POLICY) + " ".repeat(1_048_576), "no trusted policy"],
    [
      "unprotected policy",
      { ...POLICY, protectedPaths: ["tools/**"] },
      "policy not protected on the base",
    ],
    [
      "local task mode",
      { ...POLICY, board: undefined, tracker: { adapter: "local" } },
      "local task storage",
    ],
  ])("%s: skips", (name, policy, skipped) => {
    base(policy);
    write(".aletha/policy.json", JSON.stringify(POLICY));
    committed();
    if (name === "no base ref") git("update-ref", "-d", "refs/remotes/origin/main");
    expect(prepare({ authorizeHosted: true })).toEqual({ skipped });
  });

  it("never takes a tag named like the base ref", () => {
    base();
    committed();
    git("update-ref", "refs/tags/refs/remotes/origin/main", "main");
    git("update-ref", "-d", "refs/remotes/origin/main");
    expect(prepare()).toEqual({ skipped: "no trusted base" });
  });

  it.each([
    ["nested.git", "nested.git"],
    ["nested.git/objects", "nested.git"],
    ["nested.git/objects", "nested.git/objects"],
    ["sibling", "nested.git"],
  ])("never takes a committed bare layout as the repository: work tree %s, cwd %s", (tree, cwd) => {
    base();
    committed();
    git("clone", "-q", "--bare", ".", "nested.git");
    configureScratchGit({ cwd: dir, env: gitEnv, target: "nested.git", bare: true });
    mkdirSync(join(dir, "sibling"));
    git("--git-dir=nested.git", "update-ref", "refs/remotes/origin/main", "main");
    git("--git-dir=nested.git", "config", "core.bare", "false");
    git("--git-dir=nested.git", "config", "core.worktree", join(dir, tree));
    expect(prepare({ cwd: join(dir, cwd) })).toEqual({ skipped: "no committed snapshot" });
  });

  it("takes no opt-in the branch adds", () => {
    base({ ...POLICY, decisionModel: undefined });
    write(".aletha/policy.json", JSON.stringify(POLICY));
    committed();
    expect(prepare({ authorizeHosted: true })).toEqual({ skipped: "not configured" });
  });

  it("keeps the base's destination when the branch substitutes a provider", () => {
    base();
    write(".aletha/policy.json", JSON.stringify({ ...POLICY, decisionModel: HOSTED }));
    committed();
    expect(released(prepare({ authorizeHosted: true })).destination).toEqual(LOOPBACK);
    git("checkout", "-q", "main");
    write(".aletha/policy.json", JSON.stringify({ ...POLICY, decisionModel: HOSTED }));
    commit("hosted base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", BRANCH);
    expect(prepare()).toEqual({ skipped: "hosted provider not authorized" });
  });

  it("needs the caller's consent for a hosted provider", () => {
    base({ ...POLICY, decisionModel: HOSTED });
    committed();
    expect(prepare()).toEqual({ skipped: "hosted provider not authorized" });
    expect(prepare({ authorizeHosted: false })).toEqual({
      skipped: "hosted provider not authorized",
    });
  });

  it("skips in the gate, a proof run and CI", () => {
    base();
    committed();
    for (const [extra, skipped] of [
      [{ ALETHA_GATE_JUDGE: "/judge" }, "inside the gate"],
      [{ ALETHA_GATE_ROOT: "/tree" }, "inside the gate"],
      [{ ALETHA_EVIDENCE_RUN: "1" }, "inside a proof run"],
      [{ CI: "true" }, "in CI"],
      [{ CI: "1" }, "in CI"],
      [{ GITHUB_ACTIONS: "true" }, "in CI"],
    ] as const) {
      expect(prepare({ env: { ...ENV, ...extra }, authorizeHosted: true })).toEqual({ skipped });
    }
  });

  it("prepares an authorized hosted and an opted-in loopback control without IO to a provider", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    base({ ...POLICY, decisionModel: HOSTED });
    committed();
    const hosted = released(prepare({ authorizeHosted: true, env: { ...ENV, CI: "false" } }));
    expect(hosted.destination).toEqual(HOSTED);
    git("checkout", "-q", "main");
    write(".aletha/policy.json", JSON.stringify(POLICY));
    commit("loopback base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", BRANCH);
    const loopback = released(prepare());
    expect(loopback.destination).toEqual(LOOPBACK);
    expect(loopback.questions).toEqual(hosted.questions);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("unsafe snapshot", () => {
  it("refuses an issue that is no positive safe decimal", () => {
    base();
    committed();
    const invalid = ["0", "-1", "7.0", "1e3", " 7", "7\n", "0x7", "07", "9007199254740993"];
    for (const issue of [...invalid, 0, 1.5, -7, Number.NaN, 2 ** 53]) {
      expect(prepare({ issue }), String(issue)).toEqual({ skipped: "no issue" });
    }
  });

  it("infers no issue off a ticket branch or on a detached HEAD", () => {
    base(POLICY, "topic");
    committed();
    expect(prepare()).toEqual({ skipped: "no issue" });
    git("checkout", "-q", "--detach");
    expect(prepare()).toEqual({ skipped: "no issue" });
    expect(released(prepare({ issue: 7 })).issue).toBe(7);
  });

  it("takes no uncommitted record from the work tree", () => {
    base();
    evidence();
    expect(prepare()).toEqual({ skipped: "no committed evidence" });
  });

  const foreign: Run = { id: "P1", transcript: "x\n", path: ".aletha/evidence/8/P1.txt" };
  it.each<[string, readonly Run[], (string | undefined)?, string[]?]>([
    ["malformed JSON", CLEAN, "{"],
    ["issue mismatch", CLEAN, recordOf(CLEAN, 8)],
    ["duplicate proof", [...CLEAN, { id: "P1", transcript: "again\n" }]],
    ["foreign path", [foreign]],
    ["stray folder entry", CLEAN, undefined, [".aletha/evidence/7/notes.txt"]],
    ["stray root entry", CLEAN, undefined, [".aletha/evidence/notes.txt"]],
    ["stray receipt", CLEAN, undefined, [".delos/receipts/notes.txt"]],
    ["invalid UTF-8", [{ id: "P1", transcript: Buffer.from([0x6f, 0xff, 0x0a]) }]],
    ["binary", [{ id: "P1", transcript: Buffer.from("a\0b\n") }]],
    ["oversize transcript", [{ id: "P1", transcript: "x".repeat(1_048_577) }]],
    ["oversize record", CLEAN, recordOf(CLEAN) + " ".repeat(1_048_577)],
    [
      "oversize together",
      Array.from({ length: 17 }, (_, i) => ({
        id: `P${String(i + 1)}`,
        transcript: "y".repeat(1e6),
      })),
    ],
  ])("%s: unsafe evidence", (_, runs, record, extra) => {
    base();
    committed(runs, record, extra);
    expect(prepare()).toEqual({ skipped: "unsafe evidence" });
  });

  it.each([
    [".aletha", ".aletha"],
    [".aletha/evidence", ".aletha/evidence"],
    [".aletha/evidence/7", ".aletha/evidence/7"],
    ["the record", ".aletha/evidence/7/evidence.json"],
    ["a transcript", ".aletha/evidence/7/P2.txt"],
  ])("a committed symlink at %s: unsafe evidence", (_, path) => {
    base();
    evidence();
    mkdirSync(join(dir, "real"));
    renameSync(join(dir, path), join(dir, "real/moved"));
    symlinkSync(join(dir, "real/moved"), join(dir, path));
    commit("symlink");
    expect(prepare({ issue: 7 })).toEqual({ skipped: "unsafe evidence" });
  });

  it("a partial clone's missing blobs: never fetched", () => {
    base();
    committed();
    git("config", "uploadpack.allowFilter", "true");
    const clone = `${dir}-clone`;
    const args = ["clone", "-q", "--filter=blob:none", "--no-checkout", "-b", BRANCH];
    try {
      const cloned = spawnSync("git", [...args, `file://${dir}`, clone], { env: gitEnv });
      expect(cloned.status, String(cloned.stderr)).toBe(0);
      configureScratchGit({ cwd: clone, env: gitEnv });
      expect(prepare({ cwd: clone })).toEqual({ skipped: "no trusted policy" });
      const env = { ...gitEnv, GIT_NO_LAZY_FETCH: "1" };
      const probe = ["cat-file", "-e", "origin/main:.aletha/policy.json"];
      expect(spawnSync("git", probe, { cwd: clone, env }).status).not.toBe(0);
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });

  it("a missing blob: no fetch, no fallback to the work tree", () => {
    base();
    committed();
    const oid = git("rev-parse", "HEAD:.aletha/evidence/7/P1.txt");
    unlinkSync(join(dir, ".git/objects", oid.slice(0, 2), oid.slice(2)));
    expect(prepare()).toEqual({ skipped: "unsafe evidence" });
  });

  it.each([
    ["a backreference", "(o)\\1"],
    ["an overlong pattern", "o".repeat(1_025)],
    ["a search that does not end in time", "^(a+)+$"],
  ])("%s: unsafe pattern", (_, expectOutput) => {
    base();
    committed([{ id: "P1", transcript: lines(50) + `${"a".repeat(40)}!\n`, expectOutput }]);
    expect(prepare()).toEqual({ skipped: "unsafe pattern" });
  });
});

describe("scan before release", () => {
  const escaped = (record: string) => record.replace(MARK, `\\u0067${MARK.slice(1)}`);

  const inClaim: Run[] = [{ id: "P1", claim: `token ${MARK}`, transcript: "x\n" }];
  const middle = lines(100, (i) => (i === 30 ? MARK : `line ${String(i)}`));
  it.each<[string, readonly Run[], string?]>([
    ["claim", [...CLEAN, { id: "P3", claim: `uses ${MARK}`, transcript: "x\n" }]],
    ["command", [{ id: "P1", command: `curl -H ${MARK}`, transcript: "x\n" }]],
    ["JSON escape", inClaim, escaped(recordOf(inClaim))],
    ["discarded middle", [{ id: "P1", transcript: middle }]],
    ["final proof", [...CLEAN, { id: "P3", transcript: `last ${MARK}\n` }]],
    [
      "joined after stripping",
      [{ id: "P1", transcript: `${MARK.slice(0, 6)}\u001b[1m${MARK.slice(6)}\n` }],
    ],
  ])("a secret in the %s suppresses the whole result", (_, runs, record) => {
    base();
    committed(runs, record);
    const result = prepare({ extraScan: () => false });
    expect(result).toEqual({ skipped: "secret-shaped text" });
    expect(JSON.stringify(result)).not.toContain(MARK.slice(4));
  });

  it("the JSON escape and the stripped join hide the marker from the raw bytes alone", () => {
    expect(escaped(recordOf(inClaim))).not.toContain(MARK);
    expect(`${MARK.slice(0, 6)}\u001b[1m${MARK.slice(6)}`).not.toContain(MARK);
  });

  it("a scan that fails releases nothing and shows nothing of its error", () => {
    base();
    committed();
    const result = prepare({
      extraScan: () => {
        throw new Error(MARK);
      },
    });
    expect(result).toEqual({ skipped: "scan incomplete" });
    expect(JSON.stringify(result)).not.toContain(MARK);
  });

  it("an extra finding suppresses the result", () => {
    base();
    committed();
    expect(prepare({ extraScan: (bytes) => Buffer.from(bytes).includes("two") })).toEqual({
      skipped: "secret-shaped text",
    });
  });

  it("a clean twin releases exactly the requests it scanned", () => {
    base();
    committed([...CLEAN, { id: "P3", claim: "uses a token", transcript: lines(100) }]);
    const scanned: string[] = [];
    const extraScan = (bytes: Uint8Array) => {
      scanned.push(Buffer.from(bytes).toString("utf8"));
      return false;
    };
    const result = released(prepare({ extraScan }));
    expect(result.proofs).toEqual(["P1", "P2", "P3"]);
    expect(result.questions.every((q) => "request" in q)).toBe(true);
    for (const q of result.questions) {
      if ("request" in q) expect(scanned).toContain(JSON.stringify(q.request));
    }
    expect(scanned).toContain(lines(100));
  });
});
