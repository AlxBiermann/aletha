import { describe, expect, it } from "vitest";
import { vacuousMatches, vacuousWarnings } from "./expect-output.mjs";

const CSV = [
  "metrics: 2 days",
  "",
  "day,lead_time_hours,changes",
  "2026-11-01,25.3,4",
  "2026-11-02,7.0,1",
  "",
].join("\n");
const TSV = ["day\trate\truns", "2026-11-01\t0.5\t4", ""].join("\n");
const USAGE = [
  "error: unknown flag --nope",
  "usage:",
  "  trellis metrics changes [--csv]",
  "  trellis metrics level",
  "",
].join("\n");

describe("vacuousMatches", () => {
  it("flags a pattern that matches the CSV header, with the header's line number", () => {
    expect(vacuousMatches("lead_time_hours", CSV, 0)).toEqual([
      { kind: "header", line: 3, text: "day,lead_time_hours,changes" },
    ]);
  });

  it("flags a header match even when the pattern matches a data row too", () => {
    expect(vacuousMatches("day|2026-11-01", CSV, 0)).toEqual([
      { kind: "header", line: 3, text: "day,lead_time_hours,changes" },
    ]);
  });

  it("flags a pattern that matches a TSV header", () => {
    expect(vacuousMatches("rate", TSV, 0)).toEqual([
      { kind: "header", line: 1, text: "day\trate\truns" },
    ]);
  });

  it("flags a header whose column names hold a digit, as in #255 (`lead_time_p90_hours`)", () => {
    const csv = "date,changes,lead_time_p50_hours,lead_time_p90_hours\n2026-11-04,3,16.2,21.5\n";
    expect(vacuousMatches("lead_time_p90_hours", csv, 0)).toEqual([
      { kind: "header", line: 1, text: "date,changes,lead_time_p50_hours,lead_time_p90_hours" },
    ]);
  });

  it("flags a pattern that matches the usage text of an exit-0 proof", () => {
    expect(vacuousMatches("metrics level", USAGE, 0)).toEqual([{ kind: "usage", line: 2 }]);
  });

  it("strips ANSI codes before it looks", () => {
    expect(vacuousMatches("^day,", `\u001b[1m${TSV.replaceAll("\t", ",")}\u001b[0m`, 0)).toEqual([
      { kind: "header", line: 1, text: "day,rate,runs" },
    ]);
  });

  it("does not flag a pattern that matches only a data row", () => {
    expect(vacuousMatches("lead_time_hours=25\\.3|,25\\.3,", CSV, 0)).toEqual([]);
  });

  it("does not flag a verdict line", () => {
    expect(vacuousMatches("^gate: GREEN$", "✔ format\n✔ lint\ngate: GREEN\n", 0)).toEqual([]);
  });

  it("does not flag usage text or a header in a proof that expects exit 1", () => {
    expect(vacuousMatches("metrics level", USAGE, 1)).toEqual([]);
    expect(vacuousMatches("lead_time_hours", CSV, 1)).toEqual([]);
  });

  it("does not flag a digit-free line with commas that no data row follows", () => {
    const json = '{"day":"x","rate":"y","runs":"z"}\n';
    const names = "error: unknown keys a, b, c\nfix the policy\n";
    expect(vacuousMatches("rate", json, 0)).toEqual([]);
    expect(vacuousMatches("unknown keys", names, 0)).toEqual([]);
  });

  it("does not flag a line of commas followed by a row with another field count", () => {
    expect(vacuousMatches("day", "day,rate,runs\n2026-11-01,0.5\n", 0)).toEqual([]);
  });

  it("does not flag a pattern that fails on the whole output, though it matches the header alone", () => {
    expect(
      vacuousMatches("^day,rate,runs$(?!\\n2026)", "day,rate,runs\n2026-11-01,0.5,4\n", 0),
    ).toEqual([]);
  });
});

describe("vacuousWarnings", () => {
  it("names the run, the pattern, the line and the fix", () => {
    const findings = vacuousMatches("rate", "day,rate,runs\n2026-11-01,0.5,4\n", 0);
    expect(vacuousWarnings("P1", "rate", findings)).toEqual([
      "warning: P1: /rate/ also matches the table header at line 1 (day,rate,runs), which the command prints whatever it measured; anchor the pattern on the measured value, for example lead_time_hours=25\\.3",
    ]);
    expect(vacuousWarnings("P2", "level", [{ kind: "usage", line: 2 }])).toEqual([
      "warning: P2: /level/ also matches the usage text at line 2, which the command prints whatever it measured; anchor the pattern on the measured value, for example lead_time_hours=25\\.3",
    ]);
  });

  it("prints nothing without findings", () => {
    expect(vacuousWarnings("P1", ",0\\.5,", [])).toEqual([]);
  });
});
