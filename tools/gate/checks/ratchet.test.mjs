import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../../../fixtures/git/scratch.ts";
import { BASE_REF } from "../../lib/bundle.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { BUNDLE, PLUGIN_BUNDLE } from "../../promote.mjs";
import { BASELINE, RATCHET_CONFIG, check, checkFiles, main } from "./ratchet.mjs";

const EMPTY = '{ "schema": 1, "counts": {} }\n';
const SIMPLE = "export function f(a) {\n  return a;\n}\n";
/** A function with complexity 13, above the threshold of 10. */
const COMPLEX = [
  "export function f(a) {",
  ...Array.from({ length: 12 }, (_, i) => `  if (a === ${String(i)}) return ${String(i)};`),
  "  return 0;",
  "}",
  "",
].join("\n");

let dirs = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
  vi.restoreAllMocks();
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "aletha-ratchet-check-"));
  dirs.push(dir);
  return dir;
}

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function git(root, ...args) {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  execFileSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], {
    cwd: root,
    stdio: "pipe",
  });
}

/**
 * A judged tree: this repo's threshold config, its `node_modules` linked in (ESLint and
 * typescript-eslint; no pnpm command runs there), `files`, and `baseline` (none when `null`), all
 * committed with `refs/remotes/origin/main` at that commit.
 */
