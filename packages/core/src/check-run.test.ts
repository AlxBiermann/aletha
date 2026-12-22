import { describe, expect, it } from "vitest";
import { buildGateResult, checkRunRequests, parseGateConfig } from "./index.ts";
import type { CheckOutcome, GateResult } from "./index.ts";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const CONFIG = { path: ".aletha/gate.json", sha256: "ab".repeat(32) };
const SUMMARY_MAX = 65535;
const CUT_NOTE =
  "Cut here: the summary of a check run holds at most 65535 bytes. The log of the job that ran the gate has the whole report.";

const bytes = (text: string): number => new TextEncoder().encode(text).length;
const pass = (id: string): CheckOutcome => ({ id, status: "pass", seconds: 0.5 });
const fail = (id: string, lines: string[]): CheckOutcome => ({
  id,
  status: "fail",
  seconds: 1,
  lines,
});

/** A results file of a config whose checks are `ids` of `group`, with the run's `outcomes`. */
function result(
  group: "guardrails" | "evidence",
  ids: readonly string[],
  outcomes: readonly CheckOutcome[],
): GateResult {
  const checks = parseGateConfig({
    schema: 1,
    checks: ids.map((id) => ({ id, run: "true", phase: "static", group })),
  }).checks;
  return buildGateResult({ head: HEAD, config: CONFIG, checks, outcomes });
}

/** `lint` and `ratchet` in guardrails, `proofs` (red) in evidence, none in feature-map. */
const RED: GateResult = buildGateResult({
  head: HEAD,
  config: CONFIG,
  checks: parseGateConfig({
    schema: 1,
    checks: [
      { id: "format", run: "true", phase: "static" },
      { id: "lint", run: "true", phase: "static", group: "guardrails" },
      { id: "ratchet", run: "true", phase: "static", group: "guardrails" },
      { id: "proofs", run: "true", phase: "static", group: "evidence" },
    ],
  }).checks,
  outcomes: [
    pass("format"),
    pass("lint"),
    pass("ratchet"),
    fail("proofs", ["P1: stale", "fix: run the proofs again"]),
  ],
});

/** The request of `group` for `file`. */
function requestOf(file: GateResult, group: string) {
  const found = checkRunRequests(file, HEAD).find((request) => request.name === `aletha/${group}`);
  if (found === undefined) throw new Error(`no request for ${group}`);
  return found;
}

