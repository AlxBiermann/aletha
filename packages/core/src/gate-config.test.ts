import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASE,
  DEFAULT_BUDGET_SECONDS,
  GATE_CONFIG_PATH,
  GATE_PHASES,
  GateConfigError,
  checkPhase,
  isGatePhase,
  parseGateConfig,
  planCheck,
  stopHandoff,
  stopNext,
  stopRounds,
} from "./index.ts";

const lint = { id: "lint", run: "pnpm lint", fix: "pnpm lint --fix" };
const test = { id: "unit-tests", run: "pnpm test" };

function issuesOf(input: unknown): readonly string[] {
  try {
    parseGateConfig(input);
  } catch (error) {
    if (error instanceof GateConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected parseGateConfig to throw");
}

describe("parseGateConfig", () => {
  it("returns the parsed config, checks in file order", () => {
    const config = { schema: 1, checks: [lint, test] };
    expect(parseGateConfig(config)).toEqual(config);
    expect(GATE_CONFIG_PATH).toBe(".aletha/gate.json");
  });

  it("names both indexes of a duplicate id", () => {
    expect(issuesOf({ schema: 1, checks: [lint, test, { ...test, run: "true" }] })).toEqual([
      'checks.2.id: duplicate id "unit-tests", also checks.1.id',
    ]);
  });

  it("refuses an empty checks list", () => {
    expect(issuesOf({ schema: 1, checks: [] })).toEqual(["checks: must list at least one check"]);
  });

  it("refuses unknown keys at the root and in a check", () => {
    expect(issuesOf({ schema: 1, checks: [lint], extra: true })[0]).toMatch(/^\(root\): .*"extra"/);
    expect(issuesOf({ schema: 1, checks: [{ ...lint, timeout: 5 }] })[0]).toMatch(
      /^checks\.0: .*"timeout"/,
    );
  });

  it("names the key path of a missing run and a non-kebab-case id", () => {
    expect(issuesOf({ schema: 1, checks: [lint, { id: "x" }] })[0]).toMatch(/^checks\.1\.run: /);
    expect(issuesOf({ schema: 1, checks: [{ ...lint, id: "Lint_All" }] })).toEqual([
      "checks.0.id: expected a kebab-case id (a-z, 0-9, -)",
    ]);
  });

  it("refuses blank text and NUL bytes in run and fix", () => {
    expect(issuesOf({ schema: 1, checks: [{ ...lint, run: "  " }] })).toEqual([
      "checks.0.run: must not be blank",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...lint, fix: "" }] })).toEqual([
      "checks.0.fix: must not be blank",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...lint, run: "true\0x" }] })).toEqual([
      "checks.0.run: must not contain a NUL byte",
    ]);
  });

  it("refuses another schema version and a non-object", () => {
    expect(issuesOf({ schema: 2, checks: [lint] })[0]).toMatch(/^schema: /);
    expect(issuesOf([])[0]).toMatch(/^\(root\): /);
  });
});

describe("parseGateConfig: autofix", () => {
  const fixable = { id: "format", run: "prettier --check .", autofix: "prettier --write ." };

  it("autofix: accepts it on a run check, next to fix, files, changed and phase, and keeps it", () => {
    const input = {
      schema: 1,
      checks: [
        {
          ...fixable,
          fix: "pnpm gate --fix",
          files: ["**"],
          changed: "x {files}",
          phase: "static",
        },
        test,
      ],
    };
    const parsed = parseGateConfig(input);
    expect(parsed).toEqual(input);
    expect(parsed.checks[0]).toHaveProperty("autofix", "prettier --write .");
  });

  it("autofix: refuses blank text, a NUL byte and a non-string at its key path", () => {
    expect(issuesOf({ schema: 1, checks: [lint, { ...fixable, autofix: " \n" }] })).toEqual([
      "checks.1.autofix: must not be blank",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...fixable, autofix: "true\0rm -rf" }] })).toEqual([
      "checks.0.autofix: must not contain a NUL byte",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...fixable, autofix: ["prettier"] }] })[0]).toMatch(
      /^checks\.0\.autofix: /,
    );
  });

  it("autofix: refuses it on every built-in check (use)", () => {
    const uses = [
      "aletha/map-lint",
      "aletha/map-drift",
      "aletha/corrections",
      "aletha/skills",
      "aletha/codeowners",
      "aletha/evidence",
    ];
    const checks = uses.map((use, index) => ({ id: `b${String(index)}`, use, autofix: "true" }));
    expect(issuesOf({ schema: 1, checks })).toEqual(
      uses.map(
        (_use, index) =>
          `checks.${String(index)}.autofix: not allowed with use; only a run check has an autofix command`,
      ),
    );
  });

  it("autofix: plans the check's run, never its autofix", () => {
    expect(planCheck(fixable)).toEqual({ command: "prettier --check ." });
  });
});