function judged({ files = { "tools/a.mjs": SIMPLE }, baseline = EMPTY } = {}) {
  const root = tempDir();
  copyFileSync(join(ROOT, RATCHET_CONFIG), join(root, RATCHET_CONFIG));
  symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"), "dir");
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  if (baseline !== null) write(root, BASELINE, baseline);
  initScratchGit({ cwd: root, env: process.env, quiet: true, branch: "agent/1-probe" });
  write(root, ".git/info/exclude", "/node_modules\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "update-ref", BASE_REF, "HEAD");
  return root;
}

const baselineWith = (counts) => `${JSON.stringify({ schema: 1, counts })}\n`;

describe("ratchet (Stage 1, promoted bundle)", () => {
  it("is green on a tree within its baseline that equals the base's", () => {
    expect(check(judged())).toEqual({ status: "pass" });
  });

  it("is red on a new over-complex function and names file, rule and counts", () => {
    const root = judged();
    write(root, "tools/a.mjs", COMPLEX);
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain("tools/a.mjs: complexity 1 > 0 allowed\n");
  });

  it.each([
    [
      "max-depth",
      "export function f(a) {\n  if (a) { if (a) { if (a) { if (a) { return 1; } } } }\n  return 0;\n}\n",
    ],
    ["max-params", "export function f(a, b, c, d, e) {\n  return a + b + c + d + e;\n}\n"],
    [
      "max-lines-per-function",
      `export function f() {\n${Array.from({ length: 60 }, (_, i) => `  const v${String(i)} = ${String(i)};`).join("\n")}\n  return 0;\n}\n`,
    ],
    [
      "max-lines",
      Array.from({ length: 401 }, (_, i) => `export const v${String(i)} = ${String(i)};\n`).join(
        "",
      ),
    ],
  ])("is red on a new %s violation", (rule, source) => {
    const root = judged();
    write(root, "tools/a.mjs", source);
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`tools/a.mjs: ${rule} 1 > 0 allowed\n`);
  });

  it.each([
    "packages/x/src/a.ts",
    "packages/x/src/a.mts",
    "packages/x/src/a.cts",
    "packages/x/src/a.tsx",
    "packages/x/src/a.js",
    "packages/x/src/a.mjs",
    "packages/x/src/a.test.impl.ts",
    "packages/x/a.test.ts",
    "tools/lib/a.js",
    "tools/lib/a.cjs",
    "tools/lib/a.ts",
    "tools/lib/a.test.js",
  ])("judges %s", (path) => {
    const typed = path.endsWith("ts") ? COMPLEX.replace("f(a)", "f(a: number): number") : COMPLEX;
    const root = judged({ files: { "tools/a.mjs": SIMPLE, [path]: typed } });
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`${path}: complexity 1 > 0 allowed\n`);
  });

  it("gives vitest's test files max-lines 600 and no other threshold, and does not judge tools/vendor/", () => {
    // A describe-like callback of `n` + 3 counted lines, far above `max-lines-per-function` 60.
    const suite = (n) =>
      `export function suite() {\n${Array.from({ length: n }, (_, i) => `  const v${String(i)} = ${String(i)};\n`).join("")}  return 0;\n}\n`;
    const lines = (n) =>
      Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};\n`).join("");
    const files = {
      "tools/a.mjs": SIMPLE,
      // COMPLEX holds 15 counted lines: 15 + 73 = 88.
      "tools/a.test.mjs": `${COMPLEX}${suite(70)}`,
      "packages/x/src/a.ts": SIMPLE,
      // 597 + 3 = 600.
      "packages/x/src/a.test.ts": `${suite(597)}// not counted\n\n`,
      "tools/vendor/aletha.mjs": `${COMPLEX}${lines(700)}`,
    };
    const root = judged({ files });
    expect(check(root)).toEqual({ status: "pass" });
    // 15 + 583 + 3 = 601, and 598 + 3 = 601.
    write(root, "tools/a.test.mjs", `${COMPLEX}${suite(583)}`);
    write(root, "packages/x/src/a.test.ts", suite(598));
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain("tools/a.test.mjs: max-lines 1 > 0 allowed\n");
    expect(result.output).toContain("packages/x/src/a.test.ts: max-lines 1 > 0 allowed\n");
    expect(result.output).not.toContain("complexity");
    expect(result.output).not.toContain("max-lines-per-function");
    expect(result.output).not.toContain("tools/vendor/");
  });

  it.each([
    [
      "tools/a.test.mjs",
      "aletha/no-imperative-timers",
      "export const later = () => setTimeout(() => undefined, 10);\n",
    ],
    [
      "packages/x/src/a.test.ts",
      "aletha/no-flake-workarounds",
      'import { it } from "vitest";\nit.skip("x", () => undefined);\n',
    ],
  ])("test preset from the judge's plugin bundle: %s is red on %s", (path, rule, source) => {
    const root = judged();
    write(root, path, source);
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`${path}: ${rule} 1 > 0 allowed\n`);
  });

  it("is red while the baseline allows more than the tree has, until update lowers it", () => {
    const root = judged({
      files: { "tools/a.mjs": SIMPLE },
      baseline: baselineWith({ "tools/a.mjs": { complexity: 1 } }),
    });
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(
      "allows more than the tree has: lower it with `node tools/gate/checks/ratchet.mjs update`",
    );
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(0);
    expect(check(root)).toEqual({ status: "pass" });
  });

  it("is red when the branch raises its own baseline above origin/main's", () => {
    const root = judged();
    write(root, "tools/a.mjs", COMPLEX);
    write(root, BASELINE, baselineWith({ "tools/a.mjs": { complexity: 1 } }));
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(`tools/a.mjs: complexity 1 > 0 allowed on ${BASE_REF}\n`);
  });

  it("is red when an eslint-disable comment tries to hide a violation", () => {
    const root = judged();
    write(root, "tools/a.mjs", `// eslint-disable-next-line complexity\n${COMPLEX}`);
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain("no rule id");
  });

  it("is green on the PR that introduces the baseline: the base has none", () => {
    const root = judged({ baseline: null });
    write(root, BASELINE, EMPTY);
    expect(check(root)).toEqual({ status: "pass" });
  });

  it("is red without a baseline and says to merge when origin/main has one", () => {
    const root = judged();
    rmSync(join(root, BASELINE));
    expect(check(root)).toEqual({
      status: "fail",
      output: `${BASELINE} is missing; ${BASE_REF} has one: merge it (git merge origin/main)`,
    });
  });

  it("is red without a baseline and names --init when origin/main has none", () => {
    expect(check(judged({ baseline: null }))).toEqual({
      status: "fail",
      output: `${BASELINE} is missing; create it: node tools/gate/checks/ratchet.mjs update --init`,
    });
  });

  it("is red when ESLint fails to run, with ESLint's output", () => {
    const root = judged();
    write(root, RATCHET_CONFIG, 'throw new Error("config exploded");\n');
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/^eslint --config eslint\.config\.ratchet\.js exited 2:\n/);
    expect(result.output).toContain("config exploded");
  });

  it("is red when the judged tree has no ESLint", () => {
    const root = judged();
    rmSync(join(root, "node_modules"));
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain("node_modules/.bin/eslint not found; run `pnpm install`");
  });

  it("is red when the judging bundle exits 0 without its result lines", () => {
    const tools = tempDir();
    write(tools, BUNDLE, "process.exit(0);\n");
    write(tools, PLUGIN_BUNDLE, readFileSync(join(ROOT, PLUGIN_BUNDLE), "utf8"));
    const result = check(judged(), tools);
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/exited 0 without its result line/);
  });
});

