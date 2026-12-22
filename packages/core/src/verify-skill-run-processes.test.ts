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
    expect(verifyCleanupPlan([runDir("aletha-verify-a")], table(owner, server), SKILL)).toEqual({
      stop: [],
      close: [],
      remove: [],
    });
  });

  it("stops the recorded group and removes the dir once the owner is gone", () => {
    expect(verifyCleanupPlan([runDir("aletha-verify-a")], table(server), SKILL)).toEqual({
      stop: [{ dir: "aletha-verify-a", pgid: 200, command: "node" }],
      close: [],
      remove: ["aletha-verify-a"],
    });
  });

  it("counts an owner PID now held by a process with another start time as gone", () => {
    const reused = { ...owner, started: "Tue Nov 24 11:00:00 2026" };
    const plan = verifyCleanupPlan([runDir("aletha-verify-a")], table(reused, server), SKILL);
    expect(plan.remove).toEqual(["aletha-verify-a"]);
  });

  it("takes start times up to 2 s apart as the same process, as Linux's ps may read them", () => {
    const second = "Tue Nov 24 10:00:01 2026";
    const later = { ...owner, started: second };
    expect(verifyCleanupPlan([runDir("aletha-verify-a")], table(later, server), SKILL)).toEqual({
      stop: [],
      close: [],
      remove: [],
    });
    const drifted = { ...server, started: "Tue Nov 24 10:00:04 2026" };
    expect(verifyCleanupPlan([runDir("aletha-verify-a")], table(drifted), SKILL).stop).toEqual([
      { dir: "aletha-verify-a", pgid: 200, command: "node" },
    ]);
    const reused = { ...server, started: "Tue Nov 24 10:00:05 2026" };
    expect(verifyCleanupPlan([runDir("aletha-verify-a")], table(reused), SKILL).stop).toEqual([]);
  });

  it("never stops a group whose leader PID is another process now, a zombie or in another group", () => {
    const cases = [
      { ...server, started: "Tue Nov 24 12:00:00 2026" },
      { ...server, zombie: true },
      { ...server, pgid: 300 },
    ];
    for (const entry of cases) {
      expect(verifyCleanupPlan([runDir("aletha-verify-a")], table(entry), SKILL)).toEqual({
        stop: [],
        close: [],
        remove: ["aletha-verify-a"],
      });
    }
  });

  it("never stops a group recorded without a start time", () => {
    const record = verifyProcessRecord(SKILL, { pid: 100, started: OWNER_STARTED }, [
      { pgid: 200, started: null, command: "node" },
    ]);
    const plan = verifyCleanupPlan([runDir("aletha-verify-a", { record })], table(server), SKILL);
    expect(plan).toEqual({ stop: [], close: [], remove: ["aletha-verify-a"] });
  });

  it("never touches a dir without the marker, without a valid record, of another skill, or with a marker naming another owner", () => {
    const foreign = verifyProcessRecord("/other/skill", { pid: 100, started: OWNER_STARTED }, []);
    const candidates = [
      runDir("aletha-verify-no-marker", { marker: null }),
      runDir("aletha-verify-bad-marker", { marker: "100abc" }),
      runDir("aletha-verify-other-owner", { marker: "101" }),
      runDir("aletha-verify-no-record", { record: null }),
      runDir("aletha-verify-not-json", { record: "{" }),
      runDir("aletha-verify-wrong-schema", { record: '{"schema":2}' }),
      runDir("aletha-verify-other-skill", { record: foreign }),
      runDir("other-prefix"),
    ];
    expect(verifyCleanupPlan(candidates, table(server), SKILL)).toEqual({
      stop: [],
      close: [],
      remove: [],
    });
  });

  it("lists in the order of the folder names, whatever order they came in", () => {
    const candidates = [runDir("aletha-verify-b"), runDir("aletha-verify-a")];
    const plan = verifyCleanupPlan(candidates, table(server), SKILL);
    expect(plan.remove).toEqual(["aletha-verify-a", "aletha-verify-b"]);
    expect(plan.stop.map(({ dir }) => dir)).toEqual(["aletha-verify-a", "aletha-verify-b"]);
  });
});