describe("parseGateConfig: files, changed and budgetSeconds", () => {
  const docs = {
    id: "docs",
    run: "lint .",
    files: ["**/*.md", "docs/?.txt"],
    changed: "lint {files}",
  };

  it("accepts files, changed and budgetSeconds, all optional", () => {
    const config = { schema: 1, budgetSeconds: 300, checks: [docs, { ...lint, files: ["*.ts"] }] };
    expect(parseGateConfig(config)).toEqual(config);
    expect(DEFAULT_BUDGET_SECONDS).toBe(120);
  });

  it("refuses changed without files and without the {files} placeholder", () => {
    expect(issuesOf({ schema: 1, checks: [{ ...lint, changed: "lint {files}" }] })).toEqual([
      "checks.0.files: required with changed",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...docs, changed: "lint ." }] })).toEqual([
      "checks.0.changed: must contain the placeholder {files}",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...docs, changed: " " }] })).toContain(
      "checks.0.changed: must not be blank",
    );
  });

  it("refuses an empty files list and glob syntax the changed-files matcher lacks", () => {
    expect(issuesOf({ schema: 1, checks: [{ ...docs, files: [] }] })).toEqual([
      "checks.0.files: must list at least one glob",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...docs, files: ["*.md", "{a,b}.ts"] }] })).toEqual([
      "checks.0.files.1: unsupported glob syntax ({, }, [, ] or !); only *, ? and ** are supported",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...docs, files: "*.md" }] })[0]).toMatch(
      /^checks\.0\.files: /,
    );
  });

  it("refuses a budgetSeconds of 0, 1.5 or a string", () => {
    expect(issuesOf({ schema: 1, budgetSeconds: 0, checks: [lint] })).toEqual([
      "budgetSeconds: must be at least 1",
    ]);
    expect(issuesOf({ schema: 1, budgetSeconds: 1.5, checks: [lint] })).toEqual([
      "budgetSeconds: must be a whole number of seconds",
    ]);
    expect(issuesOf({ schema: 1, budgetSeconds: "120", checks: [lint] })[0]).toMatch(
      /^budgetSeconds: /,
    );
  });
});

describe("parseGateConfig, stopNext, stopRounds and stopHandoff: stop", () => {
  const withStop = (stop: unknown) => ({ schema: 1, checks: [lint], stop });
  const next = 'Ship it. Blocked: `ticket block {issue} "<question>"` (#{issue}).';

  it("accepts stop with a next holding {issue} and <question>, and a config without stop", () => {
    expect(parseGateConfig(withStop({ next }))).toEqual(withStop({ next }));
    expect(parseGateConfig({ schema: 1, checks: [lint] }).stop).toBeUndefined();
  });

  it("refuses a blank, non-string or multi-line next at stop.next", () => {
    expect(issuesOf(withStop({ next: "  " }))).toEqual(["stop.next: must not be blank"]);
    expect(issuesOf(withStop({ next: 7 }))[0]).toMatch(/^stop\.next: .*string/);
    expect(issuesOf(withStop({ next: "fix it\nthen ship" }))).toEqual([
      "stop.next: must be one line",
    ]);
    expect(issuesOf(withStop({ next: "fix it\r" }))).toEqual(["stop.next: must be one line"]);
    expect(issuesOf(withStop({ next: "a\0b" }))).toEqual([
      "stop.next: must not contain a NUL byte",
    ]);
  });

  it("refuses a placeholder other than {issue} in stop.next, naming each once", () => {
    expect(issuesOf(withStop({ next: "see PR {pr}" }))).toEqual([
      "stop.next: unknown placeholder {pr}; only {issue} is replaced",
    ]);
    expect(issuesOf(withStop({ next: "{Issue} {pr} {issue} {pr} {}" }))).toEqual([
      "stop.next: unknown placeholders {Issue}, {pr}, {}; only {issue} is replaced",
    ]);
    // Braces around anything but a name are text: a JSON example stays allowed.
    expect(parseGateConfig(withStop({ next: 'write { "a": 1 } to it' })).stop?.next).toBe(
      'write { "a": 1 } to it',
    );
  });

  it("refuses an unknown key under stop and a stop that is not an object; every key is optional", () => {
    expect(issuesOf(withStop({ next, then: "x" }))[0]).toMatch(/^stop: .*"then"/);
    expect(issuesOf(withStop("ship"))[0]).toMatch(/^stop: .*object/);
    expect(parseGateConfig(withStop({})).stop).toEqual({});
  });

  it("accepts stop.rounds from 1 to 8 and reads 3 without it", () => {
    for (const rounds of [1, 3, 8]) {
      expect(stopRounds(parseGateConfig(withStop({ rounds })))).toBe(rounds);
    }
    expect(stopRounds(parseGateConfig(withStop({ next })))).toBe(3);
    expect(stopRounds(parseGateConfig({ schema: 1, checks: [lint] }))).toBe(3);
  });

  it("refuses a stop.rounds of 0, 9, 1.5 or a string, naming stop.rounds", () => {
    for (const rounds of [0, 9, 1.5]) {
      expect(issuesOf(withStop({ rounds }))).toEqual([
        "stop.rounds: must be a whole number from 1 to 8",
      ]);
    }
    expect(issuesOf(withStop({ rounds: "3" }))).toHaveLength(1);
    expect(issuesOf(withStop({ rounds: "3" }))[0]).toMatch(/^stop\.rounds: .*number/);
  });

  it("refuses a blank, multi-line or NUL stop.handoff, naming stop.handoff", () => {
    expect(issuesOf(withStop({ handoff: " " }))).toEqual(["stop.handoff: must not be blank"]);
    expect(issuesOf(withStop({ handoff: "stop\nhand over" }))).toEqual([
      "stop.handoff: must be one line",
    ]);
    expect(issuesOf(withStop({ handoff: "a\0b" }))).toEqual([
      "stop.handoff: must not contain a NUL byte",
    ]);
    expect(issuesOf(withStop({ handoff: 3 }))[0]).toMatch(/^stop\.handoff: .*string/);
  });

  it("refuses a placeholder in stop.handoff other than {issue} and {rounds}", () => {
    expect(issuesOf(withStop({ handoff: "park {branch} after {rounds}" }))).toEqual([
      "stop.handoff: unknown placeholder {branch}; only {issue} and {rounds} are replaced",
    ]);
    // {rounds} is the hand-over's alone: in stop.next it stays refused.
    expect(issuesOf(withStop({ next: "round {rounds}" }))).toEqual([
      "stop.next: unknown placeholder {rounds}; only {issue} is replaced",
    ]);
  });

  it("stopHandoff replaces every {issue} and {rounds} literally and is undefined without it", () => {
    const handoff = "$& $' `x` $(y) {issue}/{rounds} {issue} {rounds}";
    const config = parseGateConfig(withStop({ handoff, rounds: 5 }));
    expect(stopHandoff(config, 42, 3)).toBe("$& $' `x` $(y) 42/3 42 3");
    expect(stopHandoff(parseGateConfig(withStop({ next })), 42, 3)).toBeUndefined();
    expect(stopNext(config, 42)).toBeUndefined();
  });

  it("stopNext replaces every {issue} literally and is undefined without stop", () => {
    const config = parseGateConfig(withStop({ next: "$& $' `x` $(y) {issue}/{issue}" }));
    expect(stopNext(config, 42)).toBe("$& $' `x` $(y) 42/42");
    expect(stopNext(parseGateConfig({ schema: 1, checks: [lint] }), 42)).toBeUndefined();
  });
});

