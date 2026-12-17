import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { STOP_STATE_PATH, normalizeReport } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { CODECS, HARNESSES } from "./codecs.ts";
import type { Harness } from "./codecs.ts";
import {
  ERROR_NEXT,
  LAST_ROUND,
  POLICY_NEXT,
  ticketHandoff,
  ticketNext,
  unfinishedNote,
} from "./reason.ts";
import { stopHook } from "./stop.ts";
import type { GateRunner, StopHookOptions } from "./stop.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
/** Tests here run git and gate checks as child processes. */
const SLOW = { timeout: 30_000 };

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo.
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-hook-"));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * A copy of `fixtures/hook/repo` (policy prefix `bot/`) with `fixtures/gate/slow.json`, committed
 * on `main`, `refs/remotes/origin/main` at that commit, then `branch` checked out.
 */
function repo(branch = "bot/7-probe"): string {
  const dir = tempDir();
  cpSync(FIXTURE, dir, { recursive: true });
  cpSync(join(REPO_ROOT, "fixtures/gate/slow.json"), join(dir, "slow.json"));
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
  return dir;
}

const RED_REPORT = "✖ x\n\n✖ x\nfailed\n\ngate: RED (x)";
const red: GateRunner = () => Promise.resolve({ report: RED_REPORT, green: false, red: ["x"] });
const green: GateRunner = () =>
  Promise.resolve({ report: "✔ x\n\ngate: GREEN", green: true, red: [] });
const unreachable: GateRunner = () => Promise.reject(new Error("the gate must not run"));

type Extra = Partial<Omit<StopHookOptions, "stdin" | "cwd" | "env">>;

/** Runs the hook in `dir` as Claude Code would call it; returns stdout, stderr and the parsed block. */
async function stop(dir: string, stdin: string, runner?: GateRunner, extra: Extra = {}) {
  const options = { harness: "claude" as const, stdin, cwd: dir, env: ENV, ...extra };
  const { stdout, stderr } = await stopHook(options, runner);
  const block = stdout === "" ? null : (JSON.parse(stdout) as { decision: string; reason: string });
  return { stdout, stderr, reason: block?.reason ?? null };
}

const FRESH = '{"stop_hook_active":false}';
const ACTIVE = '{"stop_hook_active":true}';
const statePath = (dir: string) => join(dir, STOP_STATE_PATH);
const readState = (dir: string): unknown => JSON.parse(readFileSync(statePath(dir), "utf8"));

/** A harness's stop input as its documentation shows it (`fixtures/hook/input/`), with `fields`. */
function documented(name: string, fields: Record<string, unknown> = {}): string {
  const path = join(REPO_ROOT, "fixtures/hook/input", name);
  return JSON.stringify({ ...(JSON.parse(readFileSync(path, "utf8")) as object), ...fields });
}

describe("codecs", () => {
  it("reads stop_hook_active and session_id the same way for claude, omp and codex", () => {
    for (const codec of [CODECS.claude, CODECS.omp, CODECS.codex]) {
      expect(codec.parse('{"stop_hook_active":true,"session_id":"s1","cwd":"/x"}')).toEqual({
        active: true,
        session: "s1",
      });
      expect(codec.parse(FRESH)).toEqual({ active: false });
      expect(codec.parse('{"stop_hook_active":"yes","session_id":""}')).toEqual({});
    }
  });

  it("reads empty stdin, invalid JSON and non-objects as {} for claude, omp, cursor and codex", () => {
    for (const stdin of ["", "not json", "[]", "null", "42", '"x"', "{"]) {
      for (const codec of Object.values(CODECS)) expect(codec.parse(stdin)).toEqual({});
    }
  });

  it("codex: reads its documented Stop input", () => {
    expect(CODECS.codex.parse(documented("codex-stop.json"))).toEqual({
      active: false,
      session: "thr_123",
    });
    const continued = documented("codex-stop.json", { stop_hook_active: true });
    expect(CODECS.codex.parse(continued)).toEqual({ active: true, session: "thr_123" });
  });

  it("cursor: reads loop_count, conversation_id and an aborted status from its stop input", () => {
    const read = (fields: Record<string, unknown>) =>
      CODECS.cursor.parse(documented("cursor-stop.json", fields));
    expect(read({})).toEqual({ active: false, session: "conv-123" });
    expect(read({ loop_count: 3 })).toEqual({ active: true, session: "conv-123" });
    expect(read({ status: "aborted" })).toEqual({
      active: false,
      session: "conv-123",
      aborted: true,
    });
    expect(read({ status: "error" })).toEqual({ active: false, session: "conv-123" });
    // Cursor's stop input has no stop_hook_active; the field means nothing to this codec.
    expect(CODECS.cursor.parse(ACTIVE)).toEqual({});
  });

  it("cursor: a missing, negative, fractional or non-number loop_count leaves active absent", () => {
    expect(CODECS.cursor.parse('{"status":"completed"}')).toEqual({});
    for (const loops of [-1, 1.5, "1", null, true, []]) {
      const stdin = JSON.stringify({ status: "completed", loop_count: loops });
      expect(CODECS.cursor.parse(stdin)).toEqual({});
    }
  });

  it("cursor: an empty or non-string conversation_id leaves session absent", () => {
    for (const id of ["", 7, null, ["conv-123"]]) {
      const stdin = JSON.stringify({ loop_count: 0, conversation_id: id });
      expect(CODECS.cursor.parse(stdin)).toEqual({ active: false });
    }
  });

  it("renders Claude Code's block and allow", () => {
    expect(CODECS.claude.render({ block: true, reason: 'say "x"' })).toBe(
      '{"decision":"block","reason":"say \\"x\\""}\n',
    );
    expect(CODECS.claude.render({ block: false })).toBe("");
  });

  it("renders the omp extension's block and allow", () => {
    expect(CODECS.omp.render({ block: true, reason: "r" })).toBe('{"block":true,"reason":"r"}\n');
    expect(CODECS.omp.render({ block: false })).toBe('{"block":false}\n');
  });

  it("cursor: renders a block as followup_message and an allow as {}", () => {
    expect(CODECS.cursor.render({ block: true, reason: 'say "x"' })).toBe(
      '{"followup_message":"say \\"x\\""}\n',
    );
    expect(CODECS.cursor.render({ block: false })).toBe("{}\n");
  });

  it("codex: renders a block as decision block and an allow as {}, never plain text", () => {
    expect(CODECS.codex.render({ block: true, reason: "r" })).toBe(
      '{"decision":"block","reason":"r"}\n',
    );
    expect(CODECS.codex.render({ block: false })).toBe("{}\n");
  });
});

