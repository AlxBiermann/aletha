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
import { afterEach, describe, expect, it } from "vitest";
import { EvidenceFailure, commitRuns, readValid, withBundleLock } from "./evidence-write.mjs";

const ISSUE = 7;
const LOCK = ".aletha/.cache/evidence/7/lock";
const CACHE = ".aletha/.cache/evidence/7";

// The product's twin, `packages/cli/src/evidence/lock.test.ts`, runs the same table against
// `withEvidenceLock`: change both. `lock` is the lock file's content before the writer comes (null:
// no lock), `alive` whether its pid runs, `endsAfter` the poll after which the holder removes it,
// `goneOnCheck` whether the holder removes it while the writer checks its pid, `refused` the
// fragments of the refusal (null: the writer takes the lock), `waited` the ms the writer's clock
// moved.
const LOCK_CASES = [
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

const roots = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "evidence-write-"));
  roots.push(root);
  return root;
}

/** A clock that moves only when the writer sleeps, and a holder that may end at a set moment. */
function fakeIo(root, { alive = true, endsAfter = null, goneOnCheck = false } = {}) {
  const io = { pid: 1000, clock: 0, polls: 0 };
  io.alive = () => {
    if (goneOnCheck) rmSync(join(root, LOCK), { force: true });
    return alive;
  };
  io.now = () => io.clock;
  io.sleep = (ms) => {
    io.clock += ms;
    io.polls += 1;
    if (io.polls === endsAfter) rmSync(join(root, LOCK));
  };
  return io;
}

function run(id, claim = `claim ${id}`) {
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

const upsert = (runs, entry) => [...runs.filter((r) => r.id !== entry.id), entry];

/** Commits `written` (`{ run, replaces? }`) as one writer; returns the ids of dropped rewrites. */
function commit(root, written) {
  const withOutput = written.map((w) => ({ ...w, output: `${w.run.id} ${w.run.claim}\n` }));
  return commitRuns(root, ISSUE, { written: withOutput, upsert }, fakeIo(root));
}

const claims = (root) => readValid(root, ISSUE).runs.map((r) => `${r.id}:${r.claim}`);

describe("withBundleLock", () => {
  for (const c of LOCK_CASES) {
    it(c.name, () => {
      const root = tempRoot();
      if (c.lock !== null) {
        mkdirSync(join(root, CACHE), { recursive: true });
        writeFileSync(join(root, LOCK), c.lock);
      }
      const io = fakeIo(root, c);
      let held = null;
      let error = null;
      try {
        withBundleLock(root, ISSUE, () => (held = readFileSync(join(root, LOCK), "utf8")), io);
      } catch (thrown) {
        error = thrown;
      }
      if (c.refused === null) {
        expect(error).toBe(null);
        expect(held).toBe("1000\n");
        expect(existsSync(join(root, LOCK))).toBe(false);
      } else {
        expect(error).toBeInstanceOf(EvidenceFailure);
        for (const fragment of c.refused) expect(error.message).toContain(fragment);
        expect(held).toBe(null);
        expect(readFileSync(join(root, LOCK), "utf8")).toBe(c.lock);
      }
      expect(io.clock).toBe(c.waited);
    });
  }

  it("removes the lock when the action throws", () => {
    const root = tempRoot();
    const boom = () => {
      throw new Error("boom");
    };
    expect(() => withBundleLock(root, ISSUE, boom, fakeIo(root))).toThrow("boom");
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
    const [p1] = readValid(root, ISSUE).runs;
    commit(root, [{ run: run("P3") }]);
    expect(commit(root, [{ run: { ...p1, claim: "rewritten" }, replaces: p1 }])).toEqual([]);
    expect(claims(root)).toEqual(["P1:rewritten", "P2:claim P2", "P3:claim P3"]);
  });

  it("drops a rerun's rewrite of a run another writer replaced while the proofs ran", () => {
    const root = tempRoot();
    commit(root, [{ run: run("P1") }]);
    const [p1] = readValid(root, ISSUE).runs;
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