describe("parseGateConfig: stop.skip", () => {
  const withSkip = (skip: unknown) => ({ schema: 1, checks: [lint, test], stop: { skip } });

  it("accepts ids of the config's checks that leave at least one", () => {
    expect(parseGateConfig(withSkip(["unit-tests"])).stop?.skip).toEqual(["unit-tests"]);
  });

  it("refuses an id that is no check and one named twice, naming the entry", () => {
    expect(issuesOf(withSkip(["nope"]))).toEqual(['stop.skip.0: no check has the id "nope"']);
    expect(issuesOf(withSkip(["unit-tests", "unit-tests"]))).toEqual([
      'stop.skip.1: "unit-tests" is named twice',
    ]);
  });

  it("refuses a skip of every check, an empty list and a list that is not of strings", () => {
    expect(issuesOf(withSkip(["lint", "unit-tests"]))).toEqual([
      "stop.skip: must leave the stop gate at least one check",
    ]);
    expect(issuesOf(withSkip([]))).toEqual(["stop.skip: must name at least one check"]);
    expect(issuesOf(withSkip([7]))[0]).toMatch(/^stop\.skip\.0: .*string/);
    expect(issuesOf(withSkip("lint"))[0]).toMatch(/^stop\.skip: .*array/);
  });
});

describe("parseGateConfig and checkPhase: phase", () => {
  const config = (...checks: object[]) => ({ schema: 1, checks });

  it("accepts static and exec on run checks; an undeclared check is exec, a built-in static", () => {
    const input = config(
      { ...lint, phase: "static" },
      { ...test, phase: "exec" },
      { id: "undeclared", run: "true" },
      { id: "feature-map", use: "aletha/map-lint" },
    );
    const parsed = parseGateConfig(input);
    expect(parsed).toEqual(input);
    expect(parsed.checks.map(checkPhase)).toEqual(["static", "exec", "exec", "static"]);
    expect(GATE_PHASES).toEqual(["static", "exec"]);
  });

  it("refuses any other phase value at its key path, listing the valid ones", () => {
    for (const phase of ["later", "Static", "", null, 1]) {
      expect(issuesOf(config({ ...lint, phase }))).toEqual([
        "checks.0.phase: must be one of static, exec",
      ]);
    }
    expect(isGatePhase("static")).toBe(true);
    expect(isGatePhase("toString")).toBe(false);
  });

  it("refuses a phase on a built-in, also the phase it has anyway", () => {
    for (const phase of ["static", "exec"]) {
      expect(issuesOf(config({ id: "feature-map", use: "aletha/map-lint", phase }))).toEqual([
        "checks.0.phase: not allowed with use; a built-in is static",
      ]);
    }
  });
});

