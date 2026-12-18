import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/ratchet");
const BASELINE = "baseline.json";
const BEFORE = "admit-before.json";
const AFTER = "admit-after.json";
const BASE = "refs/remotes/origin/main";
const ADMIT_FROM = "--admit-from";

/** The environment without inherited `GIT_*` variables (a git hook sets `GIT_DIR`). */
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp dir with both admission fixtures and a baseline initialised from the previous config's run. */
function initialised(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-admit-"));
  temps.push(dir);
  for (const name of [BEFORE, AFTER]) copyFileSync(join(FIXTURES, name), join(dir, name));
  expect(ratchet(dir, "update", BEFORE, "--init").code).toBe(0);
  return dir;
}

function ratchet(cwd: string, action: string, eslintJson: string, ...extra: string[]) {
  const args = ["ratchet", action, "--eslint-json", eslintJson, "--baseline", BASELINE, ...extra];
  const result = runCli(args, { cwd, env: ENV });
  return { code: result.status, out: result.stdout + result.stderr };
}

const read = (dir: string, name = BASELINE) => readFileSync(join(dir, name), "utf8");

/** Commits everything in `dir` and points `refs/remotes/origin/main` at it. */
function commitBase(dir: string): void {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  initScratchGit({ cwd: dir, env: ENV, quiet: true });
  for (const args of [
    ["add", "-A"],
    ["commit", "-qm", "base"],
    ["update-ref", BASE, "HEAD"],
  ]) {
    const result = spawnSync("git", [...identity, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: ENV,
    });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
}

interface Result {
  filePath: string;
  messages: { ruleId: string; message: string; line: number; column: number }[];
}

/** Writes `name` in `dir`: the fixture `from` with `change` applied to its results. */
function variant(dir: string, from: string, name: string, change: (results: Result[]) => void) {
  const results = JSON.parse(read(dir, from)) as Result[];
  change(results);
  writeFileSync(join(dir, name), JSON.stringify(results));
}

/** The code grew under both configs: a second `==` in src/c.js and src/big.js at 700 lines. */
function codeGrew(results: Result[]): void {
  for (const result of results) {
    if (result.filePath === "src/c.js") {
      const message = "Expected '===' and instead saw '=='.";
      result.messages.push({ ruleId: "eqeqeq", message, line: 6, column: 11 });
    }
    if (result.filePath === "src/big.js") {
      const message = "File has too many lines (700). Maximum allowed is 400.";
      result.messages = [{ ruleId: "max-lines", message, line: 401, column: 1 }];
    }
  }
}

const ADMITTED =
  "admitted by the config change: src/a.js: complexity 1 → 2\n" +
  "admitted by the config change: src/a.test.js: max-lines 0 → 1\n" +
  "admitted by the config change: src/c.js: no-var 0 → 1\n" +
  "admitted by the config change: src/a.js: complexity value 11\n";

describe("aletha ratchet --admit-from", () => {
  it("update --admit-from writes what the config change adds, and a second run writes nothing", () => {
    const dir = initialised();
    expect(ratchet(dir, "update", AFTER, ADMIT_FROM, BEFORE)).toEqual({
      code: 0,
      out:
        ADMITTED +
        `ratchet update: wrote ${BASELINE}, 0 count(s) lowered, 3 count(s) admitted by the config change, 7 violation(s) remain\n`,
    });
    expect(JSON.parse(read(dir))).toEqual({
      schema: 2,
      counts: {
        "src/a.js": { complexity: 2, "max-depth": 1 },
        "src/a.test.js": { "max-lines": 1 },
        "src/big.js": { "max-lines": 1 },
        "src/c.js": { eqeqeq: 1, "no-var": 1 },
      },
      values: {
        "src/a.js": { complexity: [13, 11], "max-depth": [5] },
        "src/a.test.js": { "max-lines": [812] },
        "src/big.js": { "max-lines": [684] },
      },
    });
    const written = read(dir);
    expect(ratchet(dir, "update", AFTER, ADMIT_FROM, BEFORE)).toEqual({
      code: 0,
      out: `ratchet update: ${BASELINE} unchanged\n`,
    });
    expect(read(dir)).toBe(written);
  });

  it("update --admit-from refuses a rise the code added, also of a measured value, and writes nothing", () => {
    const dir = initialised();
    variant(dir, AFTER, "grew-after.json", codeGrew);
    variant(dir, BEFORE, "grew-before.json", codeGrew);
    const initial = read(dir);
    expect(ratchet(dir, "update", "grew-after.json", ADMIT_FROM, "grew-before.json")).toEqual({
      code: 1,
      out:
        "src/c.js: eqeqeq 2 > 1 allowed\n" +
        "  src/c.js:4:11 Expected '===' and instead saw '=='.\n" +
        "  src/c.js:6:11 Expected '===' and instead saw '=='.\n" +
        "src/big.js: max-lines value 700 > 684 allowed\n" +
        "  src/big.js:401:1 File has too many lines (700). Maximum allowed is 400.\n" +
        "ratchet update refused: 1 count(s) above the baseline, 0 message(s) without a rule id, 1 measured value(s) above the baseline\n" +
        "fix: fix the new violation at its cause; the baseline only shrinks\n" +
        "fix: an existing violation grew: bring the function or file back to its recorded value or below; the baseline only shrinks\n" +
        `ratchet update: nothing written to ${BASELINE}\n`,
    });
    expect(read(dir)).toBe(initial);
  });

  it("check --base --admit-from passes a baseline the config change raised and names each admission", () => {
    const dir = initialised();
    commitBase(dir);
    expect(ratchet(dir, "update", AFTER, ADMIT_FROM, BEFORE).code).toBe(0);
    const { code, out } = ratchet(dir, "check", AFTER, "--base", BASE);
    expect(code).toBe(1);
    expect(out).toContain(`src/c.js: no-var 1 > 0 allowed on ${BASE}\n`);
    expect(ratchet(dir, "check", AFTER, "--base", BASE, ADMIT_FROM, BEFORE)).toEqual({
      code: 0,
      out:
        `ratchet ok: 4 file(s) linted, 7 violation(s) within the baseline ${BASELINE}\n` +
        ADMITTED.replaceAll("admitted by", "ratchet base: admitted by") +
        `ratchet base ok: ${BASELINE} is within ${BASE}\n`,
    });
  });

  it("check --base --admit-from fails a baseline raised beyond the config change", () => {
    const dir = initialised();
    commitBase(dir);
    variant(dir, AFTER, "grew-after.json", codeGrew);
    variant(dir, BEFORE, "grew-before.json", codeGrew);
    // `update` cannot write this baseline; one initialised from the grown run stands in for it.
    rmSync(join(dir, BASELINE));
    expect(ratchet(dir, "update", "grew-after.json", "--init").code).toBe(0);
    expect(
      ratchet(dir, "check", "grew-after.json", "--base", BASE, ADMIT_FROM, "grew-before.json"),
    ).toEqual({
      code: 1,
      out:
        `src/c.js: eqeqeq 2 > 1 allowed on ${BASE}\n` +
        `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
        "fix: the baseline only shrinks: restore these counts from the base and fix the violations instead; raising the baseline is an owner decision\n" +
        `src/big.js: max-lines value 700 > 684 allowed on ${BASE}\n` +
        `ratchet check failed: 1 measured value(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
        "fix: the baseline only shrinks: restore these values from the base and shrink the function or file instead; raising the baseline is an owner decision\n",
    });
  });

  it("refuses --admit-from without --base and next to the options it excludes", () => {
    const dir = initialised();
    const initial = read(dir);
    const refusal = (option: string, why: string) => ({
      code: 1,
      out: `ratchet: --admit-from and ${option} exclude each other; ${why}\n`,
    });
    expect(ratchet(dir, "check", AFTER, ADMIT_FROM, BEFORE)).toEqual({
      code: 1,
      out: "ratchet check: --admit-from needs --base <ref>; check alone compares with the working baseline, which `aletha ratchet update --admit-from` writes\n",
    });
    expect(ratchet(dir, "update", AFTER, ADMIT_FROM, BEFORE, "--admit-new-rules")).toEqual(
      refusal(
        "--admit-new-rules",
        "--admit-from admits what the config change adds, new rules included",
      ),
    );
    expect(ratchet(dir, "check", AFTER, ADMIT_FROM, BEFORE, "--files", "src/a.js")).toEqual(
      refusal("--files", "--files judges the listed files against their own baseline entries"),
    );
    expect(ratchet(dir, "update", AFTER, ADMIT_FROM, BEFORE, "--init")).toEqual(
      refusal("--init", "--init records every count"),
    );
    expect(ratchet(dir, "update", AFTER, ADMIT_FROM, BEFORE, "--measure")).toEqual(
      refusal("--measure", "admit the config change first, then write the measured values"),
    );
    writeFileSync(join(dir, "empty.sarif"), JSON.stringify({ version: "2.1.0", runs: [] }));
    expect(ratchet(dir, "update", AFTER, ADMIT_FROM, BEFORE, "--sarif", "empty.sarif")).toEqual(
      refusal(
        "--sarif",
        "the previous config's run covers ESLint only, so every SARIF count would look added",
      ),
    );
    expect(read(dir)).toBe(initial);
  });

  it("refuses an --admit-from report that is no valid ESLint JSON or names a file outside the tree", () => {
    const dir = initialised();
    const initial = read(dir);
    writeFileSync(join(dir, "broken.json"), "[{");
    const broken = ratchet(dir, "update", AFTER, ADMIT_FROM, "broken.json");
    expect(broken.code).toBe(1);
    expect(broken.out).toMatch(/^eslint json invalid: broken\.json\n {2}\S/);
    writeFileSync(join(dir, "empty.json"), "[]");
    const empty = ratchet(dir, "update", AFTER, ADMIT_FROM, "empty.json");
    expect(empty.code).toBe(1);
    expect(empty.out).toMatch(/^eslint json invalid: empty\.json\n/);
    variant(dir, BEFORE, "outside.json", (results) => {
      results.push({ filePath: "/elsewhere/x.js", messages: [] });
    });
    expect(ratchet(dir, "update", AFTER, ADMIT_FROM, "outside.json")).toEqual({
      code: 1,
      out:
        "eslint json invalid: outside.json: file(s) outside the working directory; run aletha from the directory ESLint ran in\n" +
        '  "/elsewhere/x.js"\n',
    });
    expect(read(dir)).toBe(initial);
  });
});