describe("ratchet.mjs update", () => {
  it("lowers the baseline after a fix, keeps the fixed rule as cleared, and the check stays green", () => {
    const root = judged({
      files: { "tools/a.mjs": COMPLEX },
      baseline: baselineWith({ "tools/a.mjs": { complexity: 1 } }),
    });
    write(root, "tools/a.mjs", SIMPLE);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(0);
    expect(log.mock.calls.join("\n")).toContain("lowered: tools/a.mjs: complexity 1 → 0");
    expect(JSON.parse(readFileSync(join(root, BASELINE), "utf8"))).toEqual({
      schema: 1,
      counts: {},
      cleared: ["complexity"],
    });
    expect(check(root)).toEqual({ status: "pass" });
  });

  it("refuses to write a baseline that grew", () => {
    const root = judged();
    write(root, "tools/a.mjs", COMPLEX);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(1);
    expect(readFileSync(join(root, BASELINE), "utf8")).toBe(EMPTY);
  });

  it("rejects anything but update [--init] with the usage", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(main(["check"])).toBe(1);
    expect(main(["update", "--force"])).toBe(1);
    expect(error.mock.calls.flat()).toEqual([
      "usage: node tools/gate/checks/ratchet.mjs update [--init]",
      "usage: node tools/gate/checks/ratchet.mjs update [--init]",
    ]);
  });
});

