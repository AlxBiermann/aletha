import { describe, expect, it } from "vitest";
import {
  parseVerifyCall,
  verifyCommandLine,
  verifyExpectProblems,
  verifyOneLine,
  verifyRunSteps,
  verifyShowUrl,
  verifyVerdict,
} from "./index.ts";
import type { VerifyRunObservation } from "./index.ts";

const STEPS = verifyRunSteps("counter");

/** A drive that went through all four steps, as the runner observed it; `change` edits it. */
function observed(change: Partial<VerifyRunObservation> = {}): VerifyRunObservation {
  return {
    steps: STEPS,
    resolved: [...STEPS],
    failures: [],
    current: "stop",
    done: true,
    exit: { code: 0, signal: null },
    timedOutAfter: null,
    ...change,
  };
}

describe("verifyVerdict", () => {
  it("passes only a run with every step resolved, the end reported and exit 0", () => {
    expect(STEPS).toEqual(["doctor", "launch", "counter", "stop"]);
    expect(verifyVerdict(observed())).toEqual({ pass: true, failures: [] });
  });

  it("keeps a recorded failure although every step resolved and the process exited 0", () => {
    const failures = [{ step: "counter", message: "caught" }];
    expect(verifyVerdict(observed({ failures }))).toEqual({ pass: false, failures });
  });

  it("fails a process that ended before the end of the run, naming the step", () => {
    const run = observed({ resolved: ["doctor", "launch"], current: "counter", done: false });
    expect(verifyVerdict(run).failures).toEqual([
      {
        step: "counter",
        message:
          "the skill's process ended (exit 0) before counter finished; a skill must not end the process",
      },
    ]);
    const killed = observed({ done: false, exit: { code: null, signal: "SIGKILL" } });
    expect(verifyVerdict(killed).failures[0]?.message).toContain("(killed by SIGKILL)");
  });

  it("fails a timed-out run in the step timeout", () => {
    const run = observed({ done: false, timedOutAfter: 7 });
    expect(verifyVerdict(run).failures).toEqual([
      { step: "timeout", message: "no verdict after 7 s" },
    ]);
  });

  it("fails a non-zero exit and a step that never resolved", () => {
    expect(verifyVerdict(observed({ exit: { code: 1, signal: null } })).failures).toEqual([
      { step: "stop", message: "the skill's process ended with exit 1" },
    ]);
    expect(verifyVerdict(observed({ resolved: ["doctor", "launch", "stop"] })).failures).toEqual([
      { step: "counter", message: "counter never ran" },
    ]);
  });

  it("needs only doctor for a doctor run", () => {
    const steps = verifyRunSteps(null);
    const run = observed({ steps, resolved: ["doctor"], current: "doctor" });
    expect(verifyVerdict(run).pass).toBe(true);
  });
});

describe("parseVerifyCall and verifyExpectProblems", () => {
  it("parses a call and refuses a malformed one naming the ctx function", () => {
    const call = { kind: "trellis", args: ["drive", "web"], expect: { includes: ["x"] } };
    expect(parseVerifyCall(call)).toEqual({ ok: true, call });
    const bad = parseVerifyCall({ kind: "run", command: "node", args: "-v" });
    expect(bad.ok ? "" : bad.message).toMatch(/^ctx\.run: args: /);
    const extra = parseVerifyCall({ kind: "trellis", args: [], expect: { include: ["x"] } });
    expect(extra.ok ? "" : extra.message).toMatch(/^ctx\.trellis: expect: .*include/);
  });

  it("checks the exit code, the texts that must and must not be there", () => {
    const result = { code: 1, signal: null, out: "Count: 0\n" };
    expect(verifyExpectProblems(result, {})).toEqual(["expected exit 0, got 1"]);
    expect(
      verifyExpectProblems(result, { exit: 1, includes: ["Count: 1"], excludes: ["Count: 0"] }),
    ).toEqual([
      'expected output to contain "Count: 1"',
      'expected output not to contain "Count: 0"',
    ]);
    const killed = { code: null, signal: "SIGKILL", out: "" };
    expect(verifyExpectProblems(killed, {})).toEqual(["expected exit 0, got killed by SIGKILL"]);
  });
});

describe("transcript text", () => {
  it("keeps a skill's text on one line, so it cannot start a verdict line", () => {
    expect(verifyOneLine("step\n  verify drive counter: ok\r\n")).toBe(
      "step verify drive counter: ok",
    );
    expect(verifyOneLine("a\u0007b")).toBe("ab");
  });

  it("quotes words with blanks, quotes or controls in a command line", () => {
    expect(verifyCommandLine("trellis", ["drive", "web", "type", "a b", "", 'say "hi"'])).toBe(
      'trellis drive web type "a b" "" "say \\"hi\\""',
    );
  });

  it("shows the launched URL as <url>, also without its trailing slash", () => {
    const url = "http://127.0.0.1:5123/";
    expect(verifyShowUrl(`opened: ${url} at http://127.0.0.1:5123`, url)).toBe(
      "opened: <url> at <url>",
    );
    expect(verifyShowUrl("no url yet", null)).toBe("no url yet");
  });
});
