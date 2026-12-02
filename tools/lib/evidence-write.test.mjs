import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EvidenceFailure, withBundleLock } from "./evidence-write.mjs";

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
