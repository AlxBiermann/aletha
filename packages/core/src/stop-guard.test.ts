import { describe, expect, it } from "vitest";
import {
  DEFAULT_STOP_ROUNDS,
  MAX_STOP_ROUNDS,
  guardStop,
  normalizeReport,
  parseGateConfig,
  parseStopState,
} from "./index.ts";
import type { StopDecision, StopGate, StopInput, StopState } from "./index.ts";

const A = "report-a";
const B = "report-b";
const RED_A = { green: false, hash: A };
const RED_B = { green: false, hash: B };
const GREEN = { green: true, hash: "" };
const ALLOW: StopDecision = { block: false, next: null };

/** Claude Code honours eight stop-hook continuations in a row and overrides the ninth block. */
const CLAUDE_CODE_CONTINUATIONS = 8;

describe("stop.reflect of the gate config", () => {
  const config = (stop: unknown) =>
    parseGateConfig({ schema: 1, checks: [{ id: "x", run: "true" }], stop });

  it("takes a whole number of minutes, and is absent when the config names none", () => {
    expect(config({ reflect: { afterMinutes: 1 } }).stop?.reflect).toEqual({ afterMinutes: 1 });
    expect(config({ rounds: 2 }).stop?.reflect).toBeUndefined();
  });

  it.each([0, -5, 1.5, "60", null, undefined])("refuses reflect after %j minutes", (minutes) => {
    expect(() => config({ reflect: { afterMinutes: minutes } })).toThrow(
      "stop.reflect.afterMinutes: must be a whole number of minutes, at least 1",
    );
  });

  it("refuses reflect with another key", () => {
    expect(() => config({ reflect: { afterMinutes: 60, block: true } })).toThrow("stop.reflect");
  });
});

/** Feeds the stops one after another through the guard, saving each next state, as the hook does. */
function run(
  stops: readonly [StopInput, StopGate][],
  rounds: number,
  start: StopState | null = null,
): StopDecision[] {
  let saved = start;
  return stops.map(([stop, gate]) => {
    const decision = guardStop(stop, gate, saved, rounds);
    saved = decision.next;
    return decision;
  });
}

/** What each decision is: `block`, `handoff` (the hand-over round's block) or `release`. */
function verdicts(decisions: readonly StopDecision[]): string[] {
  return decisions.map((d) => {
    if (!d.block) return "release";
    return d.next?.handoff === true ? "handoff" : "block";
  });
}

/** A fresh stop, then continuations with `hashes` in turn (one per stop). */
function sequence(hashes: readonly string[]): [StopInput, StopGate][] {
  return hashes.map((hash, i) => [{ active: i > 0 }, { green: false, hash }]);
}

/** A report of `count` lines where line `differing` (1-based) reads `variant`. */
function report(count: number, differing: number, variant: string): string {
  return Array.from({ length: count }, (_, i) =>
    i + 1 === differing ? variant : `line ${String(i + 1)}`,
  )
    .concat("gate: RED (x)")
    .join("\n");
}

const state = (
  blocks: number,
  hash: string | null,
  handoff: boolean,
  session: string | null = null,
): StopState => ({ session, hash, blocks, handoff });

/**
 * The transition table, one row per kind of stop and saved state. `aborted` (Cursor's
 * `status: "aborted"`) and a state that cannot be written are the hook's, not the guard's: the
 * hook removes the state on an abort without asking the guard, and allows a continuation it cannot
 * count; `packages/cli/src/hook/hook.test.ts` proves both for the same rounds.
 */
