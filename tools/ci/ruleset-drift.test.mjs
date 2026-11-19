import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXPECTED_RULESET_FILE } from "../lib/ruleset.mjs";
import { ROOT } from "../lib/sh.mjs";
import { driftReport, liveArg } from "./ruleset-drift.mjs";

const CLI = join(ROOT, "tools", "ci", "ruleset-drift.mjs");
const FIXTURE = join(ROOT, "tools", "fixtures", "ruleset-live-main.json");
const expectedText = readFileSync(join(ROOT, EXPECTED_RULESET_FILE), "utf8");
const liveText = readFileSync(FIXTURE, "utf8");

function cli(args, input) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, input, encoding: "utf8" });
}

describe("driftReport", () => {
  it("ends in the result line when the live rules hold the expected ruleset", () => {
    expect(driftReport(expectedText, liveText)).toEqual({
      code: 0,
      lines: [
        "bypass actors: not checked (only a token with write access to the ruleset sees them)",
        "ruleset ok: 5 rules",
      ],
    });
  });

  it("names every problem and exits 1", () => {
    const rules = JSON.parse(liveText).filter((rule) => rule.type !== "deletion");
    const report = driftReport(expectedText, JSON.stringify(rules));
    expect(report).toEqual({
      code: 1,
      lines: ["ruleset on main differs from .github/ruleset-main.json:", "  deletion: missing"],
    });
  });

  it("fails closed on input it does not recognise", () => {
    for (const [expected, live, message] of [
      [expectedText, "", "the live rules are not JSON"],
      [expectedText, '{"message":"Not Found"}', "expected a JSON array of rules, got object"],
      ["{}", liveText, `${EXPECTED_RULESET_FILE}: "schema" must be 1`],
      ["nope", liveText, `${EXPECTED_RULESET_FILE} is not JSON`],
    ]) {
      const report = driftReport(expected, live);
      expect(report.code).toBe(1);
      expect(report.lines.join("\n")).toContain(message);
      expect(report.lines.join("\n")).not.toContain("ruleset ok");
    }
  });

  it("accepts only --live <file|->", () => {
    expect(liveArg(["--live", "-"])).toBe("-");
    expect(liveArg(["--live", "x.json"])).toBe("x.json");
    for (const args of [[], ["--live"], ["--live", ""], ["x.json"], ["--live", "a", "b"]]) {
      expect(liveArg(args)).toBeNull();
    }
  });
});

describe("ruleset-drift CLI", () => {
  it("reads a file or stdin", () => {
    const fromFile = cli(["--live", FIXTURE]);
    expect(fromFile.status).toBe(0);
    expect(fromFile.stdout).toMatch(/^ruleset ok: 5 rules\n$/m);
    const fromStdin = cli(["--live", "-"], "[]");
    expect(fromStdin.status).toBe(1);
    expect(fromStdin.stdout).toContain("  required_status_checks: missing");
  });

  it("exits 1 with usage on bad arguments and with a message on an unreadable file", () => {
    const usage = cli([]);
    expect(usage.status).toBe(1);
    expect(usage.stderr).toContain("usage: node tools/ci/ruleset-drift.mjs --live <file|->");
    const missing = cli(["--live", join(ROOT, "tools", "fixtures", "no-such-file.json")]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("ruleset drift: ENOENT");
  });
});
