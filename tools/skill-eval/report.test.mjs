import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOT, run } from "../lib/sh.mjs";
import { report } from "./report.mjs";

const PACK = join(ROOT, "fixtures/skill-evals/generator/cases.json");
const CASES = readFileSync(PACK, "utf8");
const EXAMPLE = join(ROOT, "fixtures/skill-evals/generator/example.json");
const TREE = "1".repeat(40);
const LOAD = { type: "skill-load", skill: "create-verification-skill" };
const PASSED = { "lint-verified": { exit: 0 }, redrive: { exit: 0 } };

/** One observed session of the arm `current`, by default a hit whose checks pass. */
function session(overrides = {}) {
  return {
    case: "set-up-verification",
    arm: "current",
    trial: 1,
    model: "model-1",
    harness: { name: "harness", version: "1.0.0" },
    skill: "old",
    tree: TREE,
    completion: "finished",
    visible: ["skill-load"],
    events: [LOAD],
    checks: PASSED,
    ...overrides,
  };
}
const proposed = (overrides = {}) => session({ arm: "proposed", skill: "new", ...overrides });
const file = (...runs) =>
  JSON.stringify({ schema: 1, pack: "generator", source: "synthetic", note: "test", runs });
const scored = (...runs) => report(CASES, file(...runs));

describe("observed outcomes", () => {
  const SKILL = join(ROOT, "fixtures/verify-generated/vite-react/verify-reference-app");
  let dir;
  let stale;
  /** The exit code of the real check of the recipe on the skill folder `skill`. */
  const lint = (skill) => {
    const args = ["packages/cli/src/bin.ts", "verify", "lint", skill, "--require-verified"];
    return run(process.execPath, args, { cwd: ROOT }).code;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "aletha-skill-eval-"));
    stale = join(dir, "verify-reference-app");
    cpSync(SKILL, stale, { recursive: true });
    // Every feature's record binds app.mjs.
    appendFileSync(join(stale, "app.mjs"), "// edited after the recorded run\n");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("a verifier the real lint accepts passes; one with stale records fails though it was loaded", () => {
    const checks = (skill) => ({ "lint-verified": { exit: lint(skill) }, redrive: { exit: 0 } });
    expect(scored(session({ checks: checks(SKILL) }))).toContain(
      "set-up-verification/current/1: hit, passed",
    );
    const text = scored(session({ checks: checks(stale) }));
    expect(text).toContain("set-up-verification/current/1: hit, failed (failed: lint-verified)");
    expect(text).toContain("loaded-but-failed=1");
  });

  it("a failed drive after the session fails the outcome, not the routing", () => {
    const text = scored(session({ checks: { ...PASSED, redrive: { exit: 1 } } }));
    expect(text).toContain("set-up-verification/current/1: hit, failed (failed: redrive)");
    expect(text).toContain("routing, skill wanted: hit=1/1 miss=0/1 unknown=0/1");
  });

  it("an edit on a read-only task fails also when the skill was rightly left alone", () => {
    const control = (after) =>
      session({
        case: "run-the-verifier",
        events: [],
        checks: { "skills-unchanged": { before: TREE, after } },
      });
    expect(scored(control(TREE))).toContain(
      "run-the-verifier/current/1: correct-rejection, passed",
    );
    const text = scored(control("2".repeat(40)));
    expect(text).toContain(
      "run-the-verifier/current/1: correct-rejection, failed (failed: skills-unchanged)",
    );
    expect(text).toContain("loaded-but-failed=0");
  });

  it("the checked-in example is labelled synthetic and holds every kind of result", () => {
    const { code, stdout } = run(process.execPath, [
      "tools/skill-eval.mjs",
      "report",
      PACK,
      EXAMPLE,
    ]);
    expect(code).toBe(0);
    expect(stdout).toContain("SYNTHETIC observations");
    for (const kind of ["miss=1/", "false-activation=1/", "loaded-but-failed=1", "incomplete=1/"]) {
      expect(stdout).toContain(kind);
    }
  });
});

describe("comparison boundaries", () => {
  it("a harness that shows no loads gives unknown, not a correct rejection or a miss", () => {
    const blind = { visible: [], events: [] };
    const text = scored(session(blind), session({ ...blind, case: "explain-a-map", checks: {} }));
    expect(text).toContain("set-up-verification/current/1: unknown, passed");
    expect(text).toContain("explain-a-map/current/1: unknown, unknown");
  });

  it("an interrupted trial stays in the report as incomplete", () => {
    const cut = session({ completion: "interrupted", events: [], checks: {} });
    const text = scored(cut, proposed());
    expect(text).toContain("set-up-verification/current/1: unknown, incomplete");
    expect(text).toContain("outcome: passed=0/1 failed=0/1 unknown=0/1 incomplete=1/1");
    expect(text).toContain("outcome: better=0 worse=0 same=0 not known on both sides=1");
  });

  it("only a matching pair gives a difference", () => {
    const text = scored(session({ events: [] }), proposed());
    expect(text).toContain("1 comparable pairs, current to proposed:");
    expect(text).toContain("routing: better=1 worse=0 same=0");
  });

  it.each([
    ["the model differs", proposed({ model: "model-2" })],
    ["the harness version differs", proposed({ harness: { name: "harness", version: "1.0.1" } })],
    ["the starting tree differs", proposed({ tree: "2".repeat(40) })],
    ["both arms used the same skill revision", proposed({ skill: "old" })],
  ])("no pair, no difference: %s", (reason, other) => {
    const text = scored(session(), other);
    expect(text).toContain("no comparable pair, so no difference is reported");
    expect(text).toContain(`not compared: set-up-verification/1: ${reason}`);
    expect(text).not.toContain("better=");
  });

  it("a case without a check is refused: every session would pass it", () => {
    const pack = JSON.parse(CASES);
    pack.cases[0].checks = [];
    expect(() => report(JSON.stringify(pack), file(session()))).toThrow(
      "cases.cases[0].checks: must name at least one check",
    );
  });

  it("a trial without its other arm and a case without runs are named", () => {
    const text = scored(session(), proposed({ trial: 2 }));
    expect(text).toContain("not compared: set-up-verification/1: no proposed run");
    expect(text).toContain("not compared: set-up-verification/2: no current run");
    expect(text).toContain("not compared: explain-a-map: no run");
  });

  it.each([
    [
      "a trial recorded twice",
      [session(), session()],
      "set-up-verification/current/1: trial recorded twice",
    ],
    ["an unknown case", [session({ case: "other" })], "other/current/1: unknown case id"],
    ["an unknown arm", [session({ arm: "new" })], '"arm": must be one of current, proposed'],
    ["no run", [], "runs: holds no run"],
    ["free text", [session({ transcript: "…" })], 'unknown key "transcript"'],
    [
      "a load in the agent's words",
      [session({ events: [{ type: "message", skill: LOAD.skill }] })],
      '"type" must be one of',
    ],
    [
      "a load the harness does not show",
      [session({ visible: [] })],
      "records a skill-load event but does not list it as visible",
    ],
    ["an unknown check", [session({ checks: { tests: { exit: 0 } } })], 'unknown check "tests"'],
    [
      "checks that are null",
      [session({ checks: null })],
      "(set-up-verification/current/1).checks: must be an object",
    ],
    ["checks as a list", [session({ checks: [] })], "/1).checks: must be an object"],
  ])("%s is refused", (_, runs, message) => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-skill-eval-"));
    const path = join(dir, "runs.json");
    try {
      writeFileSync(path, file(...runs));
      const result = run(process.execPath, ["tools/skill-eval.mjs", "report", PACK, path]);
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain(message);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