describe("planCheck for --changed", () => {
  const docs = parseGateConfig({
    schema: 1,
    checks: [
      { id: "docs", run: "lint .", files: ["**/*.md"], changed: "lint {files} && x {files}" },
    ],
  }).checks[0];
  if (docs === undefined) throw new Error("fixture check missing");

  it("runs run without --changed or without files, and when files match but changed is absent", () => {
    expect(planCheck(docs)).toEqual({ command: "lint ." });
    expect(planCheck(lint, { changedFiles: ["a.md"] })).toEqual({ command: "pnpm lint" });
    const noChanged = { id: "docs", run: "lint .", files: ["**/*.md"] };
    expect(planCheck(noChanged, { changedFiles: ["a.md"] })).toEqual({ command: "lint ." });
  });

  it("skips a check whose globs match no changed file, matching case-sensitively", () => {
    expect(planCheck(docs, { changedFiles: [] })).toEqual({ skip: "no changed files" });
    expect(planCheck(docs, { changedFiles: ["a.ts", "README.MD"] })).toEqual({
      skip: "no changed files",
    });
  });

  it("hands the matching changed files sorted and shell-quoted to every {files}", () => {
    const files = ["z.md", "src/a.ts", "it's here.md", "-rf.md", "$' $& odd.md", "docs/b.md"];
    const words = `'$'\\'' $& odd.md' './-rf.md' 'docs/b.md' 'it'\\''s here.md' 'z.md'`;
    expect(planCheck(docs, { changedFiles: files })).toEqual({
      command: `lint ${words} && x ${words}`,
    });
  });

  it("falls back to run when the changed command would pass 64 KiB (Linux E2BIG)", () => {
    const many = Array.from({ length: 2000 }, (_, i) => `docs/long-directory/file-${String(i)}.md`);
    expect(planCheck(docs, { changedFiles: many })).toEqual({ command: "lint ." });
    expect(planCheck(docs, { changedFiles: many.slice(0, 2) })).toEqual({
      command:
        "lint 'docs/long-directory/file-0.md' 'docs/long-directory/file-1.md' && x 'docs/long-directory/file-0.md' 'docs/long-directory/file-1.md'",
    });
  });
});

describe("parseGateConfig and planCheck: edit", () => {
  const config = (check: Record<string, unknown>) => ({ schema: 1, checks: [check] });
  const [docs, all] = parseGateConfig({
    schema: 1,
    checks: [
      { id: "docs", run: "lint .", files: ["**/*.md"], edit: "lint {files} && x {files}" },
      { id: "all", run: "fmt .", edit: "fmt {files}" },
    ],
  }).checks;
  if (docs === undefined || all === undefined) throw new Error("fixture checks missing");

  it("edit: accepts it on a run check with or without files, and keeps it", () => {
    expect(docs).toMatchObject({ edit: "lint {files} && x {files}", files: ["**/*.md"] });
    expect(all).toMatchObject({ edit: "fmt {files}" });
    expect(all).not.toHaveProperty("files", expect.anything());
  });

  it("edit: refuses it without {files}, blank, with a NUL byte or not a string, at its key path", () => {
    expect(issuesOf(config({ ...lint, edit: "lint ." }))).toEqual([
      "checks.0.edit: must contain the placeholder {files}",
    ]);
    expect(issuesOf(config({ ...lint, edit: " " }))).toContain("checks.0.edit: must not be blank");
    expect(issuesOf(config({ ...lint, edit: "x {files}\0" }))).toContain(
      "checks.0.edit: must not contain a NUL byte",
    );
    expect(issuesOf(config({ ...lint, edit: 1 }))[0]).toMatch(/^checks\.0\.edit: /);
  });

  it("edit: refuses it on a built-in check (use)", () => {
    expect(issuesOf(config({ id: "map", use: "aletha/map-lint", edit: "x {files}" }))).toEqual([
      "checks.0.edit: not allowed with use; a built-in check has no edit command",
    ]);
  });

  it("edit: hands the edited files its globs match, sorted and shell-quoted, to every {files}", () => {
    const edited = ["z.md", "src/a.ts", "it's here.md", "-rf.md", "docs/b.md"];
    const words = `'./-rf.md' 'docs/b.md' 'it'\\''s here.md' 'z.md'`;
    expect(planCheck(docs, { editedFiles: edited })).toEqual({
      command: `lint ${words} && x ${words}`,
    });
    expect(planCheck(all, { editedFiles: ["src/a.ts", "README.md"] })).toEqual({
      command: "fmt 'README.md' 'src/a.ts'",
    });
  });

  it("edit: skips a check without matching edited files, without edit, and over 64 KiB", () => {
    expect(planCheck(docs, { editedFiles: ["src/a.ts"] })).toEqual({ skip: "no edited files" });
    expect(planCheck(all, { editedFiles: [] })).toEqual({ skip: "no edited files" });
    expect(planCheck(lint, { editedFiles: ["a.md"] })).toEqual({ skip: "no edit command" });
    const builtin = { id: "map", use: "aletha/map-lint" as const };
    expect(planCheck(builtin, { editedFiles: ["a.md"], cli: ["node"] })).toEqual({
      skip: "no edit command",
    });
    const many = Array.from({ length: 2000 }, (_, i) => `docs/long-directory/file-${String(i)}.md`);
    expect(planCheck(docs, { editedFiles: many })).toEqual({ skip: "edited files too long" });
  });

  it("edit: changes nothing about run and --changed", () => {
    expect(planCheck(docs)).toEqual({ command: "lint ." });
    expect(planCheck(docs, { changedFiles: ["a.md"] })).toEqual({ command: "lint ." });
  });
});

