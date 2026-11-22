import { describe, expect, it } from "vitest";
import {
  EvidenceError,
  branchPattern,
  issueFromBranch,
  parseEvidenceBundle,
  runFailure,
  serializeEvidenceBundle,
  upsertRun,
} from "./evidence.ts";
import type { EvidenceRun } from "./evidence.ts";
import { renderEvidenceSummary } from "./evidence-summary.ts";

const HASH = "a".repeat(64);
const FILE = ".trellis/evidence/7/evidence.json";
const STRAY =
  "a bundle folder holds only evidence.json, review.json, criteria.json, summary.md and the P<n>.txt transcripts";
const plain = (text: string) => text;
const file = (name: string) => ({ name, isFile: true });

function run(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    claim: `claim of ${id}`,
    command: "true",
    expectExit: 0,
    exitCode: 0,
    transcript: `.trellis/evidence/7/${id}.txt`,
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

const artifact = (fields: Record<string, unknown>) => bundle([run("P1", { artifacts: [fields] })]);

describe("parseEvidenceBundle", () => {
  it("accepts a Stage 0 bundle unchanged, and optional expectOutput, changeHash and artifacts", () => {
    const input = bundle([
      run("P1", { claim: "  padded claim ", changeHash: "b".repeat(64) }),
      run("P2", { expectExit: 1, exitCode: 1, expectOutput: "^ok$" }),
      run("P3", {
        artifacts: [
          { kind: "screenshot", path: "shots/home.png" },
          { kind: "video", path: "videos/flow.webm", chapter: "Sign in" },
          { kind: "trace", path: "trace.zip" },
        ],
      }),
    ]);
    const entries = [...folder("P1", "P2", "P3"), file("review.json"), file("criteria.json")];
    expect(parseEvidenceBundle(input, 7, entries)).toEqual(input);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["schema", bundle([run("P1")], { schema: 2 }), "schema: "],
    ["issue of another branch", bundle([run("P1")], { issue: 8 }), "issue: is 8, expected 7"],
    ["issue 0", bundle([run("P1")], { issue: 0 }), "issue: "],
    ["no runs", bundle([]), "runs: must list at least one run"],
    ["unknown key in the bundle", bundle([run("P1")], { note: "x" }), "(root): "],
    ["unknown key in a run", bundle([run("P1", { expectExitt: 1 })]), "runs.0: "],
    ["id", bundle([run("Q1")]), "runs.0.id: must look like P1"],
    ["duplicate id", bundle([run("P1"), run("P1")]), "runs.1.id: duplicate P1"],
    ["blank claim", bundle([run("P1", { claim: "  " })]), "runs.0.claim: must be a non-empty"],
    ["empty command", bundle([run("P1", { command: "" })]), "runs.0.command: must be a non-empty"],
    ["expectExit above 255", bundle([run("P1", { expectExit: 256 })]), "runs.0.expectExit: "],
    ["negative expectExit", bundle([run("P1", { expectExit: -1 })]), "runs.0.expectExit: "],
    ["fractional expectExit", bundle([run("P1", { expectExit: 0.5 })]), "runs.0.expectExit: "],
    ["fractional exitCode", bundle([run("P1", { exitCode: 0.5 })]), "runs.0.exitCode: "],
    ["empty expectOutput", bundle([run("P1", { expectOutput: "" })]), "runs.0.expectOutput: not a"],
    [
      "invalid expectOutput",
      bundle([run("P1", { expectOutput: "(" })]),
      "runs.0.expectOutput: not a",
    ],
    [
      "transcript elsewhere",
      bundle([run("P1", { transcript: "P1.txt" })]),
      'runs.0.transcript: must be ".trellis/evidence/7/P1.txt"',
    ],
    [
      "short sourceHash",
      bundle([run("P1", { sourceHash: "abc" })]),
      "runs.0.sourceHash: must be 64",
    ],
    [
      "changeHash in uppercase",
      bundle([run("P1", { changeHash: "A".repeat(64) })]),
      "runs.0.changeHash: must be 64 lowercase hex characters",
    ],
    ["artifact kind", artifact({ kind: "audio", path: "a.mp3" }), "runs.0.artifacts.0.kind: "],
    [
      "unknown artifact key",
      artifact({ kind: "trace", path: "t.zip", at: 1 }),
      "runs.0.artifacts.0: ",
    ],
    [
      "blank chapter",
      artifact({ kind: "video", path: "v.webm", chapter: " " }),
      "runs.0.artifacts.0.chapter: ",
    ],
    ...[
      "../t.zip",
      "/t.zip",
      "~/t.zip",
      "C:/t.zip",
      "a\\t.zip",
      "a//t.zip",
      "./t.zip",
      " /t",
      "a\nb",
      "",
    ].map((path): [string, Record<string, unknown>, string] => [
      `artifact path ${JSON.stringify(path)}`,
      artifact({ kind: "trace", path }),
      "runs.0.artifacts.0.path: ",
    ]),
  ])("rejects %s and names its key path", (_, input, expected) => {
    const issues = issuesOf(input);
    expect(
      issues.some((line) => line.startsWith(`${FILE}: ${expected}`)),
      issues.join("\n"),
    ).toBe(true);
  });

  it("rejects input that is not an object", () => {
    expect(issuesOf([], [file("evidence.json")])).toEqual([
      `${FILE}: (root): Invalid input: expected object, received array`,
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
      `${FILE}: runs.1.transcript: must be ".trellis/evidence/7/P1.txt"`,
      `.trellis/evidence/7/P3.txt: unexpected file; ${STRAY} of its runs`,
      `.trellis/evidence/7/shots: unexpected entry; ${STRAY} of its runs`,
      `${FILE}: P2: transcript .trellis/evidence/7/P2.txt is missing`,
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

  // Mirrors "evidence bundle folder > summary.md" in tools/lib/evidence-bundle.test.mjs.
  it("accepts summary.md in the folder and still rejects another unknown file or a summary.md directory", () => {
    const input = bundle([run("P1")]);
    expect(parseEvidenceBundle(input, 7, [...folder("P1"), file("summary.md")])).toEqual(input);
    expect(issuesOf(input, [...folder("P1"), file("summary.md"), file("notes.md")])).toEqual([
      `.trellis/evidence/7/notes.md: unexpected file; ${STRAY} of its runs`,
    ]);
    expect(issuesOf(input, [...folder("P1"), { name: "summary.md", isFile: false }])).toEqual([
      `.trellis/evidence/7/summary.md: unexpected entry; ${STRAY} of its runs`,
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
    expect(text).toContain("… 5 more lines in `.trellis/evidence/7/P1.txt`");
  });

  it("marks an output assertion that does not match", () => {
    const text = renderEvidenceSummary([p("P1", { expectOutput: "ok" })], () => "no\n", plain);
    expect(text).toContain("| ✖ exit 0, output does not match `/ok/` |");
  });
});
