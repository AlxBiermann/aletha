import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EvidenceRun } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { commitRuns, readBundle } from "./bundle.ts";
import type { WrittenRun } from "./bundle.ts";
import { withEvidenceLock } from "./lock.ts";
import type { LockIo } from "./lock.ts";
import { EvidenceFailure } from "./repo.ts";

const ISSUE = 7;
const LOCK = ".aletha/.cache/evidence/7/lock";
const CACHE = ".aletha/.cache/evidence/7";

interface LockCase {
  name: string;
  lock: string | null;
  alive: boolean;
  endsAfter: number | null;
  goneOnCheck: boolean;
  refused: string[] | null;
  waited: number;
}

// Stage 0's twin, `tools/lib/evidence-write.test.mjs`, runs the same table against
// `withBundleLock`: change both. `lock` is the lock file's content before the writer comes (null:
// no lock), `alive` whether its pid runs, `endsAfter` the poll after which the holder removes it,
// `goneOnCheck` whether the holder removes it while the writer checks its pid, `refused` the
// fragments of the refusal (null: the writer takes the lock), `waited` the ms the writer's clock
// moved.
const LOCK_CASES: LockCase[] = [
  {
    name: "a free lock is taken",
    lock: null,
    alive: true,
    endsAfter: null,
    goneOnCheck: false,
    refused: null,
    waited: 0,
  },
  {
    name: "a live holder that ends while the writer waits",
    lock: "4242",
    alive: true,
    endsAfter: 3,
    goneOnCheck: false,
    refused: null,
    waited: 150,
  },
  {
    name: "a live holder for 10 s is refused naming the lock, its pid and the rm",
    lock: "4242",
    alive: true,
    endsAfter: null,
    goneOnCheck: false,
    refused: [`${LOCK} is held by pid 4242 for more than 10 s`, `rm ${LOCK}`],
    waited: 10_000,
  },
  {
    name: "a dead holder is refused at once with the rm that removes it",
    lock: "4242",
    alive: false,
    endsAfter: null,
    goneOnCheck: false,
    refused: [`${LOCK} names pid 4242, which is not running`, `rm ${LOCK}`],
    waited: 0,
  },
  {
    name: "a holder that removes the lock and ends during the pid check is not taken for stale",
    lock: "4242",
    alive: false,
    endsAfter: null,
    goneOnCheck: true,
    refused: null,
    waited: 0,
  },
  {
    name: "a lock without a pid is refused at once with the rm that removes it",
    lock: "",
    alive: true,
    endsAfter: null,
    goneOnCheck: false,
    refused: [`${LOCK} names no pid`, `rm ${LOCK}`],
    waited: 0,
  },
];

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "evidence-lock-"));
  roots.push(root);
  return root;
}

/** A clock that moves only when the writer sleeps, and a holder that may end at a set moment. */
function fakeIo(
  root: string,
  { alive = true, endsAfter = null, goneOnCheck = false }: Partial<LockCase> = {},
): LockIo & { clock: number } {
  let polls = 0;
  const io = {
    pid: 1000,
    clock: 0,
    alive: () => {
      if (goneOnCheck) rmSync(join(root, LOCK), { force: true });
      return alive;
    },
    now: () => io.clock,
    sleep: (ms: number) => {
      io.clock += ms;
      polls += 1;
      if (polls === endsAfter) rmSync(join(root, LOCK));
    },
  };
  return io;
}

function run(id: string, claim = `claim ${id}`): EvidenceRun {
  return {
    id,
    claim,
    command: "true",
    expectExit: 0,
    exitCode: 0,
    transcript: `.aletha/evidence/7/${id}.txt`,
    sourceHash: "a".repeat(64),
  };
}

/** Commits `written` as one writer; returns the ids of dropped rewrites. */
function commit(root: string, written: Omit<WrittenRun, "output">[]): string[] {
  const withOutput = written.map((w) => ({ ...w, output: `${w.run.id} ${w.run.claim}\n` }));
  return commitRuns(root, ISSUE, withOutput, { io: fakeIo(root) });
}

function claims(root: string): string[] {
  return (readBundle(root, ISSUE)?.runs ?? []).map((r) => `${r.id}:${r.claim}`);
}

