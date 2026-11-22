import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const ESLINT = join(REPO_ROOT, "node_modules/eslint/bin/eslint.js");
const FIXTURES = join(REPO_ROOT, "fixtures/ratchet");
const BASELINE = "baseline.json";
const TWO = "two-violations.json";
const THREE = "three-violations.json";
const ONE = "one-violation.json";
const PARSE_ERROR = "parse-error.json";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir holding a copy of every `fixtures/ratchet/` file. */
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "trellis-ratchet-"));
  temps.push(dir);
  for (const name of readdirSync(FIXTURES)) copyFileSync(join(FIXTURES, name), join(dir, name));
  return dir;
}

/** The environment without inherited `GIT_*` variables (a git hook sets `GIT_DIR`). */
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

function run(cwd: string, file: string, args: readonly string[], env = ENV) {
  const result = spawnSync(process.execPath, [file, ...args], { cwd, encoding: "utf8", env });
  if (result.error) throw result.error;
  return { code: result.status, out: result.stdout + result.stderr };
}

function ratchet(cwd: string, action: string, eslintJson: string, ...extra: string[]) {
  const args = ["ratchet", action, "--eslint-json", eslintJson, "--baseline", BASELINE];
  return run(cwd, BIN, [...args, ...extra]);
}

const read = (dir: string, name = BASELINE) => readFileSync(join(dir, name), "utf8");

/** A temp dir with a baseline initialised from the two-violation fixture. */
function initialised(): string {
  const dir = workspace();
  expect(ratchet(dir, "update", TWO, "--init").code).toBe(0);
  return dir;
}

