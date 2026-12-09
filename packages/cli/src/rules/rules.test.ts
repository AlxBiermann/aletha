import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { messageFindings, parseSarifResults, type SarifFileResult } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../../..");
const AST_GREP = join(ROOT, "node_modules/.bin/ast-grep");
const RULES = join(import.meta.dirname, "ast-grep");
const RULE_TESTS = join(import.meta.dirname, "rule-tests");
const CONFIG = join(RULES, "sgconfig.yml");
const FIXTURES = join(ROOT, "fixtures/rules");

/** A language's rules as its fixture shows them. */
interface Language {
  readonly name: string;
  readonly title: string;
  /** The rule ids per fixture file that reports any, in order of line. */
  readonly found: Record<string, string[]>;
  /** A fixture file nothing is reported in. */
  readonly allowed: string;
  /** A rule without a fix: the node kind it reports and the lines of `comments.<ext>` it hits. */
  readonly fixless: { kind: string; file: string; lines: number[] };
}

const PY_COMMENTS = "ast-grep/python/no-comments";
const PY_TIMERS = "ast-grep/python/no-imperative-timers";
const PY_SKIPPED = "ast-grep/python/no-flake-workarounds/skipped";
const PY_RETRIED = "ast-grep/python/no-flake-workarounds/retried";
const RS_COMMENTS = "ast-grep/rust/no-comments";
const RS_TIMERS = "ast-grep/rust/no-imperative-timers";
const RS_IGNORED = "ast-grep/rust/no-flake-workarounds";

const LANGUAGES: Language[] = [
  {
    name: "python",
    title: "Python",
    found: {
      "comments.py": Array<string>(3).fill(PY_COMMENTS),
      "timers.py": Array<string>(5).fill(PY_TIMERS),
      "test_skipped.py": Array<string>(8).fill(PY_SKIPPED),
      "test_retried.py": Array<string>(2).fill(PY_RETRIED),
    },
    allowed: "allowed.py",
    fixless: { kind: "comment", file: "comments.py", lines: [1, 2, 3] },
  },
  {
    name: "rust",
    title: "Rust",
    found: {
      "comments.rs": Array<string>(4).fill(RS_COMMENTS),
      "timers.rs": Array<string>(5).fill(RS_TIMERS),
      "ignored.rs": Array<string>(2).fill(RS_IGNORED),
    },
    allowed: "allowed.rs",
    fixless: { kind: "line_comment", file: "comments.rs", lines: [1, 3, 5] },
  },
];

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp dir holding a copy of `ast-grep/` and `rule-tests/`. */
function copyOfRules(): { config: string; rules: string; ruleTests: string } {
  const dir = mkdtempSync(join(tmpdir(), "aletha-rules-"));
  temps.push(dir);
  const rules = join(dir, "ast-grep");
  const ruleTests = join(dir, "rule-tests");
  cpSync(RULES, rules, { recursive: true });
  cpSync(RULE_TESTS, ruleTests, { recursive: true });
  return { config: join(rules, "sgconfig.yml"), rules, ruleTests };
}

/** The workspace's pinned ast-grep, run in `cwd`: exit status and stdout plus stderr. */
function astGrep(
  args: string[],
  cwd = ROOT,
): { status: number | null; stdout: string; output: string } {
  const run = spawnSync(AST_GREP, args, { cwd, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, output: `${run.stdout}${run.stderr}` };
}

/** The SARIF log of `ast-grep scan` over `path` in a language's fixture, as the ratchet reads it. */
function scan(config: string, language: string, path = "."): SarifFileResult[] {
  const run = astGrep(["scan", "-c", config, "--format", "sarif", path], join(FIXTURES, language));
  expect(run.status).toBe(0);
  return parseSarifResults(JSON.parse(run.stdout));
}

/** Every `id:` of the YAML files under `dir`, sorted. */
function ids(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".yml"))
    .flatMap((path) => [...readFileSync(join(dir, path), "utf8").matchAll(/^id: (\S+)$/gm)])
    .map(([, id]) => id ?? "")
    .sort();
}

/** The contract's findings for every message of the log, per rule id keyed `<file>:<line>`. */
function contractFindings(results: SarifFileResult[]): string[] {
  const byRule = new Map<string, Record<string, string>>();
  for (const { filePath, messages } of results) {
    for (const { ruleId, message, line } of messages) {
      const id = ruleId ?? "<no rule id>";
      byRule.set(id, { ...byRule.get(id), [`${filePath}:${String(line)}`]: message });
    }
  }
  return [...byRule].flatMap(([id, messages]) => messageFindings(id, messages));
}

describe.each(LANGUAGES)("ast-grep rules for $title", ({ name, found, allowed, fixless }) => {
  it("passes and rejects each pattern", () => {
    const tests = ids(join(RULE_TESTS, name)).length;
    const run = astGrep([
      "test",
      "-c",
      CONFIG,
      "-t",
      RULE_TESTS,
      "--skip-snapshot-tests",
      "-f",
      `^${name}/`,
    ]);
    expect(tests).toBeGreaterThan(0);
    expect(run.output).toMatch(new RegExp(`test result: ok\\. ${String(tests)} passed; 0 failed;`));
    expect(run.status).toBe(0);
  });

  it("writes SARIF the ratchet reads", () => {
    const results = scan(CONFIG, name);
    expect(
      Object.fromEntries(
        results.map(({ filePath, messages }) => [filePath, messages.map((m) => m.ruleId)]),
      ),
    ).toEqual(found);
    expect(scan(CONFIG, name, allowed)).toEqual([]);
  });

  it("every rule message names its fix", () => {
    expect(contractFindings(scan(CONFIG, name))).toEqual([]);
    const { config, rules } = copyOfRules();
    writeFileSync(
      join(rules, `rules/${name}/fixless.yml`),
      `id: ${name}/fixless\nlanguage: ${name}\nseverity: warning\nmessage: Comments drift.\nrule:\n  kind: ${fixless.kind}\n`,
    );
    expect(contractFindings(scan(config, name, fixless.file))).toEqual(
      fixless.lines.map(
        (line) =>
          `rule ast-grep/${name}/fixless: message ${fixless.file}:${String(line)} has no ". Fix: <the fix>" part`,
      ),
    );
  });
});

describe("ast-grep rule tests", () => {
  it("fails a rule test whose valid case is reported", () => {
    const { config, ruleTests } = copyOfRules();
    const file = join(ruleTests, "python/no-comments-test.yml");
    const source = readFileSync(file, "utf8");
    writeFileSync(file, source.replace(/^valid:\n/m, "valid:\n  - |\n    x = 1  # noqa\n"));
    const run = astGrep(["test", "-c", config, "-t", ruleTests, "--skip-snapshot-tests"]);
    expect(run.output).toMatch(/FAIL python\/no-comments/);
    expect(run.status).not.toBe(0);
  });

  it("has a rule test for every rule", () => {
    const ruleIds = ids(join(RULES, "rules"));
    expect(ruleIds).toEqual([
      "python/no-comments",
      "python/no-flake-workarounds/retried",
      "python/no-flake-workarounds/skipped",
      "python/no-imperative-timers",
      "rust/no-comments",
      "rust/no-flake-workarounds",
      "rust/no-imperative-timers",
    ]);
    expect(ids(RULE_TESTS)).toEqual(ruleIds);
  });
});