/** The first run of the bundle as read now. */
function firstRun(root: string): EvidenceRun {
  const first = readBundle(root, ISSUE)?.runs[0];
  if (first === undefined) throw new Error("the bundle holds no run");
  return first;
}

describe("withEvidenceLock", () => {
  for (const c of LOCK_CASES) {
    it(c.name, () => {
      const root = tempRoot();
      if (c.lock !== null) {
        mkdirSync(join(root, CACHE), { recursive: true });
        writeFileSync(join(root, LOCK), c.lock);
      }
      const io = fakeIo(root, c);
      let held: string | null = null;
      let error: unknown = null;
      try {
        withEvidenceLock(root, ISSUE, () => (held = readFileSync(join(root, LOCK), "utf8")), {
          io,
        });
      } catch (thrown) {
        error = thrown;
      }
      if (c.refused === null) {
        expect(error).toBe(null);
        expect(held).toBe("1000\n");
        expect(existsSync(join(root, LOCK))).toBe(false);
      } else {
        expect(error).toBeInstanceOf(EvidenceFailure);
        const message = error instanceof Error ? error.message : "";
        for (const fragment of c.refused) expect(message).toContain(fragment);
        expect(held).toBe(null);
        expect(readFileSync(join(root, LOCK), "utf8")).toBe(c.lock);
      }
      expect(io.clock).toBe(c.waited);
    });
  }

  it("removes the lock when the action throws", () => {
    const root = tempRoot();
    const boom = (): never => {
      throw new Error("boom");
    };
    expect(() => withEvidenceLock(root, ISSUE, boom, { io: fakeIo(root) })).toThrow("boom");
    expect(existsSync(join(root, LOCK))).toBe(false);
  });
});

describe("commitRuns", () => {
  it("renames the bundle into place and leaves no temp file or lock", () => {
    const root = tempRoot();
    expect(commit(root, [{ run: run("P1") }])).toEqual([]);
    expect(claims(root)).toEqual(["P1:claim P1"]);
    expect(readFileSync(join(root, ".aletha/evidence/7/P1.txt"), "utf8")).toBe("P1 claim P1\n");
    expect(readdirSync(join(root, CACHE))).toEqual([]);
  });

  it("keeps a run another writer committed while a rerun's proofs ran", () => {
    const root = tempRoot();
    commit(root, [{ run: run("P1") }, { run: run("P2") }]);
    const p1 = firstRun(root);
    commit(root, [{ run: run("P3") }]);
    expect(commit(root, [{ run: { ...p1, claim: "rewritten" }, replaces: p1 }])).toEqual([]);
    expect(claims(root)).toEqual(["P1:rewritten", "P2:claim P2", "P3:claim P3"]);
  });

  it("drops a rerun's rewrite of a run another writer replaced while the proofs ran", () => {
    const root = tempRoot();
    commit(root, [{ run: run("P1") }]);
    const p1 = firstRun(root);
    commit(root, [{ run: run("P1", "captured meanwhile") }]);
    expect(commit(root, [{ run: { ...p1, claim: "rewritten" }, replaces: p1 }])).toEqual(["P1"]);
    expect(claims(root)).toEqual(["P1:captured meanwhile"]);
    const transcript = readFileSync(join(root, ".aletha/evidence/7/P1.txt"), "utf8");
    expect(transcript).toBe("P1 captured meanwhile\n");
  });

  it("refuses a bundle a stray transcript made invalid, and writes nothing", () => {
    const root = tempRoot();
    commit(root, [{ run: run("P1") }]);
    writeFileSync(join(root, ".aletha/evidence/7/P2.txt"), "stray\n");
    const before = readFileSync(join(root, ".aletha/evidence/7/evidence.json"), "utf8");
    expect(() => commit(root, [{ run: run("P3") }])).toThrow(/P2\.txt: unexpected file/);
    expect(readFileSync(join(root, ".aletha/evidence/7/evidence.json"), "utf8")).toBe(before);
    expect(existsSync(join(root, ".aletha/evidence/7/P3.txt"))).toBe(false);
    expect(existsSync(join(root, LOCK))).toBe(false);
  });
});
