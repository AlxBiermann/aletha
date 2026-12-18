import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/ratchet");
const BASELINE = "baseline.json";
const ESLINT_TWO = "two-violations.json";
const RUFF_TWO = "sarif-two.json";
const RUFF_THREE = "sarif-three.json";
const GOLANGCI = "sarif-golangci.json";
const BASE = "refs/remotes/origin/main";
const FIX_GROWN = "fix: fix the new violation at its cause; the baseline only shrinks\n";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir holding a copy of every `fixtures/ratchet/` file. */
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-ratchet-sarif-"));
  temps.push(dir);
  for (const name of readdirSync(FIXTURES)) copyFileSync(join(FIXTURES, name), join(dir, name));
  return dir;
}

/** The environment without inherited `GIT_*` variables (a git hook sets `GIT_DIR`). */
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

/** `aletha ratchet <action> <inputs…> --baseline baseline.json <extra…>` in `cwd`. */
function ratchet(cwd: string, action: string, inputs: readonly string[], ...extra: string[]) {
  const result = runCli(["ratchet", action, ...inputs, "--baseline", BASELINE, ...extra], {
    cwd,
    env: ENV,
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

const read = (dir: string) => readFileSync(join(dir, BASELINE), "utf8");

/** Writes `name` in `dir`: a SARIF 2.1.0 log of one ruff run with `results`. */
function writeLog(dir: string, name: string, results: unknown[]): void {
  const run = { tool: { driver: { name: "ruff" } }, results };
  writeFileSync(join(dir, name), JSON.stringify({ version: "2.1.0", runs: [run] }));
}

/** A ruff result for `rule` (or none) at `uri`, line 3, column 1. */
const result = (uri: string, rule?: string) => ({
  ...(rule === undefined ? {} : { ruleId: rule }),
  message: { text: "found it" },
  locations: [
    { physicalLocation: { artifactLocation: { uri }, region: { startLine: 3, startColumn: 1 } } },
  ],
});

/** Makes `dir` a repo with everything in it committed and `refs/remotes/origin/main` at it. */
function commitBase(dir: string): void {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  initScratchGit({ cwd: dir, env: ENV, quiet: true });
  for (const args of [
    ["add", "-A"],
    ["commit", "-qm", "base"],
    ["update-ref", BASE, "HEAD"],
  ]) {
    const done = spawnSync("git", [...identity, ...args], { cwd: dir, encoding: "utf8", env: ENV });
    if (done.status !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
  }
}

describe("aletha ratchet --sarif", () => {
  it("check and update: --init writes a SARIF log's counts as <tool>/<rule>, check accepts them and refuses a new violation", () => {
    const dir = workspace();
    expect(ratchet(dir, "update", ["--sarif", RUFF_TWO], "--init")).toEqual({
      code: 0,
      out: `ratchet update --init: wrote ${BASELINE}, 2 violation(s) in 2 file(s)\n`,
    });
    expect(JSON.parse(read(dir))).toEqual({
      schema: 2,
      counts: { "app/db.py": { "ruff/F401": 1 }, "app/main.py": { "ruff/C901": 1 } },
      values: {},
    });
    expect(ratchet(dir, "check", ["--sarif", RUFF_TWO])).toEqual({
      code: 0,
      out: `ratchet ok: 2 file(s) linted, 2 violation(s) within the baseline ${BASELINE}\n`,
    });
    expect(ratchet(dir, "check", ["--sarif", RUFF_THREE])).toEqual({
      code: 1,
      out:
        "app/api.py: ruff/C901 1 > 0 allowed\n" +
        "  app/api.py:22:5 `create` is too complex (12 > 10)\n" +
        "ratchet check failed: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
        FIX_GROWN,
    });
  });

  it("check and update: update lowers a SARIF count that went away", () => {
    const dir = workspace();
    expect(ratchet(dir, "update", ["--sarif", RUFF_THREE], "--init").code).toBe(0);
    expect(ratchet(dir, "update", ["--sarif", RUFF_TWO])).toEqual({
      code: 0,
      out:
        "lowered: app/api.py: ruff/C901 1 → 0\n" +
        `ratchet update: wrote ${BASELINE}, 1 count(s) lowered, 2 violation(s) remain\n`,
    });
  });

  it("together: an ESLint report and two SARIF logs write one baseline, and a grown count in any is refused", () => {
    const dir = workspace();
    const all = ["--eslint-json", ESLINT_TWO, "--sarif", RUFF_TWO, GOLANGCI];
    expect(ratchet(dir, "update", all, "--init")).toEqual({
      code: 0,
      out: `ratchet update --init: wrote ${BASELINE}, 5 violation(s) in 5 file(s)\n`,
    });
    expect(JSON.parse(read(dir))).toEqual({
      schema: 2,
      counts: {
        "app/db.py": { "ruff/F401": 1 },
        "app/main.py": { "ruff/C901": 1 },
        "cmd/server/main.go": { "golangci-lint/funlen": 1 },
        "src/a.ts": { "no-unused-vars": 1 },
        "src/b.ts": { eqeqeq: 1 },
      },
      values: {},
    });
    expect(ratchet(dir, "check", all).code).toBe(0);
    const grownRuff = ratchet(dir, "check", [
      "--eslint-json",
      ESLINT_TWO,
      "--sarif",
      RUFF_THREE,
      GOLANGCI,
    ]);
    expect(grownRuff.code).toBe(1);
    expect(grownRuff.out).toContain("app/api.py: ruff/C901 1 > 0 allowed\n");
    const grownEslint = ratchet(dir, "check", [
      "--eslint-json",
      "three-violations.json",
      "--sarif",
      RUFF_TWO,
      GOLANGCI,
    ]);
    expect(grownEslint.code).toBe(1);
    expect(grownEslint.out).toContain("src/c.ts: prefer-const 1 > 0 allowed\n");
  });

  it("together: a file two inputs report adds up", () => {
    const dir = workspace();
    writeLog(dir, "more.json", [result("app/main.py", "C901")]);
    expect(ratchet(dir, "update", ["--sarif", RUFF_TWO, "more.json"], "--init").code).toBe(0);
    expect(JSON.parse(read(dir))).toMatchObject({ counts: { "app/main.py": { "ruff/C901": 2 } } });
  });

  describe("refuses", () => {
    /** A temp dir whose baseline holds the counts of `sarif-two.json`, and its text. */
    const initialised = () => {
      const dir = workspace();
      expect(ratchet(dir, "update", ["--sarif", RUFF_TWO], "--init").code).toBe(0);
      return { dir, before: read(dir) };
    };

    it("refuses a run without an input, naming both flags", () => {
      const { dir, before } = initialised();
      const out =
        "ratchet: no input; give --eslint-json <file> (the output of `eslint -f json`), --sarif <file…> (SARIF 2.1.0 logs), or both\n";
      expect(ratchet(dir, "check", [])).toEqual({ code: 1, out });
      expect(ratchet(dir, "update", [])).toEqual({ code: 1, out });
      expect(read(dir)).toBe(before);
    });

    it("refuses an invalid log with the parser's issues under its name, writing nothing", () => {
      const { dir, before } = initialised();
      writeFileSync(join(dir, "bad.json"), JSON.stringify({ version: "2.0.0", runs: [] }));
      const out =
        "sarif invalid: bad.json\n" +
        "  version: expected SARIF version 2.1.0\n" +
        "  runs: expected at least one run\n";
      expect(ratchet(dir, "update", ["--sarif", "bad.json"])).toEqual({ code: 1, out });
      expect(ratchet(dir, "check", ["--sarif", RUFF_TWO, "bad.json"])).toEqual({ code: 1, out });
      writeFileSync(join(dir, "not-json.json"), "{");
      const notJson = ratchet(dir, "check", ["--sarif", "not-json.json"]);
      expect(notJson.code).toBe(1);
      expect(notJson.out).toMatch(/^sarif invalid: not-json\.json\n {2}\S/);
      expect(read(dir)).toBe(before);
    });

    it("refuses a path outside the working directory, a drive-letter path included", () => {
      const { dir, before } = initialised();
      writeLog(dir, "outside.json", [
        result("file:///elsewhere/x.py", "C901"),
        result("file:///C:/work/a.py", "C901"),
        result("../up.py", "C901"),
      ]);
      expect(ratchet(dir, "update", ["--sarif", "outside.json"])).toEqual({
        code: 1,
        out:
          "sarif invalid: outside.json: file(s) outside the working directory; run aletha from the directory the tool ran in\n" +
          '  "/elsewhere/x.py"\n' +
          '  "C:/work/a.py"\n' +
          '  "../up.py"\n',
      });
      expect(read(dir)).toBe(before);
    });

    it("refuses a result without a rule id, with the fix that names the tool's configuration", () => {
      const { dir, before } = initialised();
      writeLog(dir, "rule-less.json", [result("app/main.py", "C901"), result("app/x.py")]);
      const lines = (verdict: string) =>
        "app/x.py:3:1 no rule id: found it\n" +
        `${verdict}: 0 count(s) above the baseline, 1 message(s) without a rule id\n` +
        "fix: a SARIF result without a rule id: configure the tool to write ruleId on every result, or fix the error it reports there\n";
      expect(ratchet(dir, "check", ["--sarif", "rule-less.json"])).toEqual({
        code: 1,
        out: lines("ratchet check failed"),
      });
      expect(ratchet(dir, "update", ["--sarif", "rule-less.json"])).toEqual({
        code: 1,
        out: `${lines("ratchet update refused")}ratchet update: nothing written to ${BASELINE}\n`,
      });
      expect(read(dir)).toBe(before);
    });

    it("refuses check --files next to --sarif", () => {
      const { dir, before } = initialised();
      expect(ratchet(dir, "check", ["--sarif", RUFF_TWO], "--files", "app/main.py")).toEqual({
        code: 1,
        out: "ratchet check: --files and --sarif exclude each other; a SARIF log lists only the files with results, so a file the tool never analysed would pass as clean\n",
      });
      expect(read(dir)).toBe(before);
    });

    it("refuses the same log named twice, which would count twice", () => {
      const { dir, before } = initialised();
      const out = `ratchet: --sarif names ${RUFF_TWO} twice; each log counts once\n`;
      expect(ratchet(dir, "update", ["--sarif", RUFF_TWO, GOLANGCI, RUFF_TWO])).toEqual({
        code: 1,
        out,
      });
      expect(ratchet(dir, "check", ["--sarif", RUFF_TWO, RUFF_TWO])).toEqual({ code: 1, out });
      expect(ratchet(dir, "update", ["--sarif", RUFF_TWO, `./${RUFF_TWO}`], "--init")).toEqual({
        code: 1,
        out: `ratchet: --sarif names ./${RUFF_TWO} twice; each log counts once\n`,
      });
      const link = join(mkdtempSync(join(tmpdir(), "aletha-ratchet-link-")), "repo");
      temps.push(dirname(link));
      symlinkSync(dir, link);
      const throughLink = join(link, RUFF_TWO);
      expect(ratchet(dir, "update", ["--sarif", RUFF_TWO, throughLink], "--init")).toEqual({
        code: 1,
        out: `ratchet: --sarif names ${throughLink} twice; each log counts once\n`,
      });
      expect(read(dir)).toBe(before);
    });
  });

  describe("--admit-new-rules", () => {
    /** A repo whose baseline holds the ESLint fixture's counts, committed as the base. */
    const eslintOnly = () => {
      const dir = workspace();
      expect(ratchet(dir, "update", ["--eslint-json", ESLINT_TWO], "--init").code).toBe(0);
      commitBase(dir);
      return dir;
    };
    const withGo = ["--eslint-json", ESLINT_TWO, "--sarif", GOLANGCI];

    it("admit: update refuses a newly added SARIF tool's rules until --admit-new-rules, which names each", () => {
      const dir = eslintOnly();
      const before = read(dir);
      const refused = ratchet(dir, "update", withGo);
      expect(refused.code).toBe(1);
      expect(refused.out).toContain("cmd/server/main.go: golangci-lint/funlen 1 > 0 allowed\n");
      expect(refused.out).toContain("new rule(s) unknown to the baseline: golangci-lint/funlen;");
      expect(read(dir)).toBe(before);
      expect(ratchet(dir, "update", withGo, "--admit-new-rules")).toEqual({
        code: 0,
        out:
          "admitted: golangci-lint/funlen 1 count(s) in 1 file(s)\n" +
          `ratchet update: wrote ${BASELINE}, 0 count(s) lowered, 1 new rule(s) admitted, 3 violation(s) remain\n`,
      });
      expect(ratchet(dir, "update", withGo, "--admit-new-rules")).toEqual({
        code: 1,
        out:
          `ratchet update --admit-new-rules: no new rule: every rule in ${ESLINT_TWO}, ${GOLANGCI} is known to ` +
          `${BASELINE}; nothing written (\`aletha ratchet update\` lowers counts)\n`,
      });
    });

    it("admit: check --base refuses the admitted SARIF rules without the flag and accepts them with it", () => {
      const dir = eslintOnly();
      expect(ratchet(dir, "update", withGo, "--admit-new-rules").code).toBe(0);
      const refused = ratchet(dir, "check", withGo, "--base", BASE);
      expect(refused.code).toBe(1);
      expect(refused.out).toContain(
        `cmd/server/main.go: golangci-lint/funlen 1 > 0 allowed on ${BASE}\n`,
      );
      expect(ratchet(dir, "check", withGo, "--base", BASE, "--admit-new-rules")).toEqual({
        code: 0,
        out:
          `ratchet ok: 4 file(s) linted, 3 violation(s) within the baseline ${BASELINE}\n` +
          `ratchet base: new rule golangci-lint/funlen admitted: 1 count(s) in 1 file(s), not in ${BASE}'s baseline\n` +
          `ratchet base ok: ${BASELINE} is within ${BASE}\n`,
      });
    });
  });
});