describe("ratchet: the node preset from the judge's plugin bundle", () => {
  const TIMER = "export const later = () => setTimeout(() => undefined, 10);\n";
  const THROWS = 'throw new Error("judged plugin executed");\n';
  const timerBaseline = baselineWith({ "tools/a.mjs": { "aletha/no-imperative-timers": 1 } });
  const CACHE = ".aletha/.cache";
  const MAX_PARAMS = '"max-params": ["error", 4]';
  const NO_COMMENTS = '"aletha/no-comments": "off",';
  const FOUR = "export function f(a, b, c, d) {\n  return [a, b, c, d];\n}\n";
  const FIVE = "export function g(a, b, c, d, e) {\n  return [a, b, c, d, e];\n}\n";
  const editConfig = (root, from, to) => {
    const text = readFileSync(join(root, RATCHET_CONFIG), "utf8");
    expect(text).toContain(from);
    writeFileSync(join(root, RATCHET_CONFIG), text.replace(from, to));
  };

  it("plugin bundle: a new timer is red with the rule's message and fix", () => {
    const root = judged();
    write(root, "tools/a.mjs", TIMER);
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(
      /^tools\/a\.mjs: aletha\/no-imperative-timers 1 > 0 allowed\n {2}tools\/a\.mjs:1:\d+ .*`setTimeout`.*Fix: /m,
    );
  });

  it("plugin bundle: aletha/no-comments stays off", () => {
    const files = { "tools/a.mjs": `// a comment\n/** a doc comment */\n${SIMPLE}` };
    expect(check(judged({ files }))).toEqual({ status: "pass" });
  });

  it("plugin bundle: the judged tree's own bundle and plugin sources never run under another toolsRoot", () => {
    const files = {
      "tools/a.mjs": SIMPLE,
      [PLUGIN_BUNDLE]: THROWS,
      "packages/eslint-plugin/src/index.ts": THROWS,
    };
    const root = judged({ files });
    expect(check(root, ROOT)).toEqual({ status: "pass" });
    // The same tree as its own judge loads its throwing bundle: the variable is what decides.
    const own = check(root, root);
    expect(own.status).toBe("fail");
    expect(own.output).toContain("judged plugin executed");
  });

  it("plugin bundle: a missing judge bundle is red naming pnpm promote", () => {
    const tools = tempDir();
    write(tools, BUNDLE, readFileSync(join(ROOT, BUNDLE), "utf8"));
    expect(check(judged(), tools)).toEqual({
      status: "fail",
      output: `${join(tools, PLUGIN_BUNDLE)} not found; run \`pnpm promote\` in ${tools}`,
    });
  });

  it("admit: without a config change a baseline raised for a new rule is red", () => {
    const root = judged();
    write(root, "tools/a.mjs", TIMER);
    write(root, BASELINE, timerBaseline);
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(
      `tools/a.mjs: aletha/no-imperative-timers 1 > 0 allowed on ${BASE_REF}\n`,
    );
    expect(result.output).toContain("is admitted only with `--admit-new-rules`");
  });

  it("admit: a changed threshold of a known rule enters through update, linted again with the merge base's config, leaving no scratch file", () => {
    const root = judged({ files: { "tools/a.mjs": FOUR } });
    editConfig(root, MAX_PARAMS, '"max-params": ["error", 3]');
    // Committed: HEAD's config is the changed one, so only the merge base's admits anything.
    git(root, "commit", "-q", "-am", "tighten max-params");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(0);
    expect(log.mock.calls.join("\n")).toContain(
      "admitted by the config change: tools/a.mjs: max-params 0 → 1",
    );
    expect(JSON.parse(readFileSync(join(root, BASELINE), "utf8")).counts).toEqual({
      "tools/a.mjs": { "max-params": 1 },
    });
    expect(check(root)).toEqual({ status: "pass" });
    expect(readdirSync(join(root, CACHE))).toEqual([]);
  });

  it("admit: a violation the merge base's config also reports stays red", () => {
    const root = judged({ files: { "tools/a.mjs": FOUR } });
    editConfig(root, MAX_PARAMS, '"max-params": ["error", 3]');
    write(root, "tools/b.mjs", FIVE);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(1);
    expect(log.mock.calls.join("\n")).toMatch(/^tools\/b\.mjs: max-params 1 > 0 allowed$/m);
    expect(readFileSync(join(root, BASELINE), "utf8")).toBe(EMPTY);
  });

  it("admit: code the branch adds that only the changed config reports is admitted with it", () => {
    const root = judged();
    editConfig(root, MAX_PARAMS, '"max-params": ["error", 3]');
    write(root, "tools/b.mjs", FOUR);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(0);
    expect(log.mock.calls.join("\n")).toContain(
      "admitted by the config change: tools/b.mjs: max-params 0 → 1",
    );
    expect(check(root)).toEqual({ status: "pass" });
  });

  it("admit: a rule the merge base's config leaves off enters with all its counts", () => {
    const root = judged({ files: { "tools/a.mjs": TIMER } });
    editConfig(root, NO_COMMENTS, `${NO_COMMENTS}\n      "aletha/no-imperative-timers": "off",`);
    git(root, "commit", "-q", "-am", "timers off");
    git(root, "update-ref", BASE_REF, "HEAD");
    copyFileSync(join(ROOT, RATCHET_CONFIG), join(root, RATCHET_CONFIG));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(0);
    expect(log.mock.calls.join("\n")).toContain(
      "admitted by the config change: tools/a.mjs: aletha/no-imperative-timers 0 → 1",
    );
    expect(JSON.parse(readFileSync(join(root, BASELINE), "utf8"))).toEqual(
      JSON.parse(timerBaseline),
    );
    expect(check(root)).toEqual({ status: "pass" });
  });

  it("admit: a merge-base config ESLint cannot load is red with ESLint's output", () => {
    const root = judged();
    write(root, RATCHET_CONFIG, 'throw new Error("base config exploded");\n');
    git(root, "commit", "-q", "-am", "break the config");
    git(root, "update-ref", BASE_REF, "HEAD");
    copyFileSync(join(ROOT, RATCHET_CONFIG), join(root, RATCHET_CONFIG));
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(
      /^eslint --config \.aletha\/\.cache\/ratchet-base-[0-9a-f-]+\.js exited 2:\n/,
    );
    expect(result.output).toContain("base config exploded");
    expect(readdirSync(join(root, CACHE))).toEqual([]);
  });

  it("admit: nothing without a merge base whose config differs: origin/main at the change, or no origin/main", () => {
    const root = judged({ files: { "tools/a.mjs": FOUR } });
    editConfig(root, MAX_PARAMS, '"max-params": ["error", 3]');
    git(root, "commit", "-q", "-am", "tighten max-params");
    git(root, "update-ref", BASE_REF, "HEAD");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(1);
    git(root, "update-ref", "-d", BASE_REF);
    expect(main(["update"], root)).toBe(1);
    expect(log.mock.calls.join("\n")).toMatch(
      /^tools\/a\.mjs: max-params 1 > 0 allowed\n[\s\S]*^tools\/a\.mjs: max-params 1 > 0 allowed$/m,
    );
    expect(existsSync(join(root, CACHE))).toBe(false);
  });

  it("admit: a config absent at the merge base and added on the branch gets no second run and admits nothing", () => {
    const root = judged({ files: { "tools/a.mjs": FIVE } });
    git(root, "rm", "-q", RATCHET_CONFIG);
    git(root, "commit", "-q", "-m", "drop the config");
    git(root, "update-ref", BASE_REF, "HEAD");
    copyFileSync(join(ROOT, RATCHET_CONFIG), join(root, RATCHET_CONFIG));
    git(root, "add", RATCHET_CONFIG);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(main(["update"], root)).toBe(1);
    expect(log.mock.calls.join("\n")).toMatch(/^tools\/a\.mjs: max-params 1 > 0 allowed$/m);
    expect(existsSync(join(root, CACHE))).toBe(false);
  });

  it("admit: lines of what the config change admitted pass only when the base line follows them", () => {
    const ok = "ratchet ok: 1 file(s) linted, 1 violation(s) within the baseline b";
    const admitted = "ratchet base: admitted by the config change: tools/a.mjs: r 0 → 1";
    const newRule =
      "ratchet base: new rule r admitted: 1 count(s) in 1 file(s), not in m's baseline";
    const baseOk = "ratchet base ok: b is within m";
    const judgedBy = (lines) => {
      const tools = tempDir();
      write(tools, BUNDLE, `console.log(${JSON.stringify(lines.join("\n"))});\n`);
      write(tools, PLUGIN_BUNDLE, readFileSync(join(ROOT, PLUGIN_BUNDLE), "utf8"));
      return check(judged(), tools);
    };
    const red = judgedBy([ok, admitted]);
    expect(red.status).toBe("fail");
    expect(red.output).toContain("exited 0 without its result lines");
    expect(judgedBy([ok, newRule, baseOk]).status).toBe("fail");
    expect(judgedBy([ok, admitted, admitted, baseOk])).toEqual({ status: "pass" });
  });
});