describe("verifyCleanupPlan: the browser session a run recorded", () => {
  const session = { name: "verify-web-counter-0a1b2c3d", cwd: "/repo/app" };
  const used = { ...session, drivers: ["web" as const, "tty" as const] };
  const owned = { pid: 100, started: OWNER_STARTED };
  const live = { pid: 300, started: OWNER_STARTED };
  const liveOwner: VerifyProcessEntry = { ...owner, pid: 300 };
  const withSession = (name: string, recorded = used, skill = SKILL, by = owned) => ({
    name,
    marker: String(by.pid),
    record: verifyProcessRecord(skill, by, [], recorded),
  });

  it("closes the session a gone run used, once, however many of its dirs name it", () => {
    const unused = { ...session, drivers: [] };
    const candidates = [withSession("aletha-verify-b", unused), withSession("aletha-verify-a")];
    expect(verifyCleanupPlan(candidates, table(), SKILL)).toEqual({
      stop: [],
      close: [{ dir: "aletha-verify-a", session: used }],
      remove: ["aletha-verify-a", "aletha-verify-b"],
    });
  });

  it("never closes the session of a run that still runs, of another skill, of no record, or one no driver used", () => {
    const candidates = [
      withSession("aletha-verify-live"),
      withSession("aletha-verify-other-skill", used, "/other/skill"),
      withSession("aletha-verify-unused", {
        ...used,
        name: "verify-web-other-0a1b2c3d",
        drivers: [],
      }),
      runDir("aletha-verify-doctor"),
    ];
    expect(verifyCleanupPlan(candidates, table(owner), SKILL).close).toEqual([]);
    const gone = verifyCleanupPlan(candidates.slice(1), table(), SKILL);
    expect(gone).toEqual({
      stop: [],
      close: [],
      remove: ["aletha-verify-doctor", "aletha-verify-unused"],
    });
  });

  it("never closes a session whose name a run that still runs records, even before that run used it", () => {
    const dead = withSession("aletha-verify-a");
    for (const recorded of [used, { ...used, drivers: [] }]) {
      const running = withSession("aletha-verify-b", recorded, SKILL, live);
      expect(verifyCleanupPlan([dead, running], table(liveOwner), SKILL)).toEqual({
        stop: [],
        close: [],
        remove: ["aletha-verify-a"],
      });
    }
  });

  it("closes the browser session a CLI before #1230 recorded as used, and no unused one", () => {
    const old = (name: string, wasUsed: boolean) => {
      const recorded = JSON.parse(withSession(name).record) as object;
      const record = JSON.stringify({ ...recorded, session: { ...session, used: wasUsed } });
      return { ...withSession(name), record };
    };
    const plan = (candidate: ReturnType<typeof old>) =>
      verifyCleanupPlan([candidate], table(), SKILL);
    expect(plan(old("aletha-verify-a", true)).close).toEqual([
      { dir: "aletha-verify-a", session: { ...session, drivers: ["web"] } },
    ]);
    expect(plan(old("aletha-verify-b", false))).toEqual({
      stop: [],
      close: [],
      remove: ["aletha-verify-b"],
    });
  });

  it("reads a record without a session (a CLI before #523) and refuses a session name or folder it could not close", () => {
    const old = JSON.stringify({ schema: 1, skill: SKILL, owner: owned, groups: [] });
    const bad = [
      { name: "../escape", cwd: "/repo/app", drivers: ["web" as const] },
      { name: "verify-web-counter-0a1b2c3d", cwd: "relative/app", drivers: ["web" as const] },
    ].map((recorded, index) => withSession(`aletha-verify-bad-${String(index)}`, recorded));
    const plan = verifyCleanupPlan(
      [runDir("aletha-verify-old", { record: old }), ...bad],
      table(),
      SKILL,
    );
    expect(plan).toEqual({ stop: [], close: [], remove: ["aletha-verify-old"] });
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