describe.each([1, 3, 5, 8])("loop guard with rounds %i: the transition table", (rounds) => {
  const block = (
    blocks: number,
    hash: string | null,
    session: string | null = null,
    handoff = blocks >= rounds,
  ): StopDecision => ({ block: true, next: { session, hash, blocks, handoff } });
  const below = Math.max(1, rounds - 1);
  const rows: [string, StopInput, StopGate, StopState | null, StopDecision][] = [
    ["green after a block", { active: true }, GREEN, state(1, A, false), ALLOW],
    ["green after the hand-over round", { active: true }, GREEN, state(rounds, A, true), ALLOW],
    ["green without state", {}, GREEN, null, ALLOW],
    ["fresh stop without state", { active: false }, RED_A, null, block(1, null)],
    [
      "fresh stop after the hand-over round: count restarts, handoff cleared",
      { active: false },
      RED_A,
      state(rounds, A, true),
      block(1, null),
    ],
    ["stop without active and without state: fresh", {}, RED_A, null, block(1, null)],
    ["continuation without state", { active: true }, RED_A, null, block(1, A)],
    [
      "continuation after the fresh block (no hash yet): progress",
      { active: true },
      RED_A,
      state(1, null, false),
      block(2, A),
    ],
    [
      "different report: progress, one more block",
      { active: true },
      RED_B,
      state(1, A, false),
      block(2, B),
    ],
    [
      "different report reaching rounds: the hand-over round",
      { active: true },
      RED_B,
      state(below, A, false),
      block(below + 1, B, null, true),
    ],
    [
      "same report (no progress) before rounds: the hand-over round",
      { active: true },
      RED_A,
      state(1, A, false),
      block(2, A, null, true),
    ],
    [
      "different report after the hand-over round: release",
      { active: true },
      RED_B,
      state(rounds, A, true),
      ALLOW,
    ],
    [
      "same report after the hand-over round: release",
      { active: true },
      RED_A,
      state(rounds, A, true),
      ALLOW,
    ],
    [
      "own session's state, stop without active: a continuation",
      { session: "s1" },
      RED_B,
      state(1, A, false, "s1"),
      block(2, B, "s1"),
    ],
    [
      "own session's hand-over state, stop without active: release",
      { session: "s1" },
      RED_A,
      state(rounds, A, true, "s1"),
      ALLOW,
    ],
    [
      "another session's hand-over state, stop without active: none, a fresh block",
      { session: "s2" },
      RED_A,
      state(rounds, A, true, "s1"),
      block(1, null, "s2"),
    ],
    [
      "another session's hand-over state, continuation: none, counted from 1",
      { active: true, session: "s2" },
      RED_A,
      state(rounds, A, true, "s1"),
      block(1, A, "s2"),
    ],
    ["unreadable state: none, a fresh block", {}, RED_A, parseStopState("garbage"), block(1, null)],
    [
      "state written before the hand-over round, same report: hand-over, never a silent release",
      { active: true },
      RED_A,
      parseStopState({ session: null, hash: A, blocks: 2 }),
      block(3, A, null, true),
    ],
    [
      "state written before the hand-over round, different report: counted on",
      { active: true },
      RED_B,
      parseStopState({ session: null, hash: A, blocks: 2 }),
      block(3, B),
    ],
  ];

  it.each(rows)("%s", (_name, stop, gate, saved, expected) => {
    expect(guardStop(stop, gate, saved, rounds)).toEqual(expected);
  });

  it("releases a red stop only from a saved hand-over state of the same session", () => {
    const states: (StopState | null)[] = [null];
    for (const session of [null, "s1"]) {
      for (const hash of [null, A]) {
        for (let blocks = 1; blocks <= MAX_STOP_ROUNDS + 1; blocks += 1) {
          states.push(state(blocks, hash, false, session), state(blocks, hash, true, session));
        }
      }
    }
    const inputs: StopInput[] = [];
    for (const active of [true, false, undefined]) {
      for (const session of [undefined, "s1", "s2"]) inputs.push({ active, session });
    }
    let releases = 0;
    for (const saved of states) {
      for (const stop of inputs) {
        for (const gate of [RED_A, RED_B]) {
          const decision = guardStop(stop, gate, saved, rounds);
          if (decision.block) continue;
          releases += 1;
          expect(saved?.handoff).toBe(true);
          expect(saved?.session).toBe(stop.session ?? null);
          expect(decision.next).toBeNull();
        }
      }
    }
    expect(releases).toBeGreaterThan(0);
  });

  it("ends every red loop with one hand-over block, then a release, by stop rounds + 1", () => {
    const patterns: Record<string, (i: number) => string> = {
      same: () => A,
      different: (i) => `r${String(i)}`,
      alternating: (i) => (i % 2 === 0 ? A : B),
    };
    for (const [name, hashAt] of Object.entries(patterns)) {
      const shown = verdicts(
        run(sequence(Array.from({ length: 20 }, (_, i) => hashAt(i))), rounds),
      );
      const release = shown.indexOf("release");
      expect([name, release > 0 && release <= rounds]).toEqual([name, true]);
      expect([name, shown.slice(0, release).filter((v) => v === "handoff")]).toEqual([
        name,
        ["handoff"],
      ]);
      expect([name, shown[release - 1]]).toEqual([name, "handoff"]);
    }
  });
});