describe("ratchet.mjs check --files (per edit)", () => {
  it("is red on a new violation in an edited file, naming file, rule and counts", () => {
    const root = judged();
    write(root, "tools/a.mjs", COMPLEX);
    const result = checkFiles(root, ["tools/a.mjs"]);
    expect(result.status).toBe("fail");
    expect(result.output).toContain("tools/a.mjs: complexity 1 > 0 allowed\n");
  });

  it("judges the edited files only, each against its own baseline entries, without slack", () => {
    const root = judged({
      files: { "tools/a.mjs": COMPLEX, "tools/b.mjs": SIMPLE, "tools/c.mjs": SIMPLE },
      baseline: baselineWith({
        "tools/a.mjs": { complexity: 1 },
        "tools/c.mjs": { complexity: 1 },
      }),
    });
    write(root, "tools/d.mjs", COMPLEX);
    // a.mjs is at its baseline, c.mjs below it (stop's whole-tree check judges slack), d.mjs
    // over it but not edited.
    expect(checkFiles(root, ["tools/a.mjs", "tools/b.mjs", "tools/c.mjs"])).toEqual({
      status: "pass",
    });
  });

  it("is green with nothing to lint: no source file, tools/vendor/, or a file ESLint ignores", () => {
    const ignored = "packages/x/node_modules/a.mjs";
    const root = judged({ files: { "tools/a.mjs": SIMPLE, "tools/vendor/x.mjs": COMPLEX } });
    write(root, "README.md", "# x\n");
    write(root, ignored, COMPLEX);
    expect(checkFiles(root, ["README.md", "tools/vendor/x.mjs", ignored])).toEqual({
      status: "pass",
    });
    write(root, "tools/a.mjs", COMPLEX);
    const result = checkFiles(root, [ignored, "tools/a.mjs"]);
    expect(result.output).toContain("tools/a.mjs: complexity 1 > 0 allowed\n");
    expect(result.output).not.toContain(ignored);
  });

  it("is red without a baseline, as the whole-tree check", () => {
    const root = judged({ baseline: null });
    expect(checkFiles(root, ["tools/a.mjs"])).toEqual({
      status: "fail",
      output: `${BASELINE} is missing; create it: node tools/gate/checks/ratchet.mjs update --init`,
    });
  });
});