describe("hook stop: the case table", () => {
  it(
    "allows off a ticket branch and on a detached HEAD without running the gate or touching the state",
    SLOW,
    async () => {
      const dir = repo("main");
      mkdirSync(join(dir, ".aletha/.cache"));
      writeFileSync(statePath(dir), "kept");
      expect((await stop(dir, FRESH, unreachable)).stdout).toBe("");
      git(dir, "switch", "-q", "-c", "bot/x-7");
      expect((await stop(dir, FRESH, unreachable)).stdout).toBe("");
      git(dir, "checkout", "-q", "--detach");
      expect((await stop(dir, FRESH, unreachable)).stdout).toBe("");
      expect(readFileSync(statePath(dir), "utf8")).toBe("kept");
    },
  );

  it("allows a ticket whose blocked-<N> marker exists, and only that ticket", SLOW, async () => {
    const dir = repo();
    mkdirSync(join(dir, ".aletha/.cache"));
    writeFileSync(join(dir, ".aletha/.cache/blocked-8"), "");
    expect((await stop(dir, FRESH, red)).reason).toContain("gate: RED (x)");
    writeFileSync(join(dir, ".aletha/.cache/blocked-7"), "");
    expect((await stop(dir, FRESH, unreachable)).stdout).toBe("");
  });

  it("allows a green gate and clears the state", SLOW, async () => {
    const dir = repo();
    await stop(dir, FRESH, red);
    expect(existsSync(statePath(dir))).toBe(true);
    expect(await stop(dir, ACTIVE, green)).toEqual({ stdout: "", stderr: "", reason: null });
    expect(existsSync(statePath(dir))).toBe(false);
  });

  it(
    "blocks a red gate with the report and the next step, and counts the block",
    SLOW,
    async () => {
      const dir = repo();
      const { reason } = await stop(dir, FRESH, red);
      expect(reason).toBe(`${RED_REPORT}\n\n${ticketNext(7)}`);
      expect(reason).toContain("`.aletha/.cache/blocked-7` lets the session stop");
      expect(readState(dir)).toEqual({ session: null, hash: null, blocks: 1, handoff: false });
    },
  );

  it(
    "runs gate run --changed in the work tree's top level with the given config",
    SLOW,
    async () => {
      const dir = repo();
      mkdirSync(join(dir, "sub"));
      const { reason } = await stop(join(dir, "sub"), FRESH, undefined, { config: "red.json" });
      expect(reason).toContain("✖ always-red\nred on purpose\nfix: make it green");
    },
  );

  it(
    "allows a gate the budget cut off before any finished check was red, names the unfinished checks and leaves the state",
    SLOW,
    async () => {
      const dir = repo();
      await stop(dir, FRESH, red);
      const saved = readState(dir);
      // fixtures/gate/slow.json: `slow` never ends within its 1 s budget, so `after` never starts.
      const cut = await stop(dir, ACTIVE, undefined, { config: "slow.json" });
      expect(cut).toEqual({ stdout: "", stderr: unfinishedNote(["slow", "after"]), reason: null });
      expect(readState(dir)).toEqual(saved);
    },
  );

  it("a cut-off stop uses no round: the next red stop continues the count", SLOW, async () => {
    const report = "✔ a\n✖ b\n\n✖ b\ntimed out after the gate's budget of 9 s\n\ngate: RED (b)";
    const cutOff: GateRunner = () =>
      Promise.resolve({ report, green: false, red: ["b"], outOfBudget: ["b"] });
    const dir = repo();
    await stop(dir, FRESH, red);
    expect((await stop(dir, ACTIVE, cutOff)).stderr).toBe(
      "hook stop: the gate's budget ended before b finished and no check that finished is red, " +
        "so the stop goes through without a verdict on it; leave it to the gate before the " +
        "merge. The loop guard's count is unchanged.\n",
    );
    expect((await stop(dir, ACTIVE, red)).reason).toBe(`${RED_REPORT}\n\n${ticketNext(7)}`);
    expect(readState(dir)).toMatchObject({ blocks: 2, handoff: false });
  });

  it(
    "blocks a gate with a finished red check, also when the budget cut off others",
    SLOW,
    async () => {
      const report = "✖ x\n✖ y\n\n✖ x\nfailed\n\n✖ y\nnot run: the gate's budget of 9 s was spent";
      const redAndCut: GateRunner = () =>
        Promise.resolve({ report, green: false, red: ["x", "y"] });
      const { reason, stderr } = await stop(repo(), FRESH, redAndCut);
      expect(reason).toBe(`${report}\n\n${ticketNext(7)}`);
      expect(stderr).toBe("");
    },
  );

  it(
    "runs every check but those stop.skip names; without stop.skip, every check",
    SLOW,
    async () => {
      const seen: (readonly string[] | undefined)[] = [];
      const recording: GateRunner = (config, options) => {
        seen.push(options?.only);
        return green(config, options);
      };
      const dir = repo();
      await stop(dir, FRESH, recording, { config: "skip.json" });
      await stop(dir, FRESH, recording, { config: "red.json" });
      expect(seen).toEqual([["always-green"], undefined]);
      // The real gate: the skipped red check never runs, so the stop is allowed.
      expect(await stop(dir, FRESH, undefined, { config: "skip.json" })).toEqual({
        stdout: "",
        stderr: "",
        reason: null,
      });
    },
  );

  it("blocks with the refusal when the gate refuses to run", SLOW, async () => {
    const dir = repo();
    const missing = await stop(dir, FRESH, undefined, { config: "nope.json" });
    expect(missing.reason).toBe(
      `gate: no config at nope.json; create it or pass --config\n\n${ticketNext(7)}`,
    );
    const base = await stop(dir, FRESH, undefined, { config: "red.json", base: "origin/nope" });
    expect(base.reason).toContain("gate: base origin/nope does not resolve to a commit");
    writeFileSync(join(dir, "invalid.json"), '{"schema":1}');
    const invalid = await stop(dir, FRESH, undefined, { config: "invalid.json" });
    expect(invalid.reason).toMatch(/^gate config invalid: invalid\.json\n {2}checks: /);
  });

  it("caps the report at 60 lines in the reason, but hashes all of it", SLOW, async () => {
    const dir = repo();
    const lines = (last: string) => [
      ...Array.from({ length: 98 }, (_, i) => `l${String(i)}`),
      last,
    ];
    const long =
      (tail: string): GateRunner =>
      () =>
        Promise.resolve({
          report: [...lines(tail), "gate: RED (x)"].join("\n"),
          green: false,
          red: ["x"],
        });
    const { reason } = await stop(dir, FRESH, long("a"));
    const shown = (reason ?? "").split("\n\n")[0]?.split("\n") ?? [];
    expect(shown).toHaveLength(60);
    expect(shown.slice(-2)).toEqual(["… 41 more lines", "gate: RED (x)"]);
    expect((await stop(dir, ACTIVE, long("a"))).reason).toBe(reason);
    // Line 99 differs, past the cap: progress, so this is the third round, not a repeat.
    const third = (await stop(dir, ACTIVE, long("b"))).reason;
    expect(third).toBe(`${(reason ?? "").split("\n\n")[0] ?? ""}\n\n${ticketHandoff(7, 3)}`);
    expect((await stop(dir, ACTIVE, long("b"))).stdout).toBe("");
  });

  it(
    "blocks with the policy's problems when it is missing or invalid, on any branch",
    SLOW,
    async () => {
      const dir = repo("main");
      const policy = join(dir, ".aletha/policy.json");
      const invalid = JSON.parse(readFileSync(policy, "utf8")) as Record<string, unknown>;
      delete invalid.branchPrefix;
      writeFileSync(policy, JSON.stringify(invalid));
      const { reason } = await stop(dir, FRESH, unreachable);
      expect(reason).toContain("hook stop: .aletha/policy.json cannot be used:\n  branchPrefix: ");
      expect(reason?.endsWith(POLICY_NEXT)).toBe(true);
      rmSync(policy);
      expect((await stop(dir, FRESH, unreachable)).reason).toBe(
        `hook stop: .aletha/policy.json is missing\n\n${POLICY_NEXT}`,
      );
    },
  );

  it("blocks outside a git work tree", SLOW, async () => {
    const { reason } = await stop(tempDir(), FRESH, unreachable);
    expect(reason).toMatch(/^hook stop: the working directory is not in a git work tree \(.+\)/);
  });

  it(
    "reports an internal error as a block; the last round says the next stop goes through",
    SLOW,
    async () => {
      const dir = repo();
      const crash: GateRunner = () => Promise.reject(new Error("boom"));
      const first = await stop(dir, FRESH, crash);
      expect(first.reason).toBe(`hook stop: internal error: boom\n\n${ERROR_NEXT}`);
      expect((await stop(dir, ACTIVE, crash)).reason).toBe(first.reason);
      expect((await stop(dir, ACTIVE, crash)).reason).toBe(`${first.reason ?? ""} ${LAST_ROUND}`);
      expect((await stop(dir, ACTIVE, crash)).stdout).toBe("");
      expect(existsSync(statePath(dir))).toBe(false);
    },
  );

  it(
    "reads empty stdin and invalid JSON as {}: a fresh stop when no state is saved",
    SLOW,
    async () => {
      const dir = repo();
      expect((await stop(dir, "", red)).reason).toContain("gate: RED (x)");
      expect(readState(dir)).toEqual({ session: null, hash: null, blocks: 1, handoff: false });
      rmSync(statePath(dir));
      expect((await stop(dir, "{not json", red)).reason).toContain("gate: RED (x)");
    },
  );

  it("counts an unreadable or invalid state file as none", SLOW, async () => {
    const dir = repo();
    mkdirSync(join(dir, ".aletha/.cache"));
    for (const content of ["garbage", '{"session":null,"hash":"h","blocks":-1}']) {
      writeFileSync(statePath(dir), content);
      expect((await stop(dir, "{}", red)).reason).toContain("gate: RED (x)");
      expect(readState(dir)).toEqual({ session: null, hash: null, blocks: 1, handoff: false });
    }
  });

  it("holds only a fresh stop when the state cannot be saved, and says so", SLOW, async () => {
    const dir = repo();
    writeFileSync(join(dir, ".aletha/.cache"), "a file where the cache directory belongs");
    const fresh = await stop(dir, FRESH, red);
    expect(fresh.reason).toMatch(
      /\n\nThe stop hook holds only this fresh stop: the loop guard cannot save \.aletha\/\.cache\/stop-state\.json \(E[A-Z]+\)\.$/,
    );
    for (const stdin of [ACTIVE, "{}"]) {
      const other = await stop(dir, stdin, red);
      expect(other.stdout).toBe("");
      expect(other.stderr).toMatch(
        /^hook stop: the gate is red, but the loop guard cannot save \.aletha\/\.cache\/stop-state\.json \(E[A-Z]+\), so the session may stop\n$/,
      );
    }
  });
});

