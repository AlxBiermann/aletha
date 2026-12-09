import { describe, expect, it } from "vitest";
import {
  RoundsFileError,
  parseEvidenceBundle,
  parseRoundsFile,
  roundsFileIssues,
  roundsLine,
} from "./index.ts";
import type { RoundsLine } from "./index.ts";

const AT = "2026-12-09T10:00:00.000Z";
const STOP: Extract<RoundsLine, { source: "stop" }> = {
  schema: 1,
  at: AT,
  source: "stop",
  session: "s-1",
  verdict: "red",
  red: ["lint", "typecheck"],
};
const PRE_PUSH: Extract<RoundsLine, { source: "pre-push" }> = {
  schema: 1,
  at: AT,
  source: "pre-push",
  red: ["test"],
};

function issuesOf(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof RoundsFileError) return error.issues;
    throw error;
  }
  throw new Error("expected a RoundsFileError");
}

/** `line` as raw JSON text, unvalidated, so a test can write lines off the schema. */
const raw = (line: Record<string, unknown>): string => `${JSON.stringify(line)}\n`;

describe("rounds file", () => {
  it("round-trips stop and pre-push lines in file order", () => {
    const lines: RoundsLine[] = [
      STOP,
      PRE_PUSH,
      { ...STOP, session: null, verdict: "red", red: [] },
      { ...STOP, verdict: "green", red: [] },
      { ...STOP, verdict: "handoff" },
    ];
    expect(parseRoundsFile(lines.map(roundsLine).join(""))).toEqual(lines);
    expect(roundsLine(STOP)).toBe(`${JSON.stringify(STOP)}\n`);
  });

  it("refuses a line off the schema in roundsLine", () => {
    const greenWithRed = { ...STOP, verdict: "green" as const };
    expect(issuesOf(() => roundsLine(greenWithRed))).toEqual([
      "red: a green stop has no red checks",
    ]);
    expect(issuesOf(() => roundsLine({ ...PRE_PUSH, red: ["Not An Id"] }))).toEqual([
      "red.0: expected a kebab-case id (a-z, 0-9, -)",
    ]);
  });

  it("refuses every bad line of a file with its line number", () => {
    const text = [
      roundsLine(STOP),
      raw({ ...STOP, extra: true }),
      raw({ ...STOP, verdict: "green" }),
      raw({ ...PRE_PUSH, red: [] }),
      "not json\n",
      raw({ ...PRE_PUSH, session: "s-1" }),
      raw({ ...PRE_PUSH, source: "ci" }),
      raw({ ...STOP, at: "2026-12-09" }),
      raw({ ...PRE_PUSH, at: "2026-12-09T10:00:00+01:00" }),
      raw({ ...STOP, verdict: "blocked" }),
      raw(Object.fromEntries(Object.entries(STOP).filter(([key]) => key !== "session"))),
      raw({ ...STOP, session: 7 }),
      raw({ ...PRE_PUSH, schema: 2 }),
    ].join("");
    expect(issuesOf(() => parseRoundsFile(text))).toEqual([
      "line 2: extra: unknown key",
      "line 3: red: a green stop has no red checks",
      "line 4: red: a red run before a push names its red checks",
      "line 5: not JSON",
      "line 6: session: unknown key",
      expect.stringMatching(/^line 7: source: /),
      expect.stringMatching(/^line 8: at: /),
      expect.stringMatching(/^line 9: at: /),
      expect.stringMatching(/^line 10: verdict: /),
      "line 11: session: required",
      expect.stringMatching(/^line 12: session: /),
      expect.stringMatching(/^line 13: schema: /),
    ]);
  });

  it("names the file's path in roundsFileIssues and is admitted in the bundle folder", () => {
    expect(roundsFileIssues(7, roundsLine(PRE_PUSH))).toEqual([]);
    expect(roundsFileIssues(7, `${roundsLine(PRE_PUSH)}{\n`)).toEqual([
      ".aletha/evidence/7/rounds.jsonl: line 2: not JSON",
    ]);
    const entries = ["evidence.json", "P1.txt", "rounds.jsonl"].map((name) => ({
      name,
      isFile: true,
    }));
    const run = {
      id: "P1",
      claim: "c",
      command: "true",
      expectExit: 0,
      exitCode: 0,
      transcript: ".aletha/evidence/7/P1.txt",
      sourceHash: "a".repeat(64),
    };
    expect(parseEvidenceBundle({ schema: 1, issue: 7, runs: [run] }, 7, entries).runs).toHaveLength(
      1,
    );
  });
});