/** Runs git in `cwd` with a fixed identity; throws on a non-zero exit. */
function git(cwd: string, ...args: string[]): void {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  const result = spawnSync("git", [...identity, ...args], { cwd, encoding: "utf8", env: ENV });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

const BASE = "refs/remotes/origin/main";

/** Makes `dir` a repo with everything in it committed and `refs/remotes/origin/main` at it. */
function commitBase(dir: string): void {
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  git(dir, "update-ref", BASE, "HEAD");
}

/** Rewrites the baseline in `dir` with `change` applied to its parsed counts. */
function editBaseline(
  dir: string,
  change: (counts: Record<string, Record<string, number>>) => void,
) {
  const baseline = JSON.parse(read(dir)) as { counts: Record<string, Record<string, number>> };
  change(baseline.counts);
  writeFileSync(join(dir, BASELINE), JSON.stringify(baseline));
}

const BASE_FIX =
  "fix: the baseline only shrinks: restore these counts from the base and fix the violations " +
  "instead; raising the baseline is an owner decision\n";

/** The line `check` prints under `src/c.ts: prefer-const 1 > 0 allowed` for the fixture. */
const C_MESSAGE = "  src/c.ts:2:5 'total' is never reassigned. Use 'const' instead.\n";

/** The line after a refusal over `prefer-const`, a rule the working baseline does not know. */
const NEW_NOTE =
  "new rule(s) unknown to the baseline: prefer-const; a rule just turned on enters it only with " +
  "`trellis ratchet update --admit-new-rules`, in a change the owner merges\n";

/** The line after a base refusal over `prefer-const`, a rule the base's baseline does not know. */
const BASE_NOTE =
  `new rule(s) unknown to ${BASE}'s baseline: prefer-const; a rule just turned on is admitted ` +
  "only with `--admit-new-rules`, in a change the owner merges\n";

interface Message {
  ruleId: string | null;
  message: string;
  line?: number;
  column?: number;
}

/** Writes `name` in `dir`: ESLint JSON with one result per `[filePath, messages]` entry. */
function writeResults(dir: string, name: string, results: [string, Message[]][]): void {
  const json = results.map(([filePath, messages]) => ({ filePath, messages }));
  writeFileSync(join(dir, name), JSON.stringify(json));
}

describe("trellis ratchet", () => {
  it("P1: update --init writes the baseline of the two-violation fixture, which check accepts", () => {
    const dir = workspace();
    const init = ratchet(dir, "update", TWO, "--init");
    expect(init).toEqual({
      code: 0,
      out: `ratchet update --init: wrote ${BASELINE}, 2 violation(s) in 2 file(s)\n`,
    });
    expect(JSON.parse(read(dir))).toEqual({
      schema: 1,
      counts: { "src/a.ts": { "no-unused-vars": 1 }, "src/b.ts": { eqeqeq: 1 } },
    });
    expect(ratchet(dir, "check", TWO)).toEqual({
      code: 0,
      out: `ratchet ok: 3 file(s) linted, 2 violation(s) within the baseline ${BASELINE}\n`,
    });
  });

  it("P2: check rejects the three-violation fixture and names the new violation's file and rule", () => {
    const dir = initialised();
    const { code, out } = ratchet(dir, "check", THREE);
    expect(code).toBe(1);
    expect(out).toBe(
      "src/c.ts: prefer-const 1 > 0 allowed\n" +
        C_MESSAGE +
        "ratchet check failed: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
        "fix: fix the new violation at its cause; the baseline only shrinks\n" +
        NEW_NOTE,
    );
  });

  it("P2: check names a count above a non-zero baseline entry with both counts", () => {
    const dir = initialised();
    const doubled = JSON.parse(read(dir, TWO)) as { messages: unknown[] }[];
    const [first] = doubled;
    if (first === undefined) throw new Error("fixture has no results");
    first.messages.push(...first.messages);
    writeFileSync(join(dir, "doubled.json"), JSON.stringify(doubled));
    const { code, out } = ratchet(dir, "check", "doubled.json");
    expect(code).toBe(1);
    expect(out).toContain("src/a.ts: no-unused-vars 2 > 1 allowed\n");
  });

  it("P3: check accepts the one-violation fixture and update drops the fixed entry", () => {
    const dir = initialised();
    expect(ratchet(dir, "check", ONE)).toEqual({
      code: 0,
      out:
        `ratchet ok: 3 file(s) linted, 1 violation(s) within the baseline ${BASELINE}; ` +
        "1 count(s) below it, run `trellis ratchet update` to lower it\n",
    });
    expect(ratchet(dir, "update", ONE)).toEqual({
      code: 0,
      out:
        "lowered: src/a.ts: no-unused-vars 1 → 0\n" +
        `ratchet update: wrote ${BASELINE}, 1 count(s) lowered, 1 violation(s) remain\n`,
    });
    expect(JSON.parse(read(dir))).toEqual({
      schema: 1,
      counts: { "src/b.ts": { eqeqeq: 1 } },
      cleared: ["no-unused-vars"],
    });
    expect(ratchet(dir, "update", ONE)).toEqual({
      code: 0,
      out: `ratchet update: ${BASELINE} unchanged\n`,
    });
  });

  it("P4: update refuses the three-violation fixture and leaves the baseline byte-identical", () => {
    const dir = initialised();
    const before = read(dir);
    const { code, out } = ratchet(dir, "update", THREE);
    expect(code).toBe(1);
    expect(out).toContain("src/c.ts: prefer-const 1 > 0 allowed\n");
    expect(out).toContain(`ratchet update: nothing written to ${BASELINE}\n`);
    expect(read(dir)).toBe(before);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  describe("rejecting inputs", () => {
    it.each(["check", "update"])("P5: %s fails on a parse error (ruleId null)", (action) => {
      const dir = initialised();
      const before = read(dir);
      const { code, out } = ratchet(dir, action, PARSE_ERROR);
      expect(code).toBe(1);
      expect(out).toContain("src/c.ts:4:12 no rule id: Parsing error: Unexpected token )\n");
      expect(out).toContain("1 message(s) without a rule id");
      expect(read(dir)).toBe(before);
    });

    it("P5: update --init fails on a parse error and writes nothing", () => {
      const dir = workspace();
      const { code, out } = ratchet(dir, "update", PARSE_ERROR, "--init");
      expect(code).toBe(1);
      expect(out).toContain("src/c.ts:4:12 no rule id: ");
      expect(out).toContain(`ratchet update --init: nothing written to ${BASELINE}`);
      expect(existsSync(join(dir, BASELINE))).toBe(false);
    });

    it("P5: update --init refuses an existing baseline and leaves it unchanged", () => {
      const dir = initialised();
      const before = read(dir);
      expect(ratchet(dir, "update", ONE, "--init")).toEqual({
        code: 1,
        out: `ratchet update --init: ${BASELINE} exists; run \`trellis ratchet update\` to lower it\n`,
      });
      expect(read(dir)).toBe(before);
    });

    it.each([
      ["a zero count", { "src/a.ts": { eqeqeq: 0 } }, '  counts."src/a.ts".eqeqeq: '],
      ["a path key with ..", { "../x.ts": { eqeqeq: 1 } }, '  counts."../x.ts": invalid key'],
      ["an absolute path key", { "/x.ts": { eqeqeq: 1 } }, '  counts."/x.ts": invalid key'],
      ["a path key with ./", { "./x.ts": { eqeqeq: 1 } }, '  counts."./x.ts": invalid key'],
    ])("P5: check and update reject a baseline with %s, naming the key path", (_n, c, issue) => {
      const dir = workspace();
      const text = JSON.stringify({ schema: 1, counts: c });
      writeFileSync(join(dir, BASELINE), text);
      for (const action of ["check", "update"]) {
        const { code, out } = ratchet(dir, action, TWO);
        expect(code).toBe(1);
        expect(out).toContain(`baseline invalid: ${BASELINE}\n${issue}`);
      }
      expect(read(dir)).toBe(text);
    });

    it("P5: check and update reject a baseline whose schema is not 1", () => {
      const dir = workspace();
      const text = JSON.stringify({ schema: 2, counts: {} });
      writeFileSync(join(dir, BASELINE), text);
      for (const action of ["check", "update"]) {
        const { code, out } = ratchet(dir, action, TWO);
        expect(code).toBe(1);
        expect(out).toContain(`baseline invalid: ${BASELINE}\n  schema: `);
      }
      expect(read(dir)).toBe(text);
    });

    it("P5: check and update reject a missing baseline", () => {
      const dir = workspace();
      for (const action of ["check", "update"]) {
        expect(ratchet(dir, action, TWO)).toEqual({
          code: 1,
          out: `ratchet: no baseline at ${BASELINE}; create it with \`trellis ratchet update --init --eslint-json <file>\`\n`,
        });
      }
      expect(existsSync(join(dir, BASELINE))).toBe(false);
    });

    it.each([
      ["not an array of results", '{"filePath":"src/a.ts","messages":[]}', "  (root): "],
      ["an empty array", "[]", "  (root): lists no linted file"],
      ["not JSON", "src/a.ts: 1 problem", "  "],
    ])("P5: check and update reject ESLint JSON that is %s", (_name, text, issue) => {
      const dir = initialised();
      const before = read(dir);
      writeFileSync(join(dir, "bad.json"), text);
      for (const action of ["check", "update"]) {
        const { code, out } = ratchet(dir, action, "bad.json");
        expect(code).toBe(1);
        expect(out).toContain(`eslint json invalid: bad.json\n${issue}`);
      }
      expect(read(dir)).toBe(before);
    });

    it("P5: a filePath outside the working directory is rejected and named", () => {
      const dir = initialised();
      const before = read(dir);
      const results = JSON.parse(read(dir, TWO)) as { filePath: string }[];
      results.push({ ...results[0], filePath: "/elsewhere/src/x.ts" });
      results.push({ ...results[0], filePath: "../sibling/y.ts" });
      writeFileSync(join(dir, "outside.json"), JSON.stringify(results));
      for (const action of ["check", "update"]) {
        const { code, out } = ratchet(dir, action, "outside.json");
        expect(code).toBe(1);
        expect(out).toBe(
          "eslint json invalid: outside.json: file(s) outside the working directory; run trellis " +
            'from the directory ESLint ran in\n  "/elsewhere/src/x.ts"\n  "../sibling/y.ts"\n',
        );
      }
      expect(read(dir)).toBe(before);
    });
  });

  describe("real ESLint output", () => {
    /**
     * Lints `src/a.js` in `cwd` with two error rules and one warning rule, writing `eslint.json`;
     * returns ESLint's exit code.
     */
    function lint(cwd: string): number | null {
      const rules = ["no-unused-vars: error", "eqeqeq: error", "no-console: warn"];
      const args = ["--no-config-lookup", ...rules.flatMap((rule) => ["--rule", rule])];
      return run(cwd, ESLINT, [...args, "-f", "json", "-o", "eslint.json", "src/a.js"]).code;
    }

    function project(): string {
      const dir = mkdtempSync(join(tmpdir(), "trellis-ratchet-eslint-"));
      temps.push(dir);
      mkdirSync(join(dir, "src"));
      const source = [
        "const unused = 1;",
        "let x = 2;",
        "if (x == 3) x = 4;",
        "console.log(x);",
        "// eslint-disable-next-line eqeqeq",
        "if (x == 5) x = 6;",
      ];
      writeFileSync(join(dir, "src/a.js"), `${source.join("\n")}\n`);
      return dir;
    }

    // The warning counts; the eqeqeq violation under eslint-disable is suppressed and does not.
    const expected = {
      schema: 1,
      counts: { "src/a.js": { eqeqeq: 1, "no-console": 1, "no-unused-vars": 1 } },
    };

    it("P6: absolute filePaths become repo-relative POSIX keys", () => {
      const dir = project();
      expect(lint(dir)).toBe(1);
      const [result] = JSON.parse(read(dir, "eslint.json")) as {
        filePath: string;
        messages: { severity: number }[];
        suppressedMessages: { ruleId: string }[];
      }[];
      expect(isAbsolute(result?.filePath ?? "")).toBe(true);
      expect(result?.messages.map(({ severity }) => severity).sort()).toEqual([1, 2, 2]);
      expect(result?.suppressedMessages.map(({ ruleId }) => ruleId)).toEqual(["eqeqeq"]);
      expect(ratchet(dir, "update", "eslint.json", "--init").code).toBe(0);
      expect(JSON.parse(read(dir))).toEqual(expected);
      expect(ratchet(dir, "check", "eslint.json").code).toBe(0);
    });

    it("P6: the same holds when the directory is reached through a symlink", () => {
      const dir = project();
      const links = mkdtempSync(join(tmpdir(), "trellis-ratchet-link-"));
      temps.push(links);
      const link = join(links, "repo");
      symlinkSync(dir, link, "dir");
      expect(lint(link)).toBe(1);
      expect(ratchet(link, "update", "eslint.json", "--init").code).toBe(0);
      expect(JSON.parse(read(dir))).toEqual(expected);
    });

    it("messages: a count above the baseline shows ESLint's own message, line and column", () => {
      const dir = project();
      expect(lint(dir)).toBe(1);
      writeFileSync(join(dir, BASELINE), '{ "schema": 1, "counts": {} }');
      const { code, out } = ratchet(dir, "check", "eslint.json");
      expect(code).toBe(1);
      expect(out).toContain(
        "src/a.js: eqeqeq 1 > 0 allowed\n  src/a.js:3:7 Expected '===' and instead saw '=='.\n",
      );
      expect(out).toContain(
        "src/a.js: no-console 1 > 0 allowed\n  src/a.js:4:1 Unexpected console statement.\n",
      );
    });
  });

  describe("messages under each count above the baseline", () => {
    const prefer = (line: number, column: number): Message => ({
      ruleId: "prefer-const",
      message: `'v${String(line)}_${String(column)}' is never reassigned. Use 'const' instead.`,
      line,
      column,
    });

    it("messages: at most five, in file order (line, then column), then how many more", () => {
      const dir = initialised();
      const spots = [
        [9, 1],
        [2, 5],
        [7, 3],
        [2, 1],
        [11, 2],
        [4, 8],
        [13, 1],
      ] as const;
      writeResults(dir, "seven.json", [
        ["src/c.ts", spots.map(([line, column]) => prefer(line, column))],
      ]);
      expect(ratchet(dir, "check", "seven.json")).toEqual({
        code: 1,
        out:
          "src/c.ts: prefer-const 7 > 0 allowed\n" +
          "  src/c.ts:2:1 'v2_1' is never reassigned. Use 'const' instead.\n" +
          "  src/c.ts:2:5 'v2_5' is never reassigned. Use 'const' instead.\n" +
          "  src/c.ts:4:8 'v4_8' is never reassigned. Use 'const' instead.\n" +
          "  src/c.ts:7:3 'v7_3' is never reassigned. Use 'const' instead.\n" +
          "  src/c.ts:9:1 'v9_1' is never reassigned. Use 'const' instead.\n" +
          "  … 2 more\n" +
          "ratchet check failed: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
          "fix: fix the new violation at its cause; the baseline only shrinks\n" +
          NEW_NOTE,
      });
    });

    it("messages: five print without a more line; equal positions keep ESLint's order", () => {
      const dir = initialised();
      const tie = { ...prefer(3, 1), message: "second at 3:1" };
      writeResults(dir, "five.json", [
        ["src/c.ts", [prefer(5, 1), prefer(3, 1), tie, prefer(1, 9), prefer(1, 2)]],
      ]);
      const { code, out } = ratchet(dir, "check", "five.json");
      expect(code).toBe(1);
      expect(out).toContain(
        "src/c.ts: prefer-const 5 > 0 allowed\n" +
          "  src/c.ts:1:2 'v1_2' is never reassigned. Use 'const' instead.\n" +
          "  src/c.ts:1:9 'v1_9' is never reassigned. Use 'const' instead.\n" +
          "  src/c.ts:3:1 'v3_1' is never reassigned. Use 'const' instead.\n" +
          "  src/c.ts:3:1 second at 3:1\n" +
          "  src/c.ts:5:1 'v5_1' is never reassigned. Use 'const' instead.\n" +
          "ratchet check failed",
      );
    });

    it("messages: every message of the rule in the file, not only the ones above the baseline", () => {
      const dir = initialised();
      const unused = (line: number): Message => ({
        ruleId: "no-unused-vars",
        message: `'u${String(line)}' is assigned a value but never used.`,
        line,
        column: 7,
      });
      writeResults(dir, "grown.json", [
        ["src/a.ts", [unused(8), unused(3), { ruleId: "eqeqeq", message: "other rule", line: 1 }]],
        ["src/b.ts", [{ ruleId: "eqeqeq", message: "within the baseline", line: 5, column: 9 }]],
      ]);
      const { code, out } = ratchet(dir, "check", "grown.json");
      expect(code).toBe(1);
      expect(out).toBe(
        "src/a.ts: eqeqeq 1 > 0 allowed\n" +
          "  src/a.ts:1 other rule\n" +
          "src/a.ts: no-unused-vars 2 > 1 allowed\n" +
          "  src/a.ts:3:7 'u3' is assigned a value but never used.\n" +
          "  src/a.ts:8:7 'u8' is assigned a value but never used.\n" +
          "ratchet check failed: 2 count(s) above the baseline, 0 message(s) without a rule id\n" +
          "fix: fix the new violation at its cause; the baseline only shrinks\n",
      );
    });

    it("messages: a message without a position shows the path; a line break becomes a space", () => {
      const dir = initialised();
      const message = "File has too many lines (500).\n  Maximum allowed is 400.";
      writeResults(dir, "odd.json", [["src/c.ts", [{ ruleId: "max-lines", message }]]]);
      const { code, out } = ratchet(dir, "check", "odd.json");
      expect(code).toBe(1);
      expect(out).toContain(
        "src/c.ts: max-lines 1 > 0 allowed\n" +
          "  src/c.ts File has too many lines (500). Maximum allowed is 400.\n" +
          "ratchet check failed",
      );
    });

    it("messages: ANSI sequences and control characters go, every line break is a space, a column needs a line", () => {
      const dir = initialised();
      const coloured = "\u001b[31mred\u001b[0m text\u2028second\u0007 part\r\n  third\u2029\n";
      writeResults(dir, "raw.json", [
        [
          "src/c.ts",
          [
            { ruleId: "max-lines", message: coloured, line: 3 },
            { ruleId: "max-lines", message: "column only", column: 5 },
            { ruleId: "max-lines", message: "Expected one of:\n[x] or [y]", line: 4 },
            { ruleId: "max-lines", message: "col\t[error] here", line: 5 },
          ],
        ],
      ]);
      const { code, out } = ratchet(dir, "check", "raw.json");
      expect(code).toBe(1);
      expect(out).toContain(
        "src/c.ts: max-lines 4 > 0 allowed\n" +
          "  src/c.ts column only\n" +
          "  src/c.ts:3 red text second part third\n" +
          "  src/c.ts:4 Expected one of: [x] or [y]\n" +
          "  src/c.ts:5 col\t[error] here\n" +
          "ratchet check failed",
      );
    });

    it("messages: a file listed twice adds up, absolute paths print repo-relative, update shows them", () => {
      const dir = initialised();
      const absolute = join(realpathSync(dir), "src/c.ts");
      writeResults(dir, "twice.json", [
        [absolute, [prefer(4, 2)]],
        ["src/c.ts", [prefer(1, 1)]],
      ]);
      const before = read(dir);
      expect(ratchet(dir, "update", "twice.json")).toEqual({
        code: 1,
        out:
          "src/c.ts: prefer-const 2 > 0 allowed\n" +
          "  src/c.ts:1:1 'v1_1' is never reassigned. Use 'const' instead.\n" +
          "  src/c.ts:4:2 'v4_2' is never reassigned. Use 'const' instead.\n" +
          "ratchet update refused: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
          "fix: fix the new violation at its cause; the baseline only shrinks\n" +
          NEW_NOTE +
          `ratchet update: nothing written to ${BASELINE}\n`,
      });
      expect(read(dir)).toBe(before);
    });

    it("messages: a passing check prints none", () => {
      expect(ratchet(initialised(), "check", TWO)).toEqual({
        code: 0,
        out: `ratchet ok: 3 file(s) linted, 2 violation(s) within the baseline ${BASELINE}\n`,
      });
    });
  });

  describe("check --base", () => {
    /** A repo whose base commit holds the two-violation baseline, checked out unchanged. */
    function based(): string {
      const dir = initialised();
      commitBase(dir);
      return dir;
    }

    const check = (dir: string, eslintJson: string, ref = BASE) =>
      ratchet(dir, "check", eslintJson, "--base", ref);

    it("P1: rejects a baseline entry the base does not have, naming file, rule, counts and ref", () => {
      const dir = based();
      editBaseline(dir, (counts) => (counts["src/c.ts"] = { "prefer-const": 1 }));
      expect(check(dir, THREE)).toEqual({
        code: 1,
        out:
          `src/c.ts: prefer-const 1 > 0 allowed on ${BASE}\n` +
          `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
          BASE_FIX +
          BASE_NOTE,
      });
    });

    it("P1: rejects a count raised above the base's", () => {
      const dir = based();
      editBaseline(dir, (counts) => (counts["src/a.ts"] = { "no-unused-vars": 2 }));
      const { code, out } = check(dir, TWO);
      expect(code).toBe(1);
      expect(out).toContain(`src/a.ts: no-unused-vars 2 > 1 allowed on ${BASE}\n`);
    });

    it("P1: prints the count report and the base report when both fail", () => {
      const dir = based();
      editBaseline(dir, (counts) => (counts["src/d.ts"] = { eqeqeq: 1 }));
      expect(check(dir, THREE)).toEqual({
        code: 1,
        out:
          "src/c.ts: prefer-const 1 > 0 allowed\n" +
          C_MESSAGE +
          "ratchet check failed: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
          "fix: fix the new violation at its cause; the baseline only shrinks\n" +
          NEW_NOTE +
          `src/d.ts: eqeqeq 1 > 0 allowed on ${BASE}\n` +
          `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
          BASE_FIX,
      });
    });

    it("P2: accepts a baseline equal to the base's", () => {
      expect(check(based(), TWO)).toEqual({
        code: 0,
        out:
          `ratchet ok: 3 file(s) linted, 2 violation(s) within the baseline ${BASELINE}\n` +
          `ratchet base ok: ${BASELINE} is within ${BASE}\n`,
      });
    });

    it("P2: accepts a baseline lowered below the base's", () => {
      const dir = based();
      expect(ratchet(dir, "update", ONE).code).toBe(0);
      expect(check(dir, ONE)).toEqual({
        code: 0,
        out:
          `ratchet ok: 3 file(s) linted, 1 violation(s) within the baseline ${BASELINE}\n` +
          `ratchet base ok: ${BASELINE} is within ${BASE}\n`,
      });
    });

    it("P2: accepts an absolute baseline path through a symlink above the repo", () => {
      const dir = based();
      const links = mkdtempSync(join(tmpdir(), "trellis-ratchet-link-"));
      temps.push(links);
      symlinkSync(dir, join(links, "repo"), "dir");
      const absolute = join(links, "repo", BASELINE);
      const args = ["ratchet", "check", "--eslint-json", TWO, "--baseline", absolute];
      expect(run(dir, BIN, [...args, "--base", BASE])).toEqual({
        code: 0,
        out:
          `ratchet ok: 3 file(s) linted, 2 violation(s) within the baseline ${absolute}\n` +
          `ratchet base ok: ${absolute} is within ${BASE}\n`,
      });
    });

    it("P2: finds the base file from a subdirectory of the repo", () => {
      const root = mkdtempSync(join(tmpdir(), "trellis-ratchet-repo-"));
      temps.push(root);
      const sub = join(root, "sub");
      mkdirSync(sub);
      for (const name of readdirSync(FIXTURES)) copyFileSync(join(FIXTURES, name), join(sub, name));
      expect(ratchet(sub, "update", TWO, "--init").code).toBe(0);
      commitBase(root);
      expect(check(sub, TWO).out).toContain(`ratchet base ok: ${BASELINE} is within ${BASE}\n`);
      editBaseline(sub, (counts) => (counts["src/c.ts"] = { "prefer-const": 1 }));
      const { code, out } = check(sub, THREE);
      expect(code).toBe(1);
      expect(out).toContain(`1 count(s) of ${BASELINE} above ${BASE}:sub/${BASELINE}\n`);
    });

    it("P3: passes when the base has no baseline file, saying so", () => {
      const dir = workspace();
      commitBase(dir);
      expect(ratchet(dir, "update", TWO, "--init").code).toBe(0);
      expect(check(dir, TWO)).toEqual({
        code: 0,
        out:
          `ratchet ok: 3 file(s) linted, 2 violation(s) within the baseline ${BASELINE}\n` +
          `ratchet base: no baseline at ${BASE}:${BASELINE}, nothing to compare\n`,
      });
    });

    it.each(["nope", "-q"])("P4: rejects a base ref that is no commit (%s)", (ref) => {
      expect(ratchet(based(), "check", TWO, `--base=${ref}`)).toEqual({
        code: 1,
        out: `ratchet: base ref ${ref} is not a commit\n`,
      });
    });

    it("P4: rejects a base baseline that fails the schema, naming the key path", () => {
      const dir = workspace();
      writeFileSync(join(dir, BASELINE), '{"schema":1,"counts":{"src/a.ts":{"eqeqeq":0}}}');
      commitBase(dir);
      rmSync(join(dir, BASELINE));
      expect(ratchet(dir, "update", TWO, "--init").code).toBe(0);
      const { code, out } = check(dir, TWO);
      expect(code).toBe(1);
      expect(out).toContain(
        `base baseline invalid: ${BASE}:${BASELINE}\n  counts."src/a.ts".eqeqeq: `,
      );
    });

    it("P4: rejects a working directory outside a git repository", () => {
      const dir = initialised();
      const env = { ...ENV, GIT_CEILING_DIRECTORIES: resolve(dir, "..") };
      const args = ["ratchet", "check", "--eslint-json", TWO, "--baseline", BASELINE];
      const { code, out } = run(dir, BIN, [...args, "--base", BASE], env);
      expect(code).toBe(1);
      expect(out).toMatch(/^ratchet: --base needs a git repository: /);
    });

    it("P4: rejects a baseline that is a symlink to a raised file", () => {
      const dir = based();
      editBaseline(dir, (counts) => (counts["src/c.ts"] = { "prefer-const": 1 }));
      writeFileSync(join(dir, "raised.json"), read(dir));
      rmSync(join(dir, BASELINE));
      symlinkSync("raised.json", join(dir, BASELINE));
      expect(check(dir, THREE)).toEqual({
        code: 1,
        out: `ratchet: baseline ${BASELINE} passes through a symlink (${BASELINE}); --base compares regular files only\n`,
      });
    });

    it("P4: rejects a baseline in a symlinked directory", () => {
      const dir = workspace();
      mkdirSync(join(dir, "real"));
      symlinkSync("real", join(dir, "linked"), "dir");
      const baseline = "linked/baseline.json";
      const init = ["ratchet", "update", "--init", "--eslint-json", TWO, "--baseline", baseline];
      expect(run(dir, BIN, init).code).toBe(0);
      commitBase(dir);
      const args = ["ratchet", "check", "--eslint-json", TWO, "--baseline", baseline];
      const { code, out } = run(dir, BIN, [...args, "--base", BASE]);
      expect(code).toBe(1);
      expect(out).toContain(
        `passes through a symlink (linked); --base compares regular files only`,
      );
    });

    it("P4: rejects a baseline outside the repository", () => {
      const dir = based();
      const elsewhere = mkdtempSync(join(tmpdir(), "trellis-ratchet-outside-"));
      temps.push(elsewhere);
      const outside = join(elsewhere, BASELINE);
      writeFileSync(outside, read(dir));
      const args = ["ratchet", "check", "--eslint-json", TWO, "--baseline", outside];
      expect(run(dir, BIN, [...args, "--base", BASE])).toEqual({
        code: 1,
        out: `ratchet: baseline ${outside} lies outside the git repository\n`,
      });
    });

    it("P4: rejects a baseline path not spelled as on disk", () => {
      const dir = based();
      const upper = BASELINE.toUpperCase();
      const args = ["ratchet", "check", "--eslint-json", TWO, "--baseline", upper];
      const { code, out } = run(dir, BIN, [...args, "--base", BASE]);
      expect(code).toBe(1);
      // A case-sensitive file system has no such file; a case-insensitive one reads baseline.json.
      expect(out).toContain(
        existsSync(join(dir, upper))
          ? `ratchet: baseline ${upper}: no entry named exactly "${upper}" on disk`
          : `ratchet: no baseline at ${upper}`,
      );
    });

    it("P4: rejects a base entry that is not a regular file", () => {
      const dir = workspace();
      symlinkSync(TWO, join(dir, BASELINE));
      commitBase(dir);
      rmSync(join(dir, BASELINE));
      expect(ratchet(dir, "update", TWO, "--init").code).toBe(0);
      expect(check(dir, TWO)).toEqual({
        code: 1,
        out: `base baseline invalid: ${BASE}:${BASELINE}\n  not a regular file (mode 120000)\n`,
      });
    });

    it("P4: rejects a base whose baseline object git cannot read", () => {
      const dir = based();
      const oid = spawnSync("git", ["rev-parse", `${BASE}:${BASELINE}`], {
        cwd: dir,
        encoding: "utf8",
        env: ENV,
      }).stdout.trim();
      rmSync(join(dir, ".git/objects", oid.slice(0, 2), oid.slice(2)));
      const { code, out } = check(dir, TWO);
      expect(code).toBe(1);
      expect(out).toContain(`ratchet: cannot read ${BASE}:${BASELINE}: `);
    });

    it("P4: a refusal keeps the count report in front", () => {
      const { code, out } = check(based(), THREE, "nope");
      expect(code).toBe(1);
      expect(out).toBe(
        "src/c.ts: prefer-const 1 > 0 allowed\n" +
          C_MESSAGE +
          "ratchet check failed: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
          "fix: fix the new violation at its cause; the baseline only shrinks\n" +
          NEW_NOTE +
          "ratchet: base ref nope is not a commit\n",
      );
    });
  });

  describe("--admit-new-rules", () => {
    const EXISTING = "existing-rule-new-file.json";
    const ADMIT = "--admit-new-rules";
    const admit = (dir: string, eslintJson: string) => ratchet(dir, "update", eslintJson, ADMIT);
    const checkBase = (dir: string, eslintJson: string, ...extra: string[]) =>
      ratchet(dir, "check", eslintJson, "--base", BASE, ...extra);
    const NO_NEW =
      `ratchet update --admit-new-rules: no new rule: every rule in ${THREE} is known to ` +
      `${BASELINE}; nothing written (\`trellis ratchet update\` lowers counts)\n`;

    it("admit: update writes a new rule's counts and names the rule and how many it admitted", () => {
      const dir = initialised();
      expect(admit(dir, THREE)).toEqual({
        code: 0,
        out:
          "admitted: prefer-const 1 count(s) in 1 file(s)\n" +
          `ratchet update: wrote ${BASELINE}, 0 count(s) lowered, 1 new rule(s) admitted, 3 violation(s) remain\n`,
      });
      expect(JSON.parse(read(dir))).toEqual({
        schema: 1,
        counts: {
          "src/a.ts": { "no-unused-vars": 1 },
          "src/b.ts": { eqeqeq: 1 },
          "src/c.ts": { "prefer-const": 1 },
        },
      });
      expect(ratchet(dir, "check", THREE).code).toBe(0);
    });

    it("admit: sums a new rule over its files and lowers known counts in the same run", () => {
      const dir = initialised();
      const long = (line: number): Message => ({ ruleId: "max-lines", message: "long", line });
      writeResults(dir, "mixed.json", [
        ["src/a.ts", []],
        ["src/b.ts", [{ ruleId: "eqeqeq", message: "within the baseline", line: 5 }]],
        ["src/c.ts", [long(1), long(2)]],
        ["src/d.ts", [long(3)]],
      ]);
      expect(admit(dir, "mixed.json")).toEqual({
        code: 0,
        out:
          "lowered: src/a.ts: no-unused-vars 1 → 0\n" +
          "admitted: max-lines 3 count(s) in 2 file(s)\n" +
          `ratchet update: wrote ${BASELINE}, 1 count(s) lowered, 1 new rule(s) admitted, 4 violation(s) remain\n`,
      });
      expect(JSON.parse(read(dir))).toEqual({
        schema: 1,
        counts: {
          "src/b.ts": { eqeqeq: 1 },
          "src/c.ts": { "max-lines": 2 },
          "src/d.ts": { "max-lines": 1 },
        },
        cleared: ["no-unused-vars"],
      });
    });

    it("admit: a grown count of a known rule refuses the whole run and admits nothing", () => {
      const dir = initialised();
      const before = read(dir);
      expect(admit(dir, EXISTING)).toEqual({
        code: 1,
        out:
          "src/c.ts: eqeqeq 1 > 0 allowed\n" +
          "  src/c.ts:4:11 Expected '===' and instead saw '=='.\n" +
          "ratchet update refused: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
          "fix: fix the new violation at its cause; the baseline only shrinks\n" +
          `ratchet update: nothing written to ${BASELINE}\n`,
      });
      expect(read(dir)).toBe(before);
    });

    it("admit: update refuses when no rule is new, so a second admission writes nothing", () => {
      const dir = initialised();
      expect(admit(dir, THREE).code).toBe(0);
      const admitted = read(dir);
      expect(admit(dir, THREE)).toEqual({ code: 1, out: NO_NEW });
      expect(read(dir)).toBe(admitted);
    });

    it("admit: a rule whose counts all reached zero stays known under cleared and is not new", () => {
      const dir = workspace();
      expect(ratchet(dir, "update", THREE, "--init").code).toBe(0);
      expect(ratchet(dir, "update", TWO).code).toBe(0);
      const cleared = read(dir);
      expect(cleared).toContain('  },\n  "cleared": [\n    "prefer-const"\n  ]\n}\n');
      const { code, out } = admit(dir, THREE);
      expect(code).toBe(1);
      expect(out).toContain("src/c.ts: prefer-const 1 > 0 allowed\n");
      expect(out).not.toContain("admitted:");
      expect(read(dir)).toBe(cleared);
      const checked = ratchet(dir, "check", THREE);
      expect(checked.code).toBe(1);
      expect(checked.out).not.toContain("new rule(s)");
    });

    it("admit: a message without a rule id refuses the admission", () => {
      const dir = initialised();
      const before = read(dir);
      const { code, out } = admit(dir, PARSE_ERROR);
      expect(code).toBe(1);
      expect(out).toContain("src/c.ts:4:12 no rule id: Parsing error: Unexpected token )\n");
      expect(read(dir)).toBe(before);
    });

    it("admit: --admit-new-rules on check without --base is a usage error (exit 1)", () => {
      expect(ratchet(initialised(), "check", THREE, ADMIT)).toEqual({
        code: 1,
        out:
          "ratchet check: --admit-new-rules needs --base <ref>; check alone compares with the " +
          "working baseline, which `trellis ratchet update --admit-new-rules` writes\n",
      });
    });

    it("admit: --init with --admit-new-rules is a usage error and writes nothing", () => {
      const dir = workspace();
      expect(ratchet(dir, "update", TWO, "--init", ADMIT)).toEqual({
        code: 1,
        out: "ratchet update: --init and --admit-new-rules exclude each other; --init records every rule's counts\n",
      });
      expect(existsSync(join(dir, BASELINE))).toBe(false);
    });

    it("admit: check --base accepts a rule the base does not know and reports it before base ok", () => {
      const dir = initialised();
      commitBase(dir);
      expect(admit(dir, THREE).code).toBe(0);
      expect(checkBase(dir, THREE, ADMIT)).toEqual({
        code: 0,
        out:
          `ratchet ok: 3 file(s) linted, 3 violation(s) within the baseline ${BASELINE}\n` +
          `ratchet base: new rule prefer-const admitted: 1 count(s) in 1 file(s), not in ${BASE}'s baseline\n` +
          `ratchet base ok: ${BASELINE} is within ${BASE}\n`,
      });
    });

    it("admit: check --base without the flag refuses the same branch and names the flag", () => {
      const dir = initialised();
      commitBase(dir);
      expect(admit(dir, THREE).code).toBe(0);
      expect(checkBase(dir, THREE)).toEqual({
        code: 1,
        out:
          `src/c.ts: prefer-const 1 > 0 allowed on ${BASE}\n` +
          `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
          BASE_FIX +
          BASE_NOTE,
      });
    });

    it("admit: check --base with the flag still refuses a raised count of a rule the base knows", () => {
      const dir = initialised();
      commitBase(dir);
      rmSync(join(dir, BASELINE));
      expect(ratchet(dir, "update", EXISTING, "--init").code).toBe(0);
      expect(checkBase(dir, EXISTING, ADMIT)).toEqual({
        code: 1,
        out:
          `src/c.ts: eqeqeq 1 > 0 allowed on ${BASE}\n` +
          `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
          BASE_FIX,
      });
    });

    it("admit: check --base refuses a baseline that lost a rule the base keeps under cleared", () => {
      const dir = workspace();
      expect(ratchet(dir, "update", THREE, "--init").code).toBe(0);
      expect(ratchet(dir, "update", TWO).code).toBe(0);
      commitBase(dir);
      rmSync(join(dir, BASELINE));
      expect(ratchet(dir, "update", TWO, "--init").code).toBe(0);
      const lost =
        `prefer-const: known to ${BASE}:${BASELINE}, missing from ${BASELINE}\n` +
        `ratchet check failed: 1 rule(s) known to ${BASE}:${BASELINE} missing from ${BASELINE}\n` +
        'fix: keep every rule the base knows; a rule without counts stays under "cleared", where ' +
        "`trellis ratchet update` puts it\n";
      expect(checkBase(dir, TWO)).toEqual({ code: 1, out: lost });
      expect(checkBase(dir, TWO, ADMIT)).toEqual({ code: 1, out: lost });
    });

    it("admit: check --base does not admit a rule the base keeps under cleared", () => {
      const dir = workspace();
      expect(ratchet(dir, "update", THREE, "--init").code).toBe(0);
      expect(ratchet(dir, "update", TWO).code).toBe(0);
      commitBase(dir);
      rmSync(join(dir, BASELINE));
      expect(ratchet(dir, "update", THREE, "--init").code).toBe(0);
      expect(checkBase(dir, THREE, ADMIT)).toEqual({
        code: 1,
        out:
          `src/c.ts: prefer-const 1 > 0 allowed on ${BASE}\n` +
          `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
          BASE_FIX,
      });
    });
  });
});