describe("parseGateConfig: built-in checks (use)", () => {
  const mapLint = { id: "feature-map", use: "aletha/map-lint" };
  const mapDrift = { id: "map-drift", use: "aletha/map-drift" };
  const config = (...checks: object[]) => ({ schema: 1, checks });

  it("accepts both built-ins with their options and a fix, next to run checks", () => {
    const input = config(
      { ...mapLint, dir: "docs/features", fix: "own fix" },
      { ...mapDrift, base: "refs/remotes/origin/develop" },
      lint,
    );
    expect(parseGateConfig(input)).toEqual(input);
  });

  it("refuses run and use together, and neither, at their key paths", () => {
    expect(issuesOf(config({ ...mapLint, run: "true" }))).toEqual([
      "checks.0.use: not allowed together with run",
    ]);
    expect(issuesOf(config(lint, { id: "nothing" }))).toEqual([
      "checks.1.run: required unless use names a built-in check",
    ]);
  });

  it("refuses an unknown use, listing the known built-ins", () => {
    expect(issuesOf(config({ id: "x", use: "aletha/nope" }))).toEqual([
      'checks.0.use: unknown built-in check "aletha/nope"; known: aletha/codeowners, aletha/corrections, aletha/delos-receipt, aletha/evidence, aletha/map-drift, aletha/map-lint, aletha/skills',
    ]);
    expect(issuesOf(config({ id: "x", use: "toString" }))[0]).toMatch(/^checks\.0\.use: unknown/);
  });

  it("refuses dir and base on a check of another built-in or a run check", () => {
    expect(issuesOf(config({ ...mapDrift, dir: "docs" }))).toEqual([
      "checks.0.dir: only with use aletha/map-lint",
    ]);
    expect(issuesOf(config({ ...mapLint, base: "main" }))).toEqual([
      "checks.0.base: only with use aletha/map-drift",
    ]);
    expect(issuesOf(config({ ...lint, dir: "docs", base: "main" }))).toEqual([
      "checks.0.dir: only with use aletha/map-lint",
      "checks.0.base: only with use aletha/map-drift",
    ]);
  });

  it("refuses files and changed with use", () => {
    const message = "not allowed with use; a built-in check runs in full under --changed";
    expect(issuesOf(config({ ...mapLint, files: ["**/*.md"], changed: "x {files}" }))).toEqual([
      `checks.0.files: ${message}`,
      `checks.0.changed: ${message}`,
    ]);
  });

  it("refuses an option that is blank or reads as a flag", () => {
    expect(issuesOf(config({ ...mapDrift, base: "--all" }))).toEqual([
      "checks.0.base: must not start with -",
    ]);
    expect(issuesOf(config({ ...mapLint, dir: " " }))).toEqual(["checks.0.dir: must not be blank"]);
  });
});

