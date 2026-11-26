// The deletion rule of `drive.mjs cleanup` (#74, #431): pure functions over a listing of the temp
// dir, so each rule is one row; `drivers/drive-cleanup.mjs` drives it on real dirs.
import { describe, expect, test } from "vitest";
import { cleanupPlan, isLeftover } from "./drive.mjs";

const NOW = Date.UTC(2026, 10, 26, 12);
const MINUTE = 60 * 1000;
const LIVE = 4242;
const DEAD = 4343;
const isRunning = (pid) => pid === LIVE;

/** The inputs of `isLeftover` for a dir of `ageMinutes`, with `fields` over the defaults. */
function dir(ageMinutes, fields = {}) {
  const base = { markerText: null, hasProcessRecord: false, mtimeMs: NOW - ageMinutes * MINUTE };
  return { ...base, ...fields, now: NOW, isRunning };
}

describe("isLeftover", () => {
  test.each([
    ["a live owner is kept, however old", dir(600, { markerText: `${LIVE}\n` }), false],
    ["a dead owner is removed, however young", dir(0, { markerText: String(DEAD) }), true],
    ["no marker and young is kept (the marker may be in flight)", dir(59), false],
    ["no marker and older than one hour is removed", dir(61), true],
    ["an invalid marker counts as none: young is kept", dir(1, { markerText: "abc" }), false],
    ["an invalid marker counts as none: old is removed", dir(61, { markerText: "1e3" }), true],
    ["a marker 0 counts as none", dir(61, { markerText: "0" }), true],
    ["an empty marker counts as none", dir(1, { markerText: "" }), false],
  ])("%s", (_label, input, expected) => {
    expect(isLeftover(input)).toBe(expected);
  });
});

describe("process record", () => {
  test.each([
    ["isLeftover keeps a dir with a process record although its owner is gone", String(DEAD), 0],
    ["isLeftover keeps an old dir with a process record and no marker", null, 600],
    ["isLeftover keeps a dir with a process record and an invalid marker", "abc", 600],
  ])("%s", (_label, markerText, ageMinutes) => {
    expect(isLeftover(dir(ageMinutes, { markerText, hasProcessRecord: true }))).toBe(false);
  });

  test("cleanupPlan lists a dir with a process record as a run, not as a leftover", () => {
    const run = { name: "aletha-verify-run", kind: "dir", mine: true, hasProcessRecord: true };
    const plan = cleanupPlan([{ ...run, markerText: String(DEAD), mtimeMs: 0 }], {
      now: NOW,
      isRunning,
    });
    expect(plan).toEqual({ remove: [], inUse: [], runs: ["aletha-verify-run"] });
  });
});

/** A listing entry: a dead-owner dir of this user named `name`, with `fields` over it. */
function entry(name, fields = {}) {
  return {
    name,
    kind: "dir",
    mine: true,
    markerText: String(DEAD),
    hasProcessRecord: false,
    mtimeMs: NOW - 600 * MINUTE,
    ...fields,
  };
}

describe("cleanupPlan", () => {
  test.each([
    [
      "a symlink is never removed, whatever it points to",
      entry("aletha-verify-l", { kind: "symlink" }),
    ],
    ["a file is never removed", entry("aletha-verify-f", { kind: "other" })],
    ["another user's dir is never removed", entry("aletha-verify-u", { mine: false })],
    ["a dir without the prefix is never removed", entry("aletha-drive-web-x")],
    ["a dir of a similar prefix is never removed", entry("aletha-verifyx")],
  ])("%s", (_label, input) => {
    expect(cleanupPlan([input], { now: NOW, isRunning })).toEqual({
      remove: [],
      inUse: [],
      runs: [],
    });
  });

  test("cleanupPlan sorts each list and splits leftovers, dirs in use and runs", () => {
    const listing = [
      entry("aletha-verify-c"),
      entry("aletha-verify-live", { markerText: String(LIVE) }),
      entry("aletha-verify-young", { markerText: null, mtimeMs: NOW - MINUTE }),
      entry("aletha-verify-a", { markerText: null }),
      entry("aletha-verify-run", { hasProcessRecord: true }),
    ];
    expect(cleanupPlan(listing, { now: NOW, isRunning })).toEqual({
      remove: ["aletha-verify-a", "aletha-verify-c"],
      inUse: ["aletha-verify-live", "aletha-verify-young"],
      runs: ["aletha-verify-run"],
    });
  });
});
