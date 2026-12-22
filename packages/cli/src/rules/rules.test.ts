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

/** What the fixture `fixtures/rules/<language>/` holds, keyed by its language. */
interface Fixture {
  /** The rule ids the scan reports, per file, sorted: ast-grep's order across rules varies. */
  readonly found: Record<string, string[]>;
  /** The file with every allowed form: the scan reports nothing there. */
  readonly allowed: string;
  /** Folders the rules skip, such as Go's and Composer's `vendor/`: the scan reports nothing there either. */
  readonly skipped?: readonly string[];
  /** A file with comments, the lines of those of `kind`, and that node kind. */
  readonly comments: { file: string; lines: number[]; kind: string };
}

/** `count` times the rule `ast-grep/<language>/<rule>`. */
function reported(language: string, rule: string, count: number): string[] {
  return Array<string>(count).fill(`ast-grep/${language}/${rule}`);
}

const FIXTURES: Record<string, Fixture> = {
  go: {
    found: {
      "comments.go": reported("go", "no-comments", 3),
      "timers.go": reported("go", "no-imperative-timers", 3),
      "skip_test.go": reported("go", "no-flake-workarounds", 6),
    },
    allowed: "allowed.go",
    skipped: ["vendor", "module"],
    comments: { file: "comments.go", lines: [1, 5, 8], kind: "comment" },
  },
  java: {
    found: {
      "RetriedTest.java": reported("java", "no-flake-workarounds/retried", 2),
      "SkippedTest.java": reported("java", "no-flake-workarounds/skipped", 3),
      "Comments.java": reported("java", "no-comments", 4),
      "Timers.java": reported("java", "no-imperative-timers", 5),
    },
    allowed: "Allowed.java",
    comments: { file: "Comments.java", lines: [5, 8], kind: "line_comment" },
  },
  php: {
    found: {
      "comments.php": reported("php", "no-comments", 4),
      "timers.php": reported("php", "no-imperative-timers", 5),
      "SkippedTest.php": reported("php", "no-flake-workarounds", 3),
      "src/vendor/Own.php": [
        "ast-grep/php/no-comments",
        "ast-grep/php/no-flake-workarounds",
        "ast-grep/php/no-imperative-timers",
      ],
    },
    allowed: "allowed.php",
    skipped: ["vendor"],
    comments: { file: "comments.php", lines: [3, 4, 6, 13], kind: "comment" },
  },
  python: {
    found: {
      "comments.py": reported("python", "no-comments", 3),
      "timers.py": reported("python", "no-imperative-timers", 5),
      "test_skipped.py": reported("python", "no-flake-workarounds/skipped", 8),
      "test_retried.py": reported("python", "no-flake-workarounds/retried", 2),
    },
    allowed: "allowed.py",
    comments: { file: "comments.py", lines: [1, 2, 3], kind: "comment" },
  },
  rust: {
    found: {
      "bypass.rs": reported("rust", "no-clippy-bypass", 3),
      "comments.rs": reported("rust", "no-comments", 4),
      "timers.rs": reported("rust", "no-imperative-timers", 5),
      "ignored.rs": reported("rust", "no-flake-workarounds", 2),
    },
    allowed: "allowed.rs",
    comments: { file: "comments.rs", lines: [1, 3, 5], kind: "line_comment" },
  },
};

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

/** The SARIF log of `ast-grep scan` over `path` in the fixture of `language`, as the ratchet reads it. */
function scan(config: string, language: string, path = "."): SarifFileResult[] {
  const fixture = join(ROOT, "fixtures/rules", language);
  const run = astGrep(["scan", "-c", config, "--format", "sarif", path], fixture);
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

/** Every rule id, sorted: each has a rule file and a rule test. */
const RULE_IDS = [
  "go/no-comments",
  "go/no-flake-workarounds",
  "go/no-imperative-timers",
  "java/no-comments",
  "java/no-flake-workarounds/retried",
  "java/no-flake-workarounds/skipped",
  "java/no-imperative-timers",
  "php/no-comments",
  "php/no-flake-workarounds",
  "php/no-imperative-timers",
  "python/no-comments",
  "python/no-flake-workarounds/retried",
  "python/no-flake-workarounds/skipped",
  "python/no-imperative-timers",
  "rust/no-clippy-bypass",
  "rust/no-comments",
  "rust/no-flake-workarounds",
  "rust/no-imperative-timers",
];

describe("ast-grep rules", () => {
  it("passes and rejects each pattern", () => {
    expect(ids(RULE_TESTS)).toEqual(RULE_IDS);
    const run = astGrep(["test", "-c", CONFIG, "-t", RULE_TESTS, "--skip-snapshot-tests"]);
    for (const id of RULE_IDS) expect(run.output).toContain(`PASS ${id} `);
    const count = String(RULE_IDS.length);
    expect(run.output).toMatch(new RegExp(`test result: ok\\. ${count} passed; 0 failed;`));
    expect(run.status).toBe(0);
  });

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
    expect(ids(join(RULES, "rules"))).toEqual(RULE_IDS);
    expect(ids(RULE_TESTS)).toEqual(RULE_IDS);
  });
});

describe.each(Object.entries(FIXTURES))("ast-grep rules on the %s fixture", (language, fixture) => {
  it("writes SARIF the ratchet reads", () => {
    const found = Object.fromEntries(
      scan(CONFIG, language).map(({ filePath, messages }) => [
        filePath,
        messages.map((m) => m.ruleId).sort(),
      ]),
    );
    expect(found).toEqual(fixture.found);
    expect(scan(CONFIG, language, fixture.allowed)).toEqual([]);
    for (const path of fixture.skipped ?? []) expect(scan(CONFIG, language, path)).toEqual([]);
  });

  it("every rule message names its fix", () => {
    expect(contractFindings(scan(CONFIG, language))).toEqual([]);
    const { config, rules } = copyOfRules();
    const { file, lines, kind } = fixture.comments;
    writeFileSync(
      join(rules, `rules/${language}/fixless.yml`),
      `id: ${language}/fixless\nlanguage: ${language}\nseverity: warning\nmessage: Comments drift.\nrule:\n  kind: ${kind}\n`,
    );
    expect(contractFindings(scan(config, language, file))).toEqual(
      lines.map(
        (line) =>
          `rule ast-grep/${language}/fixless: message ${file}:${String(line)} has no ". Fix: <the fix>" part`,
      ),
    );
  });
});
