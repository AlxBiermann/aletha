import { describe, expect, it } from "vitest";
import {
  EVIDENCE_ROOT,
  EVIDENCE_ROOTS,
  EvidenceError,
  evidenceRunProblems,
  branchPattern,
  issueFromBranch,
  parseEvidenceBundle,
  runFailure,
  serializeEvidenceBundle,
  unkeyedRootIssues,
  upsertRun,
} from "./evidence.ts";
import type { EvidenceRun } from "./evidence.ts";
import { usageFileIssues } from "./session-usage.ts";
import { renderEvidenceSummary } from "./evidence-summary.ts";

const HASH = "a".repeat(64);
const FILE = ".aletha/evidence/7/evidence.json";
const STRAY =
  "a bundle folder holds only evidence.json, review.json, criteria.json, summary.md, usage.jsonl, rounds.jsonl and the P<n>.txt transcripts";
const plain = (text: string) => text;
const file = (name: string) => ({ name, isFile: true });

function run(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    claim: `claim of ${id}`,
    command: "true",
    expectExit: 0,
    exitCode: 0,
    transcript: `.aletha/evidence/7/${id}.txt`,
    sourceHash: HASH,
    ...overrides,
  };
}

function bundle(runs: unknown[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { schema: 1, issue: 7, runs, ...overrides };
}

/** The folder of a well-formed bundle with runs `ids`: evidence.json and one transcript each. */
function folder(...ids: string[]) {
  return ["evidence.json", ...ids.map((id) => `${id}.txt`)].map(file);
}

/** One run, parsed: `overrides` replace fields of a valid run of issue 7. */
function p(id: string, overrides: Record<string, unknown> = {}): EvidenceRun {
  const [parsed] = parseEvidenceBundle(bundle([run(id, overrides)]), 7, folder(id)).runs;
  if (parsed === undefined) throw new Error("expected one run");
  return parsed;
}

function issuesOf(input: unknown, entries = folder("P1")): readonly string[] {
  try {
    parseEvidenceBundle(input, 7, entries);
  } catch (error) {
    if (error instanceof EvidenceError) return error.issues;
    throw error;
  }
  throw new Error("expected parseEvidenceBundle to throw");
}

// The single-problem cases live in `fixtures/evidence/cases/`, shared with Stage 0's reader and run
// by `packages/cli/src/evidence/bundle-cases.test.ts` (core reads no files).
describe("parseEvidenceBundle", () => {
  // A case is read as the bundle of its own issue; the issue of the branch is the caller's.
  it("rejects the bundle of another issue", () => {
    expect(issuesOf(bundle([run("P1")], { issue: 8 }))).toEqual([
      `${FILE}: issue: is 8, expected 7 (from the branch)`,
    ]);
  });

  it("names every problem at once: schema, cross-field and folder", () => {
    const input = bundle([
      run("P1", { sourceHash: "abc" }),
      run("P1", { transcript: "P1.txt" }),
      run("P2"),
    ]);
    const entries = [
      file("P1.txt"),
      file("P3.txt"),
      file("evidence.json"),
      { name: "shots", isFile: false },
    ];
    expect(issuesOf(input, entries)).toEqual([
      `${FILE}: runs.0.sourceHash: must be 64 hex characters`,
      `${FILE}: runs.1.id: duplicate P1; each proof criterion has one run`,
      `${FILE}: runs.1.transcript: must be ".aletha/evidence/7/P1.txt"`,
      `.aletha/evidence/7/P3.txt: unexpected file; ${STRAY} of its runs`,
      `.aletha/evidence/7/shots: unexpected entry; ${STRAY} of its runs`,
      `${FILE}: P2: transcript .aletha/evidence/7/P2.txt is missing`,
    ]);
  });

  it("still reads the id of a run without a transcript key for the cross-field and folder rules", () => {
    const noTranscript = Object.fromEntries(
      Object.entries(run("P1")).filter(([key]) => key !== "transcript"),
    );
    const issues = issuesOf(bundle([noTranscript, noTranscript]), folder("P1"));
    expect(issues).toContain(`${FILE}: runs.1.id: duplicate P1; each proof criterion has one run`);
    expect(issues.filter((line) => line.startsWith(`${FILE}: runs.0.transcript: `))).toHaveLength(
      1,
    );
    expect(issues.some((line) => line.includes("unexpected"))).toBe(false);
  });

  it("admits a usage file in the folder and names each line of an invalid one (usage)", () => {
    const entries = [...folder("P1"), file("usage.jsonl")];
    expect(parseEvidenceBundle(bundle([run("P1")]), 7, entries).runs).toHaveLength(1);
    const valid =
      '{"schema":1,"session":"s","harness":"claude","at":"2026-12-04T10:00:00.000Z","models":[]}\n';
    expect(usageFileIssues(7, valid)).toEqual([]);
    expect(usageFileIssues(7, `${valid}not json\n{"schema":2}\n`)).toEqual([
      ".aletha/evidence/7/usage.jsonl: line 2: not JSON",
      expect.stringMatching(/^\.aletha\/evidence\/7\/usage\.jsonl: line 3: schema: /),
      expect.stringMatching(/^\.aletha\/evidence\/7\/usage\.jsonl: line 3: session: /),
      expect.stringMatching(/^\.aletha\/evidence\/7\/usage\.jsonl: line 3: harness: /),
      expect.stringMatching(/^\.aletha\/evidence\/7\/usage\.jsonl: line 3: at: /),
      expect.stringMatching(/^\.aletha\/evidence\/7\/usage\.jsonl: line 3: models: /),
    ]);
  });
});

describe("former evidence root", () => {
  // A stand-in for a root the evidence lived under before it moved (`.aletha/evidence/` after #449).
  const FORMER = ".former/evidence/";
  const underFormer = bundle([run("P1", { transcript: `${FORMER}7/P1.txt` })]);

  it("former evidence root: a given root accepts transcripts under it and refuses one under another", () => {
    expect(parseEvidenceBundle(underFormer, 7, folder("P1"), FORMER).runs).toHaveLength(1);
    expect(() => parseEvidenceBundle(bundle([run("P1")]), 7, folder("P1"), FORMER)).toThrow(
      `${FORMER}7/evidence.json: runs.0.transcript: must be "${FORMER}7/P1.txt"`,
    );
  });

  it("former evidence root: without a root, a reader of the current tree refuses a former root's transcripts", () => {
    expect(issuesOf(underFormer)).toEqual([
      `${FILE}: runs.0.transcript: must be "${EVIDENCE_ROOT}7/P1.txt"`,
    ]);
  });

  it("former evidence root: the roots start with the current one and hold each root once", () => {
    expect(EVIDENCE_ROOTS[0]).toBe(EVIDENCE_ROOT);
    expect(new Set(EVIDENCE_ROOTS).size).toBe(EVIDENCE_ROOTS.length);
    expect(EVIDENCE_ROOTS.every((root) => root.endsWith("/") && !root.startsWith("/"))).toBe(true);
  });
});

describe("unkeyedRootIssues", () => {
  it("accepts ticket folders and receipt files, absent roots included", () => {
    const evidence = [{ name: "7", kind: "directory" as const }];
    const receipts = [
      { name: "7.json", kind: "file" as const },
      { name: "7.bundle.json", kind: "file" as const },
    ];
    expect(unkeyedRootIssues(evidence, receipts)).toEqual([]);
    expect(unkeyedRootIssues([], [])).toEqual([]);
  });

  it("refuses names off the pattern and quotes a name the shell would split", () => {
    const issues = unkeyedRootIssues(
      [
        { name: "07", kind: "directory" },
        { name: "it's here", kind: "file" },
      ],
      [{ name: "7.json.bak", kind: "file" }],
    );
    expect(issues.map((line) => line.slice(line.indexOf(". Fix: ")))).toEqual([
      ". Fix: remove it: rm -r .aletha/evidence/07",
      `. Fix: remove it: rm '.aletha/evidence/it'\\''s here'`,
      ". Fix: remove it: rm .delos/receipts/7.json.bak",
    ]);
  });

  it("refuses a root that is no directory", () => {
    expect(unkeyedRootIssues(null, [])).toEqual([
      ".aletha/evidence: no directory; .aletha/evidence/ holds only the ticket folders <N>/, each a directory. Fix: remove it: rm .aletha/evidence",
    ]);
  });
});

describe("runs", () => {
  it("upsertRun replaces the run with the same id and orders by number", () => {
    const runs = upsertRun([p("P10"), p("P2"), p("P1")], p("P2", { exitCode: 1 }));
    expect(runs.map((r) => [r.id, r.exitCode])).toEqual([
      ["P1", 0],
      ["P2", 1],
      ["P10", 0],
    ]);
  });

  it("serializeEvidenceBundle writes the key order and layout of tools/evidence.mjs", () => {
    const changed = p("P2", { expectOutput: "x", changeHash: "b".repeat(64) });
    const text = serializeEvidenceBundle(7, [changed, p("P1")]);
    expect(text.endsWith("}\n")).toBe(true);
    const keys = (JSON.parse(text) as { runs: object[] }).runs.map((r) => Object.keys(r));
    expect(keys).toEqual([
      ["id", "claim", "command", "expectExit", "exitCode", "transcript", "sourceHash"],
      [
        "id",
        "claim",
        "command",
        "expectExit",
        "expectOutput",
        "exitCode",
        "transcript",
        "sourceHash",
        "changeHash",
      ],
    ]);
    expect(
      text.startsWith('{\n  "schema": 1,\n  "issue": 7,\n  "runs": [\n    {\n      "id": "P1",'),
    ).toBe(true);
  });

  it("runFailure checks the exit code, then the output pattern on stripped output", () => {
    expect(runFailure(p("P1", { exitCode: 2 }), "", plain)).toBe("exit 2, expected 0");
    const asserting = p("P1", { expectOutput: "^ok$" });
    expect(runFailure(asserting, "ok\n", plain)).toBeNull();
    expect(runFailure(asserting, "nope\n", plain)).toBe("output does not match /^ok$/");
    expect(runFailure(asserting, "[ok]\n", (t) => t.replace(/[[\]]/g, ""))).toBeNull();
  });

  it("evidenceRunProblems names the record, the run and the capture for a failed and a stale run", () => {
    const current = "b".repeat(64);
    const runs = [
      p("P1", { changeHash: current }),
      p("P2", { changeHash: current, exitCode: 2 }),
      p("P3", { changeHash: current, expectOutput: "^ok$" }),
      p("P4", { changeHash: HASH }),
      p("P5"),
      p("P6", { changeHash: HASH, exitCode: 1 }),
    ];
    const stale =
      "the branch's own change differs from when it ran (its edit, or a merge of main inside or within 3 lines of its hunks; changeHash differs); re-run: aletha evidence rerun";
    const capture = (id: string) =>
      `capture it again: aletha evidence run ${id} "<claim>" -- <command>`;
    expect(
      evidenceRunProblems({ issue: 7, runs, current, transcriptOf: () => "nope\n" }, plain),
    ).toEqual([
      `${FILE}: P2: exit 2, expected 0; ${capture("P2")}`,
      `${FILE}: P3: output does not match /^ok$/; ${capture("P3")}`,
      `${FILE}: P4: stale, ${stale}`,
      `${FILE}: P5: stale, recorded without changeHash; re-run: aletha evidence rerun`,
      `${FILE}: P6: exit 1, expected 0; ${capture("P6")}`,
      `${FILE}: P6: stale, ${stale}`,
    ]);
  });

  it("evidenceRunProblems reads each run's own transcript, with control sequences stripped", () => {
    const runs = [p("P1", { changeHash: HASH, expectOutput: "^ok$" })];
    const input = { issue: 7, runs, current: HASH, transcriptOf: (r: EvidenceRun) => `[${r.id}]` };
    expect(evidenceRunProblems(input, () => "ok")).toEqual([]);
    expect(evidenceRunProblems(input, plain)).toHaveLength(1);
  });
});

describe("issueFromBranch with a branch prefix", () => {
  it("reads N from <prefix><N>-… of the given branch prefix only", () => {
    expect(issueFromBranch("bot/12-x", "bot/")).toBe(12);
    expect(issueFromBranch("agent/12-x", "bot/")).toBeNull();
    expect(issueFromBranch("bot/0-x", "bot/")).toBeNull();
    expect(issueFromBranch("main", "bot/")).toBeNull();
    expect(issueFromBranch("bot/x-7", "bot/")).toBeNull();
    expect(issueFromBranch("feature/bot/7-x", "bot/")).toBeNull();
    expect(issueFromBranch("bot/07-x", "bot/")).toBe(7);
    expect(issueFromBranch("bot/99999999999999999999-x", "bot/")).toBeNull();
    expect(issueFromBranch("agent/7-evidence", "agent/")).toBe(7);
  });

  it("matches the branch prefix literally, not as a pattern", () => {
    expect(issueFromBranch("a.b/3-x", "a.b/")).toBe(3);
    expect(issueFromBranch("axb/3-x", "a.b/")).toBeNull();
    expect(issueFromBranch("bot3-x", "bot")).toBe(3);
  });

  it("throws on an empty branch prefix", () => {
    expect(() => issueFromBranch("12-x", "")).toThrow(TypeError);
  });

  it("branchPattern names the ticket branch of the branch prefix", () => {
    expect(branchPattern("bot/")).toBe("bot/<N>-…");
  });
});

describe("renderEvidenceSummary", () => {
  it("renders a table row and a transcript block per run", () => {
    const runs = [p("P1", { command: "echo `x` | y" }), p("P2", { exitCode: 3 })];
    const text = renderEvidenceSummary(runs, (r) => (r.id === "P1" ? "``` fence\n" : null), plain);
    expect(text).toContain("| P1 | claim of P1 | `` echo `x` \\| y `` | ✔ exit 0 |");
    expect(text).toContain("| P2 | claim of P2 | `true` | ✖ exit 3, expected 0 |");
    expect(text).toContain("````text\n``` fence\n````");
    expect(text).toContain("```text\n(transcript missing)\n```");
  });

  it("shows the first 60 transcript lines and counts the rest", () => {
    const transcript = Array.from({ length: 65 }, (_, i) => `line ${String(i + 1)}`).join("\n");
    const text = renderEvidenceSummary([p("P1")], () => `${transcript}\n`, plain);
    expect(text).toContain("line 60\n```");
    expect(text).not.toContain("line 61");
    expect(text).toContain("… 5 more lines in `.aletha/evidence/7/P1.txt`");
  });

  it("marks an output assertion that does not match", () => {
    const text = renderEvidenceSummary([p("P1", { expectOutput: "ok" })], () => "no\n", plain);
    expect(text).toContain("| ✖ exit 0, output does not match `/ok/` |");
  });
});