describe("checkRunRequests", () => {
  it("builds one completed check run per group, in order, for the given commit", () => {
    expect(checkRunRequests(RED, HEAD)).toEqual([
      {
        name: "aletha/guardrails",
        head_sha: HEAD,
        status: "completed",
        conclusion: "success",
        output: { title: "2 checks passed", summary: "- `lint`: passed\n- `ratchet`: passed" },
      },
      {
        name: "aletha/evidence",
        head_sha: HEAD,
        status: "completed",
        conclusion: "failure",
        output: {
          title: "1 of 1 check failed: proofs",
          summary:
            "- `proofs`: failed\n\n`proofs` reported:\n\n```text\nP1: stale\nfix: run the proofs again\n```",
        },
      },
      {
        name: "aletha/feature-map",
        head_sha: HEAD,
        status: "completed",
        conclusion: "failure",
        output: {
          title: "no check in group feature-map",
          summary: [
            "The default branch's gate config has no check in the group `feature-map`: nothing was judged, so this check run fails.",
            "",
            'Under `checks` of `.aletha/gate.json`, add `"group": "feature-map"` to the rows `feature-map` and `map-drift`.',
            "",
            "The pull request that adds it is still judged by the default branch's config: merge that one past this check run.",
          ].join("\n"),
        },
      },
    ]);
  });

  it("names the red check among those that passed", () => {
    const file = result("guardrails", ["lint", "ratchet"], [pass("lint"), fail("ratchet", [])]);
    const { conclusion, output } = requestOf(file, "guardrails");
    expect([conclusion, output.title]).toEqual(["failure", "1 of 2 checks failed: ratchet"]);
    expect(output.summary).toBe("- `lint`: passed\n- `ratchet`: failed");
  });

  it("names a check the run did not select as not run and a skipped one as skipped", () => {
    const skipped: CheckOutcome = { id: "ratchet", status: "skip", seconds: 0, reason: "why" };
    const file = result("guardrails", ["lint", "ratchet", "size"], [pass("lint"), skipped]);
    const { conclusion, output } = requestOf(file, "guardrails");
    expect(conclusion).toBe("failure");
    expect(output.title).toBe("2 of 3 checks failed: ratchet (skipped), size (not run)");
    expect(output.summary).toBe("- `lint`: passed\n- `ratchet`: skipped\n- `size`: not run");
  });

  it("takes neither the name nor the conclusion from the file's group entries", () => {
    const forged = structuredClone(RED);
    for (const entry of forged.groups) {
      entry.name = "ci/required-by-the-ruleset";
      entry.conclusion = "success";
    }
    expect(
      checkRunRequests(forged, HEAD).map(({ name, conclusion }) => [name, conclusion]),
    ).toEqual([
      ["aletha/guardrails", "success"],
      ["aletha/evidence", "failure"],
      ["aletha/feature-map", "failure"],
    ]);
  });

  it("keeps a red check's lines inside the code fence, whatever they hold", () => {
    const lines = [
      "```",
      "   ````` ",
      "[x](https://elsewhere.invalid) <img src=x> @octocat",
      "two\nlines\r\u001b[31m and\u0000 a \u202eflip\u2028",
      `lone \ud800 surrogate, pair \u{1f600}`,
    ];
    const { summary } = requestOf(
      result("evidence", ["proofs"], [fail("proofs", lines)]),
      "evidence",
    ).output;
    expect(summary.split("\n")).toEqual([
      "- `proofs`: failed",
      "",
      "`proofs` reported:",
      "",
      "```text",
      "'''",
      "   ''''' ",
      "[x](https://elsewhere.invalid) <img src=x> @octocat",
      "two lines  [31m and  a  flip ",
      `lone   surrogate, pair \u{1f600}`,
      "```",
    ]);
  });

  it("cuts a long report line and a long id", () => {
    const id = `a${"-b".repeat(200)}`;
    const pair = `${"y".repeat(398)}\u{1f600}zz`;
    const file = result("evidence", [id], [fail(id, ["x".repeat(1000), pair])]);
    const { title, summary } = requestOf(file, "evidence").output;
    const shown = `${id.slice(0, 79)}…`;
    expect(title).toBe(`1 of 1 check failed: ${shown}`);
    expect(summary.split("\n")).toEqual([
      `- \`${shown}\`: failed`,
      "",
      `\`${shown}\` reported:`,
      "",
      "```text",
      `${"x".repeat(399)}…`,
      // The pair would be cut in half at 399 characters: it is dropped whole.
      `${"y".repeat(398)}…`,
      "```",
    ]);
  });

  it("keeps the title to one line of at most 200 characters", () => {
    const ids = Array.from({ length: 40 }, (_, index) => `check-number-${String(index)}`);
    const { title } = requestOf(result("guardrails", ids, []), "guardrails").output;
    expect(title).toHaveLength(200);
    expect(title.startsWith("40 of 40 checks failed: check-number-0 (not run), ")).toBe(true);
    expect(title.endsWith("…")).toBe(true);
  });

  it("cuts a summary above 65535 bytes inside the fence, closes the fence and says so", () => {
    // Three bytes per character: the limit is kept in bytes, not only in characters.
    const lines = Array.from({ length: 400 }, (_, index) => `${String(index)} ${"€".repeat(300)}`);
    const { summary } = requestOf(
      result("evidence", ["proofs"], [fail("proofs", lines)]),
      "evidence",
    ).output;
    expect(bytes(summary)).toBeLessThanOrEqual(SUMMARY_MAX);
    expect(bytes(summary)).toBeGreaterThan(SUMMARY_MAX - 1000);
    expect(summary.endsWith(`\n\`\`\`\n\n${CUT_NOTE}`)).toBe(true);
    expect(summary.split("\n").filter((line) => line.startsWith("```"))).toEqual([
      "```text",
      "```",
    ]);
    expect(summary).toContain("\n70 €");
    expect(summary).not.toContain("\n399 €");
  });

  it("cuts a summary above 65535 bytes outside a fence without adding one", () => {
    const ids = Array.from({ length: 4000 }, (_, index) => `check-number-${String(index)}`);
    const { summary } = requestOf(result("guardrails", ids, ids.map(pass)), "guardrails").output;
    expect(bytes(summary)).toBeLessThanOrEqual(SUMMARY_MAX);
    expect(summary.endsWith(`: passed\n\n${CUT_NOTE}`)).toBe(true);
    expect(summary).not.toContain("```");
  });

  it("sends a summary of exactly the limit whole and cuts one byte more", () => {
    const full = Array.from({ length: 163 }, () => "z".repeat(400));
    const summaryOf = (last: string): string =>
      requestOf(result("evidence", ["p"], [fail("p", [...full, last])]), "evidence").output.summary;
    const room = SUMMARY_MAX - bytes(summaryOf(""));
    const exact = summaryOf("z".repeat(room));
    expect(bytes(exact)).toBe(SUMMARY_MAX);
    expect(exact).not.toContain(CUT_NOTE);
    const over = summaryOf("z".repeat(room + 1));
    expect(bytes(over)).toBeLessThan(SUMMARY_MAX);
    expect(over.endsWith(`\n\`\`\`\n\n${CUT_NOTE}`)).toBe(true);
  });
});