describe("hook stop: cursor and codex", () => {
  const REASON = `${RED_REPORT}\n\n${ticketNext(7)}`;
  const HANDOFF = `${RED_REPORT}\n\n${ticketHandoff(7, 3)}`;
  const followup = `${JSON.stringify({ followup_message: REASON })}\n`;
  const handOver = `${JSON.stringify({ followup_message: HANDOFF })}\n`;
  const continueWith = `${JSON.stringify({ decision: "block", reason: REASON })}\n`;
  const cursorStop = (fields: Record<string, unknown>) => documented("cursor-stop.json", fields);
  const codexStop = (active: boolean) =>
    documented("codex-stop.json", { stop_hook_active: active });

  async function out(harness: Harness, dir: string, stdin: string, runner?: GateRunner) {
    return (await stopHook({ harness, stdin, cwd: dir, env: ENV }, runner)).stdout;
  }

  it(
    "cursor: blocks a red gate with followup_message; loop_count leads to a hand-over, then a release",
    SLOW,
    async () => {
      const dir = repo();
      expect(await out("cursor", dir, cursorStop({ loop_count: 0 }), red)).toBe(followup);
      expect(readState(dir)).toEqual({
        session: "conv-123",
        hash: null,
        blocks: 1,
        handoff: false,
      });
      expect(await out("cursor", dir, cursorStop({ loop_count: 1 }), red)).toBe(followup);
      expect(await out("cursor", dir, cursorStop({ loop_count: 2 }), red)).toBe(handOver);
      expect(await out("cursor", dir, cursorStop({ loop_count: 3 }), red)).toBe("{}\n");
      expect(existsSync(statePath(dir))).toBe(false);
    },
  );

  it(
    "cursor: a fresh stop (loop_count 0) restarts the count after an interrupted turn",
    SLOW,
    async () => {
      const dir = repo();
      await out("cursor", dir, cursorStop({ loop_count: 0 }), red);
      await out("cursor", dir, cursorStop({ loop_count: 1 }), red);
      // The turn ended here with a hash saved; the next turn's first stop is blocked again.
      expect(await out("cursor", dir, cursorStop({ loop_count: 0 }), red)).toBe(followup);
      expect(readState(dir)).toEqual({
        session: "conv-123",
        hash: null,
        blocks: 1,
        handoff: false,
      });
    },
  );

  it(
    "cursor: an aborted stop is allowed without running the gate and ends the loop",
    SLOW,
    async () => {
      const dir = repo();
      await out("cursor", dir, cursorStop({ loop_count: 0 }), red);
      await out("cursor", dir, cursorStop({ loop_count: 1 }), red);
      const aborted = cursorStop({ status: "aborted", loop_count: 2 });
      expect(await out("cursor", dir, aborted, unreachable)).toBe("{}\n");
      expect(existsSync(statePath(dir))).toBe(false);
      // Should Cursor not reset loop_count for the next turn, its first red stop is still blocked.
      expect(await out("cursor", dir, cursorStop({ loop_count: 2 }), red)).toBe(followup);
      // Outside a git work tree the user's stop is not held either; the state there is removed.
      const elsewhere = tempDir();
      mkdirSync(join(elsewhere, ".aletha/.cache"), { recursive: true });
      writeFileSync(statePath(elsewhere), "{}");
      expect(await out("cursor", elsewhere, aborted, unreachable)).toBe("{}\n");
      expect(existsSync(statePath(elsewhere))).toBe(false);
    },
  );

  it('cursor: only the exact status "aborted" skips the gate', SLOW, async () => {
    const dir = repo();
    for (const status of ["Aborted", "cancelled", true, null]) {
      expect(await out("cursor", dir, cursorStop({ status }), red)).toBe(followup);
    }
    expect(await out("cursor", dir, '{"loop_count":0}', red)).toBe(followup);
  });

  it('cursor: status "error" is gated like "completed"', SLOW, async () => {
    const dir = repo();
    expect(await out("cursor", dir, cursorStop({ status: "error" }), red)).toBe(followup);
    expect(await out("cursor", dir, cursorStop({ status: "error" }), green)).toBe("{}\n");
  });

  it("cursor: a missing loop_count leaves the continuation to the saved state", SLOW, async () => {
    const dir = repo();
    const stdin = '{"status":"completed","conversation_id":"conv-123"}';
    expect(await out("cursor", dir, stdin, red)).toBe(followup);
    expect(await out("cursor", dir, stdin, red)).toBe(followup);
    expect(await out("cursor", dir, stdin, red)).toBe(handOver);
    expect(await out("cursor", dir, stdin, red)).toBe("{}\n");
  });

  it(
    "codex: blocks a red gate with decision block, stop_hook_active leads to a hand-over, then a release",
    SLOW,
    async () => {
      const dir = repo();
      expect(await out("codex", dir, codexStop(false), red)).toBe(continueWith);
      expect(readState(dir)).toEqual({ session: "thr_123", hash: null, blocks: 1, handoff: false });
      expect(await out("codex", dir, codexStop(true), red)).toBe(continueWith);
      const handOverCodex = `${JSON.stringify({ decision: "block", reason: HANDOFF })}\n`;
      expect(await out("codex", dir, codexStop(true), red)).toBe(handOverCodex);
      expect(await out("codex", dir, codexStop(true), red)).toBe("{}\n");
      expect(await out("codex", dir, codexStop(false), green)).toBe("{}\n");
    },
  );
});

