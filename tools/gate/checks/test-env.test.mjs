import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROOT } from "../../lib/sh.mjs";
import config, { freshCacheDir } from "../../../vitest.config.ts";

// `vitest.config.ts` gives every test Node's compile cache (#303). These tests pin that the
// variable reaches the tests and their children, and that a child's output never depends on the
// cache: missing, warm, stale or damaged.

const CACHE_NAME = "aletha-node-compile-cache";
const temps = [];
const ENTRY_HEADER_BYTES = 20;

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "aletha-test-env-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A type-stripped `.ts` program whose output comes from an imported module. */
function program(dir, word) {
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
  writeFileSync(join(dir, "word.ts"), `export const word: string = ${JSON.stringify(word)};\n`);
  writeFileSync(
    join(dir, "main.ts"),
    'import { word } from "./word.ts";\nconst n: number = 3;\nconsole.log(word.repeat(n));\n',
  );
}

/** Runs the program with `cache` as its compile cache directory, or with the cache disabled. */
function start(dir, cache) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("NODE_")),
  );
  const extra = cache ? { NODE_COMPILE_CACHE: cache } : { NODE_DISABLE_COMPILE_CACHE: "1" };
  const result = spawnSync(process.execPath, [join(dir, "main.ts")], {
    cwd: dir,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return result.stdout;
}

/** Every cache entry under `cache` (Node keeps them in one folder per Node version). */
function entries(cache) {
  return readdirSync(cache, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/**
 * Inverts every byte after an entry's header (five 32-bit words in Node 24's
 * `src/compile_cache.cc`), so only the check against the entry's own hash can reject it.
 */
function flipPayload(file) {
  const bytes = readFileSync(file);
  expect(bytes.length).toBeGreaterThan(ENTRY_HEADER_BYTES);
  for (let i = ENTRY_HEADER_BYTES; i < bytes.length; i++) bytes[i] = 255 - (bytes[i] ?? 0);
  writeFileSync(file, bytes);
}

describe("the tests' compile cache", () => {
  it("is set for every test, under the OS temp dir and outside the repository", () => {
    const dir = process.env.NODE_COMPILE_CACHE ?? "";
    expect(basename(dir)).toBe(CACHE_NAME);
    expect(dir).toBe(join(tmpdir(), CACHE_NAME));
    expect(relative(ROOT, dir).startsWith("..")).toBe(true);
  });

  it("reaches a Node child spawned with the test's environment", () => {
    const result = spawnSync(process.execPath, ["-p", "process.env.NODE_COMPILE_CACHE"], {
      encoding: "utf8",
      env: process.env,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(process.env.NODE_COMPILE_CACHE);
  });

  it("changes no output: missing, warm, stale and damaged cache print what no cache prints", () => {
    const dir = tempDir();
    const cache = join(tempDir(), "cache");
    program(dir, "ab");
    const plain = start(dir, null);
    expect(plain).toBe("ababab\n");

    expect(existsSync(cache)).toBe(false);
    expect(start(dir, cache)).toBe(plain);
    expect(entries(cache).length).toBeGreaterThan(0);
    expect(start(dir, cache)).toBe(plain);

    program(dir, "cd");
    const changed = start(dir, null);
    expect(changed).toBe("cdcdcd\n");
    expect(start(dir, cache)).toBe(changed);

    for (const file of entries(cache)) flipPayload(file);
    expect(start(dir, cache)).toBe(changed);
    for (const file of entries(cache)) writeFileSync(file, "damaged");
    expect(start(dir, cache)).toBe(changed);
  });
});

// The cache only grows, so `vitest.config.ts` starts a new directory once the present one is older
// than three days (#671). These tests pin when a directory is kept and what happens to an old one.
describe("the compile cache's age", () => {
  const DAY_MS = 86_400_000;
  const NOW = Date.UTC(2026, 11, 6);
  const never = () => {
    throw new Error("nothing is to be removed");
  };

  /** A cache directory with one entry, born `age` ms before `NOW` (null: without a birth file). */
  function cacheDir(age) {
    const dir = join(tempDir(), CACHE_NAME);
    mkdirSync(dir);
    writeFileSync(join(dir, "entry"), "compiled");
    if (age === null) return dir;
    writeFileSync(join(dir, "created"), "");
    utimesSync(join(dir, "created"), new Date(NOW - age), new Date(NOW - age));
    return dir;
  }

  it("keeps a directory up to three days old, entries and all", () => {
    for (const age of [0, DAY_MS, 3 * DAY_MS]) {
      const dir = cacheDir(age);
      expect(freshCacheDir(dir, NOW, never)).toBe(dir);
      expect(readdirSync(dir).sort()).toEqual(["created", "entry"]);
    }
  });

  it.each([
    ["older than three days", 3 * DAY_MS + 1000],
    ["without a birth file", null],
    ["born in the future", -DAY_MS],
  ])(
    "replaces a directory %s: moved aside whole, handed to the removal, a new one born",
    (_, age) => {
      const dir = cacheDir(age);
      const removed = [];
      expect(freshCacheDir(dir, NOW, (dirs) => removed.push(...dirs))).toBe(dir);
      expect(readdirSync(dir)).toEqual(["created"]);
      expect(removed).toHaveLength(1);
      expect(removed[0].startsWith(`${dir}.old-`)).toBe(true);
      expect(readFileSync(join(removed[0], "entry"), "utf8")).toBe("compiled");
      // The new directory is young: the next run keeps it.
      expect(freshCacheDir(dir, Date.now(), never)).toBe(dir);
    },
  );

  it("makes a missing directory, and hands over what an earlier removal left", () => {
    const dir = join(tempDir(), CACHE_NAME);
    expect(freshCacheDir(dir, NOW, never)).toBe(dir);
    expect(readdirSync(dir)).toEqual(["created"]);
    // Another run moved the old directory first and died before it removed it.
    const other = join(tempDir(), CACHE_NAME);
    mkdirSync(`${other}.old-1-1`);
    const removed = [];
    expect(freshCacheDir(other, NOW, (dirs) => removed.push(...dirs))).toBe(other);
    expect(removed).toEqual([`${other}.old-1-1`]);
  });

  it("goes on with the directory as it is when it cannot be replaced", () => {
    // No directory can be made below a file: every step of the replacement fails.
    const file = join(tempDir(), "file");
    writeFileSync(file, "");
    const dir = join(file, CACHE_NAME);
    expect(freshCacheDir(dir, NOW, never)).toBe(dir);
    expect(readFileSync(file, "utf8")).toBe("");
  });
});

// The tests of `packages/core` are pure and share their workers; every other test file keeps a
// process of its own, which the CLI in the test process and the mocks of the tools tests need.
describe("the test projects", () => {
  const PURE = "packages/core/src/**/*.test.ts";

  it("run the pure tests of core without isolation, and only those", () => {
    const [pure, spawning, ...more] = config.test.projects.map((project) => project.test);
    expect(more).toEqual([]);
    expect(pure).toEqual({ name: "pure", include: [PURE], isolate: false });
    expect(spawning.isolate).toBeUndefined();
    expect(spawning.include).toEqual([
      "packages/*/src/**/*.test.ts",
      "tools/**/*.test.mjs",
      ".agents/skills/verify-aletha/scripts/*.test.mjs",
    ]);
    expect(spawning.exclude).toContain(PURE);
    expect(spawning.exclude).toContain("**/node_modules/**");
  });
});

// `vitest.config.ts` puts a link to the git binary in front of the tests' PATH on macOS when the
// first `git` there is xcrun's shim (#670). These tests pin that the shim is not what a test
// starts, and that the link runs the same git as the binary.
const GIT_LINK_DIR = join(tmpdir(), "aletha-test-git");

describe("the tests' git", () => {
  it.runIf(process.platform === "darwin")("is not xcrun's shim", () => {
    const result = spawnSync("/bin/sh", ["-c", "command -v git"], {
      encoding: "utf8",
      env: process.env,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).not.toBe("/usr/bin/git");
  });

  it.runIf(process.platform === "darwin")(
    "is, through the link, the binary xcrun names, with the same exec path",
    () => {
      const linkedFirst = (process.env.PATH ?? "").startsWith(GIT_LINK_DIR);
      const found = spawnSync("/usr/bin/xcrun", ["-f", "git"], { encoding: "utf8" });
      expect(found.status).toBe(0);
      const binary = found.stdout.trim();
      const link = linkedFirst ? join(GIT_LINK_DIR, "git") : binary;
      expect(realpathSync(link)).toBe(realpathSync(binary));
      const execPath = (git) => spawnSync(git, ["--exec-path"], { encoding: "utf8" }).stdout;
      expect(execPath(link)).toBe(execPath(binary));
    },
  );

  it.runIf(process.platform !== "darwin")("is the PATH's own git: no link dir on PATH", () => {
    const dirs = (process.env.PATH ?? "").split(delimiter);
    expect(dirs.filter((dir) => dir.endsWith("aletha-test-git"))).toEqual([]);
  });
});