describe("planCheck: built-in checks", () => {
  const [mapLint, mapDrift, lintIn, driftFrom] = parseGateConfig({
    schema: 1,
    checks: [
      { id: "feature-map", use: "aletha/map-lint" },
      { id: "map-drift", use: "aletha/map-drift" },
      { id: "docs-map", use: "aletha/map-lint", dir: "it's/features", fix: "own fix" },
      { id: "develop-drift", use: "aletha/map-drift", base: "refs/remotes/origin/develop" },
    ],
  }).checks;
  if (!mapLint || !mapDrift || !lintIn || !driftFrom) throw new Error("fixture checks missing");
  const cli = ["/opt/node js/bin/node", "/repo/packages/cli/src/bin.ts"];
  const prefix = "'/opt/node js/bin/node' '/repo/packages/cli/src/bin.ts'";

  it("runs map lint with the running CLI, the dir quoted, the Stage 0 fix unless its own", () => {
    expect(planCheck(mapLint, { cli })).toMatchObject({
      command: `${prefix} 'map' 'lint'`,
      fix: expect.stringMatching(/^repair what each finding names/) as unknown,
    });
    expect(planCheck(lintIn, { cli })).toMatchObject({
      command: `${prefix} 'map' 'lint' 'it'\\''s/features'`,
      fix: "own fix",
    });
  });

  it("takes the drift base from --base, else the check, else refs/remotes/origin/main", () => {
    expect(planCheck(mapDrift, { cli })).toMatchObject({
      command: `${prefix} 'map' 'drift' '--base' 'refs/remotes/origin/main'`,
    });
    expect(planCheck(driftFrom, { cli })).toMatchObject({
      command: `${prefix} 'map' 'drift' '--base' 'refs/remotes/origin/develop'`,
    });
    expect(planCheck(driftFrom, { cli, base: "v1" })).toMatchObject({
      command: `${prefix} 'map' 'drift' '--base' 'v1'`,
    });
    expect(DEFAULT_BASE).toBe("refs/remotes/origin/main");
  });

  it("takes the policy base (defaultBase) only behind --base and the check's base", () => {
    const defaultBase = "refs/heads/trunk";
    expect(planCheck(mapDrift, { cli, defaultBase })).toMatchObject({
      command: `${prefix} 'map' 'drift' '--base' 'refs/heads/trunk'`,
    });
    expect(planCheck(driftFrom, { cli, defaultBase })).toMatchObject({
      command: `${prefix} 'map' 'drift' '--base' 'refs/remotes/origin/develop'`,
    });
    expect(planCheck(mapDrift, { cli, base: "v1", defaultBase })).toMatchObject({
      command: `${prefix} 'map' 'drift' '--base' 'v1'`,
    });
  });

  it("runs a built-in in full under --changed, even when nothing changed", () => {
    expect(planCheck(mapLint, { cli, changedFiles: [] })).toEqual(planCheck(mapLint, { cli }));
    expect(planCheck(mapDrift, { cli, changedFiles: ["a.md"] })).toEqual(
      planCheck(mapDrift, { cli }),
    );
  });

  it("expects each built-in's result line and names it when missing", () => {
    const lintPlan = planCheck(mapLint, { cli });
    const driftPlan = planCheck(mapDrift, { cli });
    if (!("expect" in lintPlan) || !("expect" in driftPlan)) throw new Error("no result line");
    expect(lintPlan.expect.line.test("x\nmap lint ok: 12 file(s)\n")).toBe(true);
    expect(lintPlan.expect.line.test("map lint ok: 0 file(s)")).toBe(false);
    expect(lintPlan.expect.missing).toBe(
      "aletha map lint exited 0 without its result line (^map lint ok: [1-9]\\d* file\\(s\\)$)",
    );
    expect(driftPlan.expect.line.test("map drift ok: 3 map file(s), 0 changed file(s)")).toBe(true);
    expect(driftPlan.expect.line.test("map drift ok: 0 map file(s), 0 changed file(s)")).toBe(
      false,
    );
    expect(driftPlan.expect.missing).toMatch(/^aletha map drift exited 0 without its result/);
  });

  it("needs the running CLI's command line", () => {
    expect(() => planCheck(mapLint)).toThrow(
      "planCheck: built-in check feature-map needs context.cli",
    );
  });
});