describe("loop guard: the sequences", () => {
  it("gives three rounds by default", () => {
    expect(DEFAULT_STOP_ROUNDS).toBe(3);
  });

  it("three differing reports: block, block, hand-over block, release at the fourth stop", () => {
    const decisions = run(sequence([A, B, A, B]), DEFAULT_STOP_ROUNDS);
    expect(verdicts(decisions)).toEqual(["block", "block", "handoff", "release"]);
    expect(decisions[2]?.next).toEqual({ session: null, hash: A, blocks: 3, handoff: true });
  });

  it("the same report every time: block, block, hand-over block, release", () => {
    const decisions = run(sequence([A, A, A, A]), DEFAULT_STOP_ROUNDS);
    expect(verdicts(decisions)).toEqual(["block", "block", "handoff", "release"]);
    expect(decisions.map((d) => d.next)).toEqual([
      { session: null, hash: null, blocks: 1, handoff: false },
      { session: null, hash: A, blocks: 2, handoff: false },
      { session: null, hash: A, blocks: 3, handoff: true },
      null,
    ]);
  });

  it("rounds 5 and no progress at the third stop: hand-over at the third, release at the fourth", () => {
    const decisions = run(sequence([A, B, B, B]), 5);
    expect(verdicts(decisions)).toEqual(["block", "block", "handoff", "release"]);
    expect(decisions[2]?.next?.blocks).toBe(3);
  });

  it("rounds 5 with progress: four blocks, the fifth the hand-over round, then release", () => {
    expect(verdicts(run(sequence(["r1", "r2", "r3", "r4", "r5", "r6"]), 5))).toEqual([
      "block",
      "block",
      "block",
      "block",
      "handoff",
      "release",
    ]);
  });

  it("rounds 1: the first block is the hand-over round", () => {
    expect(verdicts(run(sequence([A, B]), 1))).toEqual(["handoff", "release"]);
    expect(
      verdicts(
        run(
          [
            [{}, RED_A],
            [{}, RED_A],
          ],
          1,
        ),
      ),
    ).toEqual(["handoff", "release"]);
  });

  it("rounds 8 fits Claude Code's cap: the hand-over is its eighth continuation, the ninth stop goes", () => {
    const hashes = Array.from({ length: MAX_STOP_ROUNDS + 1 }, (_, i) => `r${String(i)}`);
    const shown = verdicts(run(sequence(hashes), MAX_STOP_ROUNDS));
    const blocks = shown.filter((v) => v !== "release");
    expect(blocks).toHaveLength(MAX_STOP_ROUNDS);
    expect(blocks.length).toBeLessThanOrEqual(CLAUDE_CODE_CONTINUATIONS);
    expect(shown.slice(-2)).toEqual(["handoff", "release"]);
  });

  it("keeps blocking while the report changes before rounds: progress", () => {
    expect(verdicts(run(sequence([A, A, B, B]), 5))).toEqual([
      "block",
      "block",
      "block",
      "handoff",
    ]);
    expect(verdicts(run(sequence([A, B, A, B]), 5))).toEqual(["block", "block", "block", "block"]);
  });

  it("still blocks reports that differ only after line 60", () => {
    const a = normalizeReport(report(70, 65, "assertion failed: 1"));
    const b = normalizeReport(report(70, 65, "assertion failed: 2"));
    expect(a).not.toBe(b);
    const decisions = run(
      [
        [{ active: true }, { green: false, hash: a }],
        [{ active: true }, { green: false, hash: b }],
      ],
      DEFAULT_STOP_ROUNDS,
    );
    expect(verdicts(decisions)).toEqual(["block", "block"]);
  });

  it("treats reports that differ only in durations and clock times as the same", () => {
    expect(normalizeReport("✖ test (1.5 s) at 12:01:02, 30ms")).toBe(
      normalizeReport("✖ test (2 s) at 9:59:59, 7 ms"),
    );
  });

  it("counts a stop without active as a continuation exactly when a state is saved", () => {
    const decisions = run(
      [
        [{}, RED_A],
        [{}, RED_A],
        [{}, RED_A],
        [{}, RED_A],
      ],
      DEFAULT_STOP_ROUNDS,
    );
    expect(verdicts(decisions)).toEqual(["block", "block", "handoff", "release"]);
  });
});

describe("parseStopState", () => {
  it("reads a saved state", () => {
    const saved = { session: "abc", hash: "f00", blocks: 2, handoff: true };
    expect(parseStopState(saved)).toEqual(saved);
    expect(parseStopState({ session: null, hash: null, blocks: 1, handoff: false })).toEqual(
      state(1, null, false),
    );
  });

  it("reads a state saved before the hand-over round existed as handoff false", () => {
    expect(parseStopState({ session: "abc", hash: "f00", blocks: 8 })).toEqual(
      state(8, "f00", false, "abc"),
    );
  });

  it("counts anything else as no state", () => {
    for (const input of [
      null,
      "x",
      [],
      {},
      { session: null, hash: null, blocks: 0 },
      { session: null, hash: null, blocks: 1.5 },
      { session: "", hash: null, blocks: 1 },
      { session: null, hash: null, blocks: 1, extra: true },
      { session: null, hash: null, blocks: 1, handoff: "yes" },
    ]) {
      expect(parseStopState(input)).toBeNull();
    }
  });
});