describe("hook stop: stop.next", () => {
  /** The report of the fixture's `red.json` as the real runner prints it. */
  const FIXTURE_REPORT = [
    "✔ always-green",
    "✖ always-red",
    "",
    "✖ always-red",
    "red on purpose",
    "fix: make it green",
    "",
    "gate: RED (always-red)",
  ].join("\n");

  /** The reason in a harness's stdout, or null on an allow. */
  function reasonIn(harness: Harness, stdout: string): string | null {
    const verdict = JSON.parse(stdout === "" ? "{}" : stdout) as Record<string, unknown>;
    const reason = harness === "cursor" ? verdict.followup_message : verdict.reason;
    return typeof reason === "string" ? reason : null;
  }

  /** Writes the fixture's `red.json` with `stop` as `name` in `dir`; returns `name`. */
  function redWithStop(dir: string, name: string, stop: unknown): string {
    const red = JSON.parse(readFileSync(join(dir, "red.json"), "utf8")) as object;
    writeFileSync(join(dir, name), JSON.stringify({ ...red, stop }));
    return name;
  }

  it(
    "stop.next: ends the reason with the configured text, every {issue} replaced, under claude, omp, cursor and codex",
    SLOW,
    async () => {
      const dir = repo();
      const next =
        'Finish with `ticket ship`. Blocked: `ticket block {issue} "<question>"` (#{issue}).';
      const config = redWithStop(dir, "next.json", { next });
      const expected = `${FIXTURE_REPORT}\n\nFinish with \`ticket ship\`. Blocked: \`ticket block 7 "<question>"\` (#7).`;
      for (const harness of HARNESSES) {
        rmSync(statePath(dir), { force: true });
        const { stdout } = await stopHook({ harness, stdin: "{}", cwd: dir, env: ENV, config });
        expect([harness, reasonIn(harness, stdout)]).toEqual([harness, expected]);
      }
    },
  );

  it("stop.next: without a stop key the reason keeps today's next step", SLOW, async () => {
    const { reason } = await stop(repo(), FRESH, undefined, { config: "red.json" });
    expect(reason).toBe(`${FIXTURE_REPORT}\n\n${ticketNext(7)}`);
  });

  it(
    "stop.next: a blank stop.next blocks with the config's refusal naming it and today's next step",
    SLOW,
    async () => {
      const dir = repo();
      const config = redWithStop(dir, "blank.json", { next: "  " });
      const { reason } = await stop(dir, FRESH, undefined, { config });
      expect(reason).toBe(
        `gate config invalid: blank.json\n  stop.next: must not be blank\n\n${ticketNext(7)}`,
      );
    },
  );

  it(
    "stop.next: also ends a refusal of a valid config (a base that does not resolve)",
    SLOW,
    async () => {
      const dir = repo();
      const config = redWithStop(dir, "next.json", { next: "Park #{issue}." });
      const { reason } = await stop(dir, FRESH, undefined, { config, base: "origin/nope" });
      expect(reason).toMatch(
        /^gate: base origin\/nope does not resolve to a commit[^]*\n\nPark #7\.$/,
      );
    },
  );

  it(
    "stop.next: after a 100-line report the report keeps 60 lines and a long text stays whole",
    SLOW,
    async () => {
      const dir = repo();
      const text = `${"step ".repeat(1000)}{issue}`;
      const config = redWithStop(dir, "long.json", { next: text });
      const lines = Array.from({ length: 99 }, (_, i) => `l${String(i)}`);
      const long: GateRunner = () =>
        Promise.resolve({
          report: [...lines, "gate: RED (x)"].join("\n"),
          green: false,
          red: ["x"],
        });
      const shown = ((await stop(dir, FRESH, long, { config })).reason ?? "").split("\n");
      expect(shown).toHaveLength(62);
      expect(shown.slice(57, 62)).toEqual([
        "l57",
        "… 41 more lines",
        "gate: RED (x)",
        "",
        `${"step ".repeat(1000)}7`,
      ]);
    },
  );

  it(
    "stop.next: a text with $(…), backticks and $& ends the reason verbatim and nothing in it runs",
    SLOW,
    async () => {
      const dir = repo();
      const next = "Run `touch ran-backtick`, $(touch ran-subst), $& and $HOME for {issue}.";
      const config = redWithStop(dir, "shell.json", { next });
      const { reason } = await stop(dir, FRESH, undefined, { config });
      const tail = "Run `touch ran-backtick`, $(touch ran-subst), $& and $HOME for 7.";
      expect(reason).toBe(`${FIXTURE_REPORT}\n\n${tail}`);
      expect([existsSync(join(dir, "ran-backtick")), existsSync(join(dir, "ran-subst"))]).toEqual([
        false,
        false,
      ]);
    },
  );
});