describe("planCheck: built-ins corrections, skills and codeowners", () => {
  const checks = parseGateConfig({
    schema: 1,
    checks: [
      { id: "corrections", use: "aletha/corrections" },
      { id: "skills", use: "aletha/skills" },
      { id: "codeowners", use: "aletha/codeowners" },
      {
        id: "owned",
        use: "aletha/codeowners",
        fix: "node tools/gate/checks/codeowners.mjs --write",
      },
    ],
  }).checks;
  const cli = ["/usr/bin/node", "/judge/tools/vendor/aletha.mjs"];
  const prefix = "'/usr/bin/node' '/judge/tools/vendor/aletha.mjs'";
  const plans = checks.map((check) => {
    const plan = planCheck(check, { cli, changedFiles: [] });
    if (!("expect" in plan)) throw new Error("no result line");
    return { ...plan, expect: plan.expect };
  });
  const [corrections, skills, codeowners, owned] = plans;
  if (!corrections || !skills || !codeowners || !owned) throw new Error("fixture checks missing");

  it("each runs its command with the running CLI, in full under --changed", () => {
    expect(plans.map(({ command }) => command)).toEqual([
      `${prefix} 'correct' 'check' '--file' '.aletha/corrections.jsonl'`,
      `${prefix} 'skills' 'lint' '--root' '.'`,
      `${prefix} 'gate' 'codeowners' '--check' '.github/CODEOWNERS'`,
      `${prefix} 'gate' 'codeowners' '--check' '.github/CODEOWNERS'`,
    ]);
  });

  it("each fixes with Stage 0's text, codeowners with the product's command, unless its own", () => {
    expect(plans.map(({ fix }) => fix)).toEqual([
      "line format: see the `correct` skill",
      "correct the SKILL.md frontmatter",
      "aletha gate codeowners --policy .aletha/policy.json > .github/CODEOWNERS",
      "node tools/gate/checks/codeowners.mjs --write",
    ]);
  });

  it("each is green only with its result line, and names it when missing", () => {
    expect(corrections.expect.line.test("x\ncorrections ok: 0 line(s)\n")).toBe(true);
    expect(corrections.expect.line.test("corrections ok: some line(s)")).toBe(false);
    expect(skills.expect.line.test("skills ok: 5 skill(s)")).toBe(true);
    expect(skills.expect.line.test("skills lint: 1 finding(s) in 5 skill(s)")).toBe(false);
    expect(codeowners.expect.line.test("codeowners ok: .github/CODEOWNERS\n")).toBe(true);
    expect(codeowners.expect.line.test("codeowners ok: CODEOWNERS")).toBe(false);
    expect(plans.map(({ expect: { missing } }) => missing)).toEqual([
      "aletha correct check exited 0 without its result line (^corrections ok: [0-9]+ line\\(s\\)$)",
      "aletha skills lint exited 0 without its result line (^skills ok: )",
      "aletha gate codeowners exited 0 without its result line (^codeowners ok: \\.github\\/CODEOWNERS$)",
      "aletha gate codeowners exited 0 without its result line (^codeowners ok: \\.github\\/CODEOWNERS$)",
    ]);
  });

  it("omits the command's own count and fix lines, nothing else", () => {
    expect(corrections.expect.omit).toBeUndefined();
    expect(skills.expect.omit?.test("skills lint: 2 finding(s) in 5 skill(s)")).toBe(true);
    expect(skills.expect.omit?.test("skills lint: cannot read .agents/skills: not a folder")).toBe(
      false,
    );
    const fixLine =
      "  fix: aletha gate codeowners --policy .aletha/policy.json > .github/CODEOWNERS";
    expect(codeowners.expect.omit?.test(fixLine)).toBe(true);
    expect(codeowners.expect.omit?.test('  found:    "  fix: aletha gate codeowners x"')).toBe(
      false,
    );
  });
});

describe("planCheck: built-ins under a state root apart from the judged tree", () => {
  const checks = parseGateConfig({
    schema: 1,
    checks: [
      { id: "feature-map", use: "aletha/map-lint" },
      { id: "docs-map", use: "aletha/map-lint", dir: "docs/features" },
      { id: "corrections", use: "aletha/corrections" },
      { id: "skills", use: "aletha/skills" },
      { id: "map-drift", use: "aletha/map-drift" },
      { id: "codeowners", use: "aletha/codeowners" },
      { id: "evidence", use: "aletha/evidence" },
    ],
  }).checks;
  const cli = ["/usr/bin/node", "/cli.ts"];
  const prefix = "'/usr/bin/node' '/cli.ts'";
  const commands = (stateRoot?: string) =>
    checks.map((check) => {
      const plan = planCheck(check, { cli, stateRoot });
      if (!("command" in plan)) throw new Error("no command");
      return plan.command;
    });

  it("state root: map lint, corrections and skills read the local folder; the others do not", () => {
    const folder = "/home/u/.aletha/app-1a2b3c4d";
    expect(commands(folder)).toEqual([
      `${prefix} 'map' 'lint' '--root' '${folder}'`,
      `${prefix} 'map' 'lint' '--root' '${folder}' 'docs/features'`,
      `${prefix} 'correct' 'check' '--file' '${folder}/.aletha/corrections.jsonl'`,
      `${prefix} 'skills' 'lint'`,
      `${prefix} 'map' 'drift' '--base' 'refs/remotes/origin/main'`,
      `${prefix} 'gate' 'codeowners' '--check' '.github/CODEOWNERS'`,
      `${prefix} 'evidence' 'check'`,
    ]);
  });

  it("state root absent: every built-in's command line is the tracked setup's, unchanged", () => {
    expect(commands()).toEqual([
      `${prefix} 'map' 'lint'`,
      `${prefix} 'map' 'lint' 'docs/features'`,
      `${prefix} 'correct' 'check' '--file' '.aletha/corrections.jsonl'`,
      `${prefix} 'skills' 'lint' '--root' '.'`,
      `${prefix} 'map' 'drift' '--base' 'refs/remotes/origin/main'`,
      `${prefix} 'gate' 'codeowners' '--check' '.github/CODEOWNERS'`,
      `${prefix} 'evidence' 'check'`,
    ]);
  });
});

