import { describe, expect, it } from "vitest";
import {
  parseVerifyCall,
  parseVerifyProcessTable,
  verifyCleanupPlan,
  verifyProcessRecord,
} from "./index.ts";
import type { VerifyLeftoverCandidate, VerifyProcessEntry } from "./index.ts";

const SKILL = "/repo/.agents/skills/verify-web";
const OWNER_STARTED = "Tue Nov 24 10:00:00 2026";
const SERVER_STARTED = "Tue Nov 24 10:00:02 2026";

/** A process table holding `entries`. */
function table(...entries: VerifyProcessEntry[]): Map<number, VerifyProcessEntry> {
  return new Map(entries.map((entry) => [entry.pid, entry]));
}

const owner: VerifyProcessEntry = { pid: 100, pgid: 90, zombie: false, started: OWNER_STARTED };
const server: VerifyProcessEntry = { pid: 200, pgid: 200, zombie: false, started: SERVER_STARTED };

/** A run's temp dir: owner 100 and the server group 200, as the runner writes it. */
function runDir(name: string, change: Partial<VerifyLeftoverCandidate> = {}) {
  const groups = [{ pgid: 200, started: SERVER_STARTED, command: "node" }];
  return {
    name,
    marker: "100",
    record: verifyProcessRecord(SKILL, { pid: 100, started: OWNER_STARTED }, groups),
    ...change,
  };
}

describe("verifyCleanupPlan", () => {
  it("keeps the dirs of a run whose owner still runs, and stops nothing of it", () => {
    expect(verifyCleanupPlan([runDir("trellis-verify-a")], table(owner, server), SKILL)).toEqual({
      stop: [],
      remove: [],
    });
  });

  it("stops the recorded group and removes the dir once the owner is gone", () => {
    expect(verifyCleanupPlan([runDir("trellis-verify-a")], table(server), SKILL)).toEqual({
      stop: [{ dir: "trellis-verify-a", pgid: 200, command: "node" }],
      remove: ["trellis-verify-a"],
    });
  });

  it("counts an owner PID now held by a process with another start time as gone", () => {
    const reused = { ...owner, started: "Tue Nov 24 11:00:00 2026" };
    const plan = verifyCleanupPlan([runDir("trellis-verify-a")], table(reused, server), SKILL);
    expect(plan.remove).toEqual(["trellis-verify-a"]);
  });

  it("takes start times up to 2 s apart as the same process, as Linux's ps may read them", () => {
    const second = "Tue Nov 24 10:00:01 2026";
    const later = { ...owner, started: second };
    expect(verifyCleanupPlan([runDir("trellis-verify-a")], table(later, server), SKILL)).toEqual({
      stop: [],
      remove: [],
    });
    const drifted = { ...server, started: "Tue Nov 24 10:00:04 2026" };
    expect(verifyCleanupPlan([runDir("trellis-verify-a")], table(drifted), SKILL).stop).toEqual([
      { dir: "trellis-verify-a", pgid: 200, command: "node" },
    ]);
    const reused = { ...server, started: "Tue Nov 24 10:00:05 2026" };
    expect(verifyCleanupPlan([runDir("trellis-verify-a")], table(reused), SKILL).stop).toEqual([]);
  });

  it("never stops a group whose leader PID is another process now, a zombie or in another group", () => {
    const cases = [
      { ...server, started: "Tue Nov 24 12:00:00 2026" },
      { ...server, zombie: true },
      { ...server, pgid: 300 },
    ];
    for (const entry of cases) {
      expect(verifyCleanupPlan([runDir("trellis-verify-a")], table(entry), SKILL)).toEqual({
        stop: [],
        remove: ["trellis-verify-a"],
      });
    }
  });

  it("never stops a group recorded without a start time", () => {
    const record = verifyProcessRecord(SKILL, { pid: 100, started: OWNER_STARTED }, [
      { pgid: 200, started: null, command: "node" },
    ]);
    const plan = verifyCleanupPlan([runDir("trellis-verify-a", { record })], table(server), SKILL);
    expect(plan).toEqual({ stop: [], remove: ["trellis-verify-a"] });
  });

  it("never touches a dir without the marker, without a valid record, of another skill, or with a marker naming another owner", () => {
    const foreign = verifyProcessRecord("/other/skill", { pid: 100, started: OWNER_STARTED }, []);
    const candidates = [
      runDir("trellis-verify-no-marker", { marker: null }),
      runDir("trellis-verify-bad-marker", { marker: "100abc" }),
      runDir("trellis-verify-other-owner", { marker: "101" }),
      runDir("trellis-verify-no-record", { record: null }),
      runDir("trellis-verify-not-json", { record: "{" }),
      runDir("trellis-verify-wrong-schema", { record: '{"schema":2}' }),
      runDir("trellis-verify-other-skill", { record: foreign }),
      runDir("other-prefix"),
    ];
    expect(verifyCleanupPlan(candidates, table(server), SKILL)).toEqual({ stop: [], remove: [] });
  });

  it("lists in the order of the folder names, whatever order they came in", () => {
    const candidates = [runDir("trellis-verify-b"), runDir("trellis-verify-a")];
    const plan = verifyCleanupPlan(candidates, table(server), SKILL);
    expect(plan.remove).toEqual(["trellis-verify-a", "trellis-verify-b"]);
    expect(plan.stop.map(({ dir }) => dir)).toEqual(["trellis-verify-a", "trellis-verify-b"]);
  });
});

describe("parseVerifyProcessTable", () => {
  it("reads pid, group, start time, and zombie or exiting (Z, E, X) as not running, and skips what does not parse", () => {
    const text = [
      "  100    90 Ss   Tue Nov 24 10:00:00 2026",
      "  200   200 Z+   Tue Nov  4 10:00:02 2026",
      "  201   200 E    Tue Nov  4 10:00:02 2026",
      "  202   200 X    Tue Nov  4 10:00:02 2026",
      "  203   200 R+   Tue Nov  4 10:00:02 2026",
      "garbage",
      "",
    ].join("\n");
    const at = "Tue Nov 4 10:00:02 2026";
    expect([...parseVerifyProcessTable(text).values()]).toEqual([
      owner,
      { pid: 200, pgid: 200, zombie: true, started: at },
      { pid: 201, pgid: 200, zombie: true, started: at },
      { pid: 202, pgid: 200, zombie: true, started: at },
      { pid: 203, pgid: 200, zombie: false, started: at },
    ]);
  });
});

describe("parseVerifyCall: ctx.start", () => {
  it("accepts a start with a RegExp's source and flags and a stop by id", () => {
    const start = { kind: "start", command: "node", args: ["serve.mjs"] };
    const ready = { source: "^listening on (\\S+)$", flags: "" };
    expect(parseVerifyCall({ ...start, ready, timeout: 3 })).toEqual({
      ok: true,
      call: { ...start, ready, timeout: 3 },
    });
    expect(parseVerifyCall({ kind: "stop", id: 1 })).toEqual({
      ok: true,
      call: { kind: "stop", id: 1 },
    });
  });

  it("refuses a ready that is no RegExp and a timeout that is not positive, naming ctx.start", () => {
    const start = { kind: "start", command: "node", args: [] };
    expect(parseVerifyCall({ ...start, ready: "listening" })).toEqual({
      ok: false,
      message: "ctx.start: ready: must be a RegExp, matched against each line of the output",
    });
    const ready = { source: "x", flags: "" };
    const refused = parseVerifyCall({ ...start, ready, timeout: 0 });
    expect(refused.ok ? "" : refused.message).toMatch(/^ctx\.start: timeout: /);
  });
});