describe("hook stop: rounds and the hand-over round", () => {
  const NEXT = `${RED_REPORT}\n\n${ticketNext(7)}`;
  const handoff = (round: number) => `${RED_REPORT}\n\n${ticketHandoff(7, round)}`;
  const RED_HASH = createHash("sha256").update(normalizeReport(RED_REPORT)).digest("hex");

  /** Writes a valid gate config with `stop` as `name` in `dir`; returns `name`. */
  function withStop(dir: string, name: string, stop: object): string {
    const config = { schema: 1, checks: [{ id: "x", run: "true" }], stop };
    writeFileSync(join(dir, name), JSON.stringify(config));
    return name;
  }

  /** Each harness's fresh stop and continuation, and where its block keeps the reason. */
  const STOPS: Record<Harness, { fresh: string; active: string; key: string }> = {
    claude: { fresh: FRESH, active: ACTIVE, key: "reason" },
    omp: { fresh: FRESH, active: ACTIVE, key: "reason" },
    cursor: { fresh: '{"loop_count":0}', active: '{"loop_count":1}', key: "followup_message" },
    codex: { fresh: FRESH, active: ACTIVE, key: "reason" },
  };

  it(
    "default: block, block, then the hand-over step ends the third round's reason; the fourth stop goes",
    SLOW,
    async () => {
      const dir = repo();
      const reasons: (string | null)[] = [];
      for (const stdin of [FRESH, ACTIVE, ACTIVE])
        reasons.push((await stop(dir, stdin, red)).reason);
      expect(reasons).toEqual([NEXT, NEXT, handoff(3)]);
      expect(reasons[2]).toMatch(/\n\nRound 3 and the gate is still red: stop fixing\. Hand over/);
      expect(readState(dir)).toEqual({ session: null, hash: RED_HASH, blocks: 3, handoff: true });
      expect(await stop(dir, ACTIVE, red)).toEqual({ stdout: "", stderr: "", reason: null });
      expect(existsSync(statePath(dir))).toBe(false);
    },
  );

  it(
    "stop.rounds and stop.handoff: the hand-over text with {issue} and {rounds} filled in literally, under claude, omp, cursor and codex",
    SLOW,
    async () => {
      const dir = repo();
      const text = 'Round {rounds} of #{issue}: `ticket block {issue} "<q>"`, $(touch ran) and $&.';
      const config = withStop(dir, "handoff.json", { rounds: 2, handoff: text });
      const filled = 'Round 2 of #7: `ticket block 7 "<q>"`, $(touch ran) and $&.';
      for (const harness of HARNESSES) {
        const { fresh, active, key } = STOPS[harness];
        const run = async (stdin: string) => {
          const { stdout } = await stopHook({ harness, stdin, cwd: dir, env: ENV, config }, red);
          return (JSON.parse(stdout === "" ? "{}" : stdout) as Record<string, unknown>)[key];
        };
        expect([harness, await run(fresh)]).toEqual([harness, NEXT]);
        expect([harness, await run(active)]).toEqual([harness, `${RED_REPORT}\n\n${filled}`]);
        expect([harness, await run(active)]).toEqual([harness, undefined]);
      }
      expect(existsSync(join(dir, "ran"))).toBe(false);
    },
  );

  it("stop.rounds 1: the first block is the hand-over round", SLOW, async () => {
    const dir = repo();
    const config = withStop(dir, "one.json", { rounds: 1 });
    expect((await stop(dir, FRESH, red, { config })).reason).toBe(handoff(1));
    expect((await stop(dir, ACTIVE, red, { config })).stdout).toBe("");
  });

  it(
    "a state saved before the hand-over round (no handoff key) gets the hand-over block, then goes",
    SLOW,
    async () => {
      const dir = repo();
      mkdirSync(join(dir, ".aletha/.cache"));
      writeFileSync(statePath(dir), JSON.stringify({ session: null, hash: RED_HASH, blocks: 2 }));
      expect((await stop(dir, ACTIVE, red)).reason).toBe(handoff(3));
      expect((await stop(dir, ACTIVE, red)).stdout).toBe("");
      writeFileSync(statePath(dir), JSON.stringify({ session: null, hash: "other", blocks: 7 }));
      expect((await stop(dir, "{}", red)).reason).toBe(handoff(8));
      expect((await stop(dir, "{}", red)).stdout).toBe("");
    },
  );

  it(
    "a policy problem keeps its next step; its last round adds that the next stop goes",
    SLOW,
    async () => {
      const dir = repo("main");
      rmSync(join(dir, ".aletha/policy.json"));
      const reasons: (string | null)[] = [];
      for (const stdin of [FRESH, ACTIVE, ACTIVE]) {
        reasons.push((await stop(dir, stdin, unreachable)).reason);
      }
      const missing = "hook stop: .aletha/policy.json is missing";
      expect(reasons).toEqual([
        `${missing}\n\n${POLICY_NEXT}`,
        `${missing}\n\n${POLICY_NEXT}`,
        `${missing}\n\n${POLICY_NEXT} ${LAST_ROUND}`,
      ]);
      expect((await stop(dir, ACTIVE, unreachable)).stdout).toBe("");
    },
  );

  it.each([1, 3, 5, 8])(
    "rounds %i: an abort removes a state without handoff; a state that cannot be written holds only a fresh stop",
    async (rounds) => {
      const dir = repo();
      const config = withStop(dir, "rounds.json", { rounds });
      const cursor = (stdin: string) =>
        stopHook({ harness: "cursor", stdin, cwd: dir, env: ENV, config }, red);
      await cursor('{"loop_count":0}');
      expect(readState(dir)).toEqual({
        session: null,
        hash: null,
        blocks: 1,
        handoff: rounds === 1,
      });
      expect((await cursor('{"status":"aborted","loop_count":1}')).stdout).toBe("{}\n");
      expect(existsSync(statePath(dir))).toBe(false);

      rmSync(join(dir, ".aletha/.cache"), { recursive: true, force: true });
      writeFileSync(join(dir, ".aletha/.cache"), "a file where the cache directory belongs");
      const fresh = await stop(dir, FRESH, red, { config });
      const step = rounds === 1 ? handoff(1) : NEXT;
      expect(
        fresh.reason?.startsWith(`${step}\n\nThe stop hook holds only this fresh stop: `),
      ).toBe(true);
      const other = await stop(dir, ACTIVE, red, { config });
      expect([other.stdout, other.stderr.endsWith("so the session may stop\n")]).toEqual([
        "",
        true,
      ]);
    },
    30_000,
  );
});

