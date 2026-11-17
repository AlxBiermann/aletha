import { describe, expect, it } from "vitest";
import { SUMMARY_LINES, renderSummary, shellJoin, transcriptPath, upsertRun } from "./evidence.mjs";

describe("shellJoin", () => {
  it("keeps a single argument as a shell script", () => {
    const script = "grep -q AGENTS.md README.md && echo ok";
    expect(shellJoin([script])).toBe(script);
  });

  it("quotes arguments that need it", () => {
    expect(shellJoin(["grep", "-q", "a b", "it's"])).toBe(`grep -q 'a b' 'it'\\''s'`);
  });
});

describe("upsertRun", () => {
  it("replaces a run with the same id in place and appends new ids", () => {
    const runs = [{ id: "P1", exitCode: 1 }, { id: "P2" }];
    const replaced = upsertRun(runs, { id: "P1", exitCode: 0 });
    expect(replaced.map((r) => r.id)).toEqual(["P1", "P2"]);
    expect(replaced[0].exitCode).toBe(0);
    expect(upsertRun(runs, { id: "P3" }).map((r) => r.id)).toEqual(["P1", "P2", "P3"]);
  });
});

describe("renderSummary", () => {
  const run = {
    id: "P1",
    claim: "README | names AGENTS.md",
    command: "grep -q AGENTS.md README.md",
    expectExit: 0,
    exitCode: 0,
    transcript: transcriptPath(7, "P1"),
  };

  it("renders a table row and a transcript per run", () => {
    const text = renderSummary([run, { ...run, id: "P2", exitCode: 1 }], () => "ok\n");
    expect(text).toContain("| id | claim | command | result |");
    const row = "| P1 | README \\| names AGENTS.md | `grep -q AGENTS.md README.md` | ✔ exit 0 |";
    expect(text).toContain(row);
    expect(text).toContain("✖ exit 1, expected 0");
    expect(text).toContain("<code>P2</code> transcript");
  });

  it("truncates long transcripts and points to the file", () => {
    const long = Array.from({ length: SUMMARY_LINES + 5 }, (_, i) => `line ${i}`).join("\n");
    const text = renderSummary([run], () => long);
    expect(text).toContain(`line ${SUMMARY_LINES - 1}\n`);
    expect(text).not.toContain(`line ${SUMMARY_LINES}\n`);
    expect(text).toContain("… 5 more lines in `.trellis/evidence/7/P1.txt`");
  });

  it("marks a missing transcript", () => {
    expect(renderSummary([run], () => null)).toContain("(transcript missing)");
  });
});
