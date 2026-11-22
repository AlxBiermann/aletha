import { describe, expect, it } from "vitest";
import { STOP_BLOCK_CAP, guardStop, normalizeReport, parseStopState } from "./index.ts";
import type { StopDecision, StopInput, StopState } from "./index.ts";

const RED = { green: false, hash: "report-a" };
const RED_OTHER = { green: false, hash: "report-b" };
const GREEN = { green: true, hash: "" };

/** Feeds the stops one after another through the guard, saving each next state, as the hook does. */
function run(
  stops: readonly [StopInput, typeof RED][],
  start: StopState | null = null,
): StopDecision[] {
  let saved = start;
  return stops.map(([stop, gate]) => {
    const decision = guardStop(stop, gate, saved);
    saved = decision.next;
    return decision;
  });
}

/** A report of `count` lines where line `differing` (1-based) reads `variant`. */
function report(count: number, differing: number, variant: string): string {
  return Array.from({ length: count }, (_, i) =>
    i + 1 === differing ? variant : `line ${String(i + 1)}`,
  )
    .concat("gate: RED (x)")
    .join("\n");
}

describe("loop guard", () => {
  it("blocks a fresh red stop without a hash, then two continuations without progress release", () => {
    const [fresh, first, second] = run([
      [{ active: false }, RED],
      [{ active: true }, RED],
      [{ active: true }, RED],
    ]);
    expect(fresh).toEqual({ block: true, next: { session: null, hash: null, blocks: 1 } });
    expect(first).toEqual({ block: true, next: { session: null, hash: "report-a", blocks: 2 } });
    expect(second).toEqual({ block: false, next: null });
  });

  it("keeps blocking while the report changes: progress", () => {
    const decisions = run([
      [{ active: false }, RED],
      [{ active: true }, RED],
      [{ active: true }, RED_OTHER],
      [{ active: true }, RED],
    ]);
    expect(decisions.map((d) => d.block)).toEqual([true, true, true, true]);
  });

  it("still blocks reports that differ only after line 60", () => {
    const a = normalizeReport(report(70, 65, "assertion failed: 1"));
    const b = normalizeReport(report(70, 65, "assertion failed: 2"));
    expect(a).not.toBe(b);
    const decisions = run([
      [{ active: true }, { green: false, hash: a }],
      [{ active: true }, { green: false, hash: b }],
    ]);
    expect(decisions.map((d) => d.block)).toEqual([true, true]);
  });

  it("treats reports that differ only in durations and clock times as the same", () => {
    expect(normalizeReport("✖ test (1.5 s) at 12:01:02, 30ms")).toBe(
      normalizeReport("✖ test (2 s) at 9:59:59, 7 ms"),
    );
  });

  it(`releases the next continuation after ${String(STOP_BLOCK_CAP)} blocks in a row`, () => {
    const stops = Array.from({ length: STOP_BLOCK_CAP + 1 }, (_, i): [StopInput, typeof RED] => [
      { active: true },
      { green: false, hash: `r${String(i)}` },
    ]);
    const decisions = run(stops);
    expect(decisions.slice(0, STOP_BLOCK_CAP).every((d) => d.block)).toBe(true);
    expect(decisions.at(-1)).toEqual({ block: false, next: null });
  });

  it("allows a green gate and clears the state", () => {
    const saved = { session: null, hash: "report-a", blocks: 5 };
    expect(guardStop({ active: true }, GREEN, saved)).toEqual({ block: false, next: null });
    expect(guardStop({}, GREEN, null)).toEqual({ block: false, next: null });
  });

  it("restarts the count on a fresh stop", () => {
    const saved = { session: null, hash: "report-a", blocks: STOP_BLOCK_CAP };
    expect(guardStop({ active: false }, RED, saved)).toEqual({
      block: true,
      next: { session: null, hash: null, blocks: 1 },
    });
  });

  it("counts a stop without active as a continuation exactly when a state is saved", () => {
    const [fresh, first, second] = run([
      [{}, RED],
      [{}, RED],
      [{}, RED],
    ]);
    expect(fresh).toEqual({ block: true, next: { session: null, hash: null, blocks: 1 } });
    expect(first).toEqual({ block: true, next: { session: null, hash: "report-a", blocks: 2 } });
    expect(second).toEqual({ block: false, next: null });
  });

  it("counts another session's state as none", () => {
    const saved = { session: "s1", hash: "report-a", blocks: 3 };
    expect(guardStop({ session: "s2" }, RED, saved)).toEqual({
      block: true,
      next: { session: "s2", hash: null, blocks: 1 },
    });
    expect(guardStop({}, RED, saved).next).toEqual({ session: null, hash: null, blocks: 1 });
    expect(guardStop({ session: "s1" }, RED, saved)).toEqual({ block: false, next: null });
  });

  it("starts counting a continuation that finds no saved state at one block", () => {
    expect(guardStop({ active: true }, RED, null)).toEqual({
      block: true,
      next: { session: null, hash: "report-a", blocks: 1 },
    });
  });
});

describe("parseStopState", () => {
  it("reads a saved state", () => {
    const state = { session: "abc", hash: "f00", blocks: 2 };
    expect(parseStopState(state)).toEqual(state);
    expect(parseStopState({ session: null, hash: null, blocks: 1 })).toEqual({
      session: null,
      hash: null,
      blocks: 1,
    });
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
    ]) {
      expect(parseStopState(input)).toBeNull();
    }
  });
});