describe("hook stop: the command", () => {
  function cli(args: string[], cwd: string, input: string) {
    return spawnSync(process.execPath, [BIN, "hook", "stop", ...args], {
      cwd,
      input,
      encoding: "utf8",
      env: ENV,
    });
  }

  it("answers on stdout in the harness's format and exits 0", SLOW, () => {
    const dir = repo();
    const omp = cli(["--harness", "omp", "--config", "red.json"], dir, FRESH);
    expect(omp.status).toBe(0);
    expect(omp.stdout).toMatch(/^\{"block":true,"reason":"✔ always-green\\n✖ always-red\\n/);
    const allowed = cli(["--harness", "omp", "--config", "green.json"], dir, "");
    expect([allowed.status, allowed.stdout]).toEqual([0, '{"block":false}\n']);
  });

  it("cursor and codex: the command answers in their format and exits 0", SLOW, () => {
    const dir = repo();
    const cursor = cli(["--harness", "cursor", "--config", "red.json"], dir, '{"loop_count":0}');
    expect(cursor.status).toBe(0);
    expect(cursor.stdout).toMatch(/^\{"followup_message":"✔ always-green\\n✖ always-red\\n/);
    const codex = cli(["--harness", "codex", "--config", "green.json"], dir, FRESH);
    expect([codex.status, codex.stdout]).toEqual([0, "{}\n"]);
  });

  it(
    "refuses a missing or unknown --harness with a usage error naming claude, omp, cursor and codex, exit 1",
    SLOW,
    () => {
      const dir = repo();
      const unknown = cli(["--harness", "nope"], dir, FRESH);
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain("Allowed choices are claude, omp, cursor, codex.");
      const missing = cli([], dir, FRESH);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("required option '--harness <name>' not specified");
    },
  );

  it(
    "prints no verdict when the harness kills it at its timeout: the harness decides",
    SLOW,
    async () => {
      const dir = repo();
      // The check plays the harness: once it runs, it sends SIGTERM to the hook, its parent.
      const run = 'kill -TERM $PPID; node -e "setTimeout(() => {}, 20000)"';
      writeFileSync(
        join(dir, "kill.json"),
        JSON.stringify({ schema: 1, checks: [{ id: "kill", run }] }),
      );
      const args = [BIN, "hook", "stop", "--harness", "claude", "--config", "kill.json"];
      const child = spawn(process.execPath, args, { cwd: dir, env: ENV });
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      child.stdin.end(FRESH);
      const [code, signal] = (await once(child, "exit")) as [number | null, string | null];
      expect([code, signal, Buffer.concat(chunks).toString()]).toEqual([null, "SIGTERM", ""]);
    },
  );
});

describe("hook stop: policy base", () => {
  /**
   * A copy of `fixtures/hook/repo` without a remote whose policy names `base` (none when null),
   * with `list.json` (one check that prints the changed Markdown files and fails), committed on
   * `trunk`, then `bot/7-probe` with `notes.md` changed and committed.
   */
  function trunkRepo(base: string | null): string {
    const dir = tempDir();
    cpSync(FIXTURE, dir, { recursive: true });
    const path = join(dir, ".aletha/policy.json");
    const policy = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify(base === null ? policy : { ...policy, base }));
    const print =
      'node -e "for (const f of process.argv.slice(1)) console.log(f); process.exit(1)"';
    const check = { id: "list", files: ["**/*.md"], run: "exit 1", changed: `${print} {files}` };
    writeFileSync(join(dir, "list.json"), JSON.stringify({ schema: 1, checks: [check] }));
    writeFileSync(join(dir, "notes.md"), "notes\n");
    writeFileSync(join(dir, "other.md"), "other\n");
    initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "trunk" });
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "switch", "-q", "-c", "bot/7-probe");
    writeFileSync(join(dir, "notes.md"), "notes, on the branch\n");
    git(dir, "commit", "-q", "-am", "branch");
    return dir;
  }

  it("leaves the policy base to gate run in the work tree, so a map-drift row's base stays ahead", async () => {
    const runs: { cwd: string | undefined; base: string | undefined }[] = [];
    const recording: GateRunner = (config, options) => {
      runs.push({ cwd: options?.cwd, base: options?.base });
      return red(config, options);
    };
    const dir = trunkRepo("refs/heads/trunk");
    const top = realpathSync(dir);
    await stop(dir, FRESH, recording);
    await stop(dir, FRESH, recording, { base: "HEAD" });
    // The work tree is the judge whose policy `runGate` reads; only `--base` is passed on.
    expect(runs).toEqual([
      { cwd: top, base: undefined },
      { cwd: top, base: "HEAD" },
    ]);
  });

  it("lists the files changed since the policy base without a remote", SLOW, async () => {
    const { reason } = await stop(trunkRepo("refs/heads/trunk"), FRESH, undefined, {
      config: "list.json",
    });
    expect(reason).toMatch(/^✖ list\n\n✖ list\nnotes\.md\n\ngate: RED \(list\)/);
  });
});
