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
const FIXTURE = join(ROOT, "fixtures/rules/python");

const COMMENTS = "ast-grep/python/no-comments";
const TIMERS = "ast-grep/python/no-imperative-timers";
const SKIPPED = "ast-grep/python/no-flake-workarounds/skipped";
const RETRIED = "ast-grep/python/no-flake-workarounds/retried";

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

/** The SARIF log of `ast-grep scan` over `path` in the fixture, as the ratchet reads it. */
function scan(config: string, path = "."): SarifFileResult[] {
  const run = astGrep(["scan", "-c", config, "--format", "sarif", path], FIXTURE);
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

describe("ast-grep rules for Python", () => {
  it("passes and rejects each pattern", () => {
    const run = astGrep(["test", "-c", CONFIG, "-t", RULE_TESTS, "--skip-snapshot-tests"]);
    expect(run.output).toMatch(/test result: ok\. 4 passed; 0 failed;/);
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
    const ruleIds = ids(join(RULES, "rules"));
    expect(ruleIds).toEqual([
      "python/no-comments",
      "python/no-flake-workarounds/retried",
      "python/no-flake-workarounds/skipped",
      "python/no-imperative-timers",
    ]);
    expect(ids(RULE_TESTS)).toEqual(ruleIds);
  });

  it("writes SARIF the ratchet reads", () => {
    const found = Object.fromEntries(
      scan(CONFIG).map(({ filePath, messages }) => [filePath, messages.map((m) => m.ruleId)]),
    );
    expect(found).toEqual({
      "comments.py": Array<string>(3).fill(COMMENTS),
      "timers.py": Array<string>(5).fill(TIMERS),
      "test_skipped.py": Array<string>(8).fill(SKIPPED),
      "test_retried.py": Array<string>(2).fill(RETRIED),
    });
    expect(scan(CONFIG, "allowed.py")).toEqual([]);
  });

  it("every rule message names its fix", () => {
    expect(contractFindings(scan(CONFIG))).toEqual([]);
    const { config, rules } = copyOfRules();
    writeFileSync(
      join(rules, "rules/python/fixless.yml"),
      "id: python/fixless\nlanguage: python\nseverity: warning\nmessage: Comments drift.\nrule:\n  kind: comment\n",
    );
    expect(contractFindings(scan(config, "comments.py"))).toEqual(
      [1, 2, 3].map(
        (line) =>
          `rule ast-grep/python/fixless: message comments.py:${String(line)} has no ". Fix: <the fix>" part`,
      ),
    );
  });
});
