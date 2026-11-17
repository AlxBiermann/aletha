import { describe, expect, it } from "vitest";
import { EVIDENCE_RUN_ENV } from "../../evidence.mjs";
import { check, checkEvidence } from "./evidence.mjs";

const HASH = "a".repeat(64);

function bundle(runOverrides = {}) {
  return {
    schema: 1,
    issue: 7,
    runs: [
      {
        id: "P1",
        claim: "README names AGENTS.md",
        command: "grep -q AGENTS.md README.md",
        expectExit: 0,
        exitCode: 0,
        transcript: ".trellis/evidence/7/P1.txt",
        sourceHash: HASH,
        ...runOverrides,
      },
    ],
  };
}

const transcriptExists = (path) => path === ".trellis/evidence/7/P1.txt";

describe("checkEvidence", () => {
  it("accepts a current bundle", () => {
    const input = { issue: 7, bundle: bundle(), currentHash: HASH, transcriptExists };
    expect(checkEvidence(input)).toEqual([]);
  });

  it("reports a stale sourceHash", () => {
    const errors = checkEvidence({
      issue: 7,
      bundle: bundle(),
      currentHash: "b".repeat(64),
      transcriptExists,
    });
    expect(errors).toEqual([expect.stringContaining("P1: stale")]);
  });

  it("reports a missing bundle, empty runs, wrong exit codes, and missing transcripts", () => {
    const missing = checkEvidence({ issue: 7, bundle: null, currentHash: HASH, transcriptExists });
    expect(missing[0]).toContain(".trellis/evidence/7/evidence.json is missing");

    const empty = checkEvidence({
      issue: 7,
      bundle: { ...bundle(), runs: [] },
      currentHash: HASH,
      transcriptExists,
    });
    expect(empty[0]).toContain('"runs" must be a non-empty array');

    const broken = checkEvidence({
      issue: 7,
      bundle: bundle({ exitCode: 1, transcript: ".trellis/evidence/7/gone.txt" }),
      currentHash: HASH,
      transcriptExists,
    });
    expect(broken).toEqual([
      expect.stringContaining("P1: exit code 1, expected 0"),
      expect.stringContaining("does not exist"),
    ]);
  });

  it("accepts an expected failure", () => {
    const errors = checkEvidence({
      issue: 7,
      bundle: bundle({ expectExit: 1, exitCode: 1 }),
      currentHash: HASH,
      transcriptExists,
    });
    expect(errors).toEqual([]);
  });
});

describe("check", () => {
  it("skips inside an evidence run, so a proof may run the gate", () => {
    const result = check(undefined, { [EVIDENCE_RUN_ENV]: "1" });
    expect(result).toEqual({ status: "skip", reason: "inside an evidence run" });
  });
});
