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
// `refused` the fragments of the refusal (null: the writer takes the lock), `waited` the ms the
// writer's clock moved.
const LOCK_CASES = [
  {
    name: "a free lock is taken",
    lock: null,
    alive: true,
    endsAfter: null,
    refused: null,
    waited: 0,
  },
  {
    name: "a live holder that ends while the writer waits",
    lock: "4242",
    alive: true,
    endsAfter: 3,
    refused: null,
    waited: 150,
  },
  {
    name: "a live holder for 10 s is refused naming the lock and its pid",
    lock: "4242",
    alive: true,
    endsAfter: null,
    refused: [`${LOCK} is held by pid 4242 for more than 10 s`],
    waited: 10_000,
  },
  {
    name: "a dead holder is refused at once with the rm that removes it",
    lock: "4242",
    alive: false,
    endsAfter: null,
    refused: [`${LOCK} names pid 4242, which is not running`, `rm ${LOCK}`],
    waited: 0,
  },
  {
    name: "a lock without a pid is refused at once with the rm that removes it",
    lock: "",
    alive: true,
    endsAfter: null,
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

/** A clock that moves only when the writer sleeps, and a holder that may end after some polls. */
function fakeIo(root, { alive = true, endsAfter = null } = {}) {
  const io = { pid: 1000, clock: 0, polls: 0 };
  io.alive = () => alive;
  io.now = () => io.clock;
  io.sleep = (ms) => {
    io.clock += ms;
    io.polls += 1;
    if (io.polls === endsAfter) rmSync(join(root, LOCK));
  };
  return io;
}

function run(id, exitCode = 0) {
  return {
    id,
    claim: `claim ${id}`,
    command: "true",
    expectExit: 0,
    exitCode,
    transcript: `.aletha/evidence/7/${id}.txt`,
    sourceHash: "a".repeat(64),
  };
}

/** Commits `runs` as one writer: their transcripts, each upserted by id into the bundle as re-read. */
function commit(root, runs, io = fakeIo(root)) {
  const transcripts = runs.map((r) => ({ path: r.transcript, output: `${r.id} ${r.exitCode}\n` }));
  const merge = (stored) => [...stored.filter((s) => !runs.some((r) => r.id === s.id)), ...runs];
  commitRuns(root, ISSUE, { transcripts, merge }, io);
}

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
    commit(root, [run("P1")]);
    expect(readValid(root, ISSUE).runs.map((r) => r.id)).toEqual(["P1"]);
    expect(readFileSync(join(root, ".aletha/evidence/7/P1.txt"), "utf8")).toBe("P1 0\n");
    expect(readdirSync(join(root, CACHE))).toEqual([]);
  });

  it("keeps a run another writer committed while a rerun's proofs ran", () => {
    const root = tempRoot();
    commit(root, [run("P1"), run("P2")]);
    const readByRerun = readValid(root, ISSUE).runs;
    commit(root, [run("P3")]);
    commit(root, [{ ...readByRerun[0], exitCode: 1 }]);
    const runs = readValid(root, ISSUE).runs;
    expect(runs.map((r) => `${r.id}:${r.exitCode}`)).toEqual(["P1:1", "P2:0", "P3:0"]);
  });

  it("refuses a bundle a stray transcript made invalid, and writes nothing", () => {
    const root = tempRoot();
    commit(root, [run("P1")]);
    writeFileSync(join(root, ".aletha/evidence/7/P2.txt"), "stray\n");
    const before = readFileSync(join(root, ".aletha/evidence/7/evidence.json"), "utf8");
    expect(() => commit(root, [run("P3")])).toThrow(/P2\.txt: unexpected file/);
    expect(readFileSync(join(root, ".aletha/evidence/7/evidence.json"), "utf8")).toBe(before);
    expect(existsSync(join(root, ".aletha/evidence/7/P3.txt"))).toBe(false);
    expect(existsSync(join(root, LOCK))).toBe(false);
  });
});