describe("planCheck: built-in aletha/evidence", () => {
  const [check, owned] = parseGateConfig({
    schema: 1,
    checks: [
      { id: "evidence", use: "aletha/evidence" },
      { id: "owned", use: "aletha/evidence", fix: "node tools/evidence.mjs rerun" },
    ],
  }).checks;
  if (!check || !owned) throw new Error("fixture checks missing");
  const cli = ["/usr/bin/node", "/judge/tools/vendor/aletha.mjs"];

  it("aletha/evidence runs evidence check with the running CLI, in the static phase", () => {
    expect(checkPhase(check)).toBe("static");
    const plan = planCheck(check, { cli, changedFiles: [] });
    if (!("expect" in plan)) throw new Error("no result line");
    expect(plan.command).toBe(
      "'/usr/bin/node' '/judge/tools/vendor/aletha.mjs' 'evidence' 'check'",
    );
    expect(plan.fix).toBe(
      'aletha evidence run <P-id> "<claim>" -- <command>, or aletha evidence rerun',
    );
    expect(plan.expect.missing).toBe(
      "aletha evidence check exited 0 without its result line (^evidence ok: )",
    );
    expect(plan.expect.omit).toBeUndefined();
  });

  it("aletha/evidence is green only with a line that starts with evidence ok", () => {
    const plan = planCheck(check, { cli });
    if (!("expect" in plan)) throw new Error("no result line");
    const { line } = plan.expect;
    expect(line.test("evidence ok: 3 run(s) of #7\n")).toBe(true);
    expect(line.test('note\nevidence ok: branch "main" is not agent/<N>-…')).toBe(true);
    expect(line.test("evidence ok: inside an evidence run")).toBe(true);
    expect(line.test("the evidence ok: 3")).toBe(false);
    expect(line.test(".aletha/evidence/7/evidence.json is missing")).toBe(false);
  });

  it("aletha/evidence: a row's own fix replaces the built-in's", () => {
    expect(planCheck(owned, { cli })).toMatchObject({ fix: "node tools/evidence.mjs rerun" });
  });

  it("aletha/evidence takes the group evidence, the result it is made for", () => {
    const [grouped] = parseGateConfig({
      schema: 1,
      checks: [{ id: "evidence", use: "aletha/evidence", group: "evidence" }],
    }).checks;
    expect(grouped).toMatchObject({ use: "aletha/evidence", group: "evidence" });
  });
});

describe("aletha/delos-receipt", () => {
  const delos = { id: "delos", use: "aletha/delos-receipt" };
  const config = (...checks: object[]) => ({ schema: 1, checks });
  const cli = ["/usr/bin/node", "/judge/tools/vendor/aletha.mjs"];

  /** The plan of the one check of `config(check)`, with its result line. */
  function planOf(check: object) {
    const [parsed] = parseGateConfig(config(check)).checks;
    if (!parsed) throw new Error("fixture check missing");
    const plan = planCheck(parsed, { cli, changedFiles: [] });
    if (!("expect" in plan)) throw new Error("no result line");
    const result = plan.expect;
    return { parsed, plan, result };
  }

  it("aletha/delos-receipt takes minIsolation at each of the five levels and passes it on", () => {
    for (const level of ["none", "process", "container", "gvisor", "microvm"]) {
      const { parsed, plan } = planOf({ ...delos, minIsolation: level });
      expect(parsed).toEqual({ ...delos, minIsolation: level });
      expect(plan.command).toBe(
        `'/usr/bin/node' '/judge/tools/vendor/aletha.mjs' 'receipt' 'check' '--min-isolation' '${level}'`,
      );
    }
  });

  it("aletha/delos-receipt without minIsolation admits every level, in the static phase", () => {
    const { parsed, plan, result } = planOf(delos);
    expect(checkPhase(parsed)).toBe("static");
    expect(plan.command).toMatch(/ 'receipt' 'check' '--min-isolation' 'none'$/);
    expect(plan.fix).toBe(
      "follow the fix in the receipt line above; for a new receipt run delos run or MCP verify_run, then commit .delos/receipts/<N>.*",
    );
    expect(result.missing).toBe(
      "aletha receipt check exited 0 without its result line (^receipt ok: )",
    );
  });

  it("aletha/delos-receipt is green only with a line that starts with receipt ok", () => {
    const { line } = planOf(delos).result;
    expect(line.test('receipt ok: branch "main" is not agent/<N>-…')).toBe(true);
    expect(line.test("note\nreceipt ok: inside an evidence run")).toBe(true);
    expect(line.test("receipt receipt-missing: .delos/receipts/7.json is missing")).toBe(false);
    expect(line.test("the receipt ok: x")).toBe(false);
  });

  it("aletha/delos-receipt refuses a level outside the five", () => {
    expect(issuesOf(config({ ...delos, minIsolation: "vm" }))).toEqual([
      "checks.0.minIsolation: must be one of none, process, container, gvisor, microvm",
    ]);
  });

  it("aletha/delos-receipt alone takes minIsolation: refused on another built-in and a run check", () => {
    const message = "only with use aletha/delos-receipt";
    expect(
      issuesOf(config({ id: "evidence", use: "aletha/evidence", minIsolation: "container" })),
    ).toEqual([`checks.0.minIsolation: ${message}`]);
    expect(issuesOf(config({ ...lint, minIsolation: "none" }))).toEqual([
      `checks.0.minIsolation: ${message}`,
    ]);
  });
});
