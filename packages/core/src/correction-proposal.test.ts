import { describe, expect, it } from "vitest";
import {
  CorrectionProposalError,
  EVIDENCE_ROOT,
  PROPOSAL_LEVELS,
  occurrencesText,
  parseCorrectionProposal,
  proposalQueueVerdict,
  squashCloseProblem,
  squashMergeOf,
} from "./index.ts";
import type { Correction, CorrectionProposal } from "./index.ts";

const PR = "https://github.com/acme/widgets/pull";
const SHA = "a".repeat(40);

const valid: CorrectionProposal = {
  schema: 1,
  class: "missing-evidence",
  level: "test",
  sources: [`${PR}/3`, `${PR}/6`],
  failsAt: { commit: SHA, source: `${PR}/3` },
  check: { command: "node --test checks/evidence.test.mjs", files: ["checks/a.mjs"], setup: null },
  rule: "gate:evidence",
};

/** The `key: message` lines `parseCorrectionProposal` throws for `input`. */
function issuesOf(input: unknown): string[] {
  try {
    parseCorrectionProposal(input);
  } catch (error) {
    if (error instanceof CorrectionProposalError) {
      return error.issues.map(({ key, message }) => `${key}: ${message}`);
    }
    throw error;
  }
  throw new Error("expected a CorrectionProposalError");
}

const withCheck = (check: Partial<CorrectionProposal["check"]>) => ({
  ...valid,
  check: { ...valid.check, ...check },
});

describe("parseCorrectionProposal", () => {
  it("returns a valid proposal unchanged, with a 64-hex commit and a setup command too", () => {
    expect(parseCorrectionProposal(valid)).toEqual(valid);
    const sha256 = { ...valid, failsAt: { ...valid.failsAt, commit: "b".repeat(64) } };
    expect(parseCorrectionProposal(sha256)).toEqual(sha256);
    expect(parseCorrectionProposal(withCheck({ setup: "pnpm install", files: [] }))).toEqual(
      withCheck({ setup: "pnpm install", files: [] }),
    );
  });

  it("offers the levels with a check, never doc", () => {
    expect(PROPOSAL_LEVELS).toEqual(["architecture", "type", "lint", "ci", "test"]);
    expect(issuesOf({ ...valid, level: "doc" })).toEqual([
      "level: must be one of architecture, type, lint, ci, test (no doc: prose cannot fail at a commit)",
    ]);
  });

  it("refuses unknown keys at every level, naming the path", () => {
    expect(issuesOf({ ...valid, extra: 1 })).toEqual(['(root): Unrecognized key: "extra"']);
    expect(issuesOf({ ...valid, failsAt: { ...valid.failsAt, date: "x" } })).toEqual([
      'failsAt: Unrecognized key: "date"',
    ]);
    expect(issuesOf(withCheck({ timeout: 5 } as Partial<CorrectionProposal["check"]>))).toEqual([
      'check: Unrecognized key: "timeout"',
    ]);
  });

  it("refuses another schema, a reserved or non-kebab class, and a missing key", () => {
    expect(issuesOf({ ...valid, schema: 2 })).toEqual(["schema: must be 1"]);
    for (const reserved of ["unclassified", "dismissed"]) {
      expect(issuesOf({ ...valid, class: reserved })).toEqual([
        "class: is a queue state (unclassified, dismissed), not the class of a mistake",
      ]);
    }
    expect(issuesOf({ ...valid, class: "Missing Evidence" })).toEqual([
      "class: must be kebab-case (a-z, 0-9, -)",
    ]);
    expect(issuesOf({ ...valid, rule: undefined })).toEqual(["rule: must be a non-blank string"]);
  });

  it("refuses an empty or repeating sources list and a blank source", () => {
    expect(issuesOf({ ...valid, sources: [] })).toEqual([
      "sources: must name at least one queue entry source",
    ]);
    expect(issuesOf({ ...valid, sources: [`${PR}/3`, `${PR}/3`] })).toEqual([
      `sources.1: repeats the source ${PR}/3`,
    ]);
    expect(issuesOf({ ...valid, sources: [`${PR}/3`, " "] })).toEqual([
      "sources.1: must be a non-blank string",
    ]);
  });

  it("refuses a short, uppercase or missing commit", () => {
    const message = "failsAt.commit: must be a full commit SHA: 40 or 64 lowercase hex digits";
    for (const commit of ["abc1234", "A".repeat(40), "a".repeat(41)]) {
      expect(issuesOf({ ...valid, failsAt: { ...valid.failsAt, commit } })).toEqual([message]);
    }
    expect(issuesOf({ ...valid, failsAt: { source: `${PR}/3` } })).toEqual([
      "failsAt.commit: must be a full commit SHA",
    ]);
  });

  it("keeps the check command as text: blank, multi-line and NUL are refused, nothing runs", () => {
    expect(issuesOf(withCheck({ command: "  " }))).toEqual([
      "check.command: must be a non-blank string",
    ]);
    expect(issuesOf(withCheck({ command: "true\nrm -rf /" }))).toEqual([
      "check.command: must be one line (no line break)",
    ]);
    expect(issuesOf(withCheck({ command: "true\r" }))).toEqual([
      "check.command: must be one line (no line break)",
    ]);
    expect(issuesOf(withCheck({ command: "true\0false" }))).toEqual([
      "check.command: must not contain a NUL character",
    ]);
    expect(issuesOf(withCheck({ setup: "a\nb" }))).toEqual([
      "check.setup: must be one line (no line break)",
    ]);
    expect(issuesOf(withCheck({ files: ["a.mjs", "a.mjs"] }))).toEqual([
      "check.files.1: repeats the path a.mjs",
    ]);
  });
});

/** A queue entry of `cls` from `source`. */
function entry(source: string, cls = "missing-evidence", rule: string | null = null): Correction {
  return { date: "2026-11-01", class: cls, source, note: "n", rule };
}

describe("proposalQueueVerdict", () => {
  it("accepts two queued occurrences of the class and names them", () => {
    const verdict = proposalQueueVerdict(valid, [entry(`${PR}/3`), entry(`${PR}/6`)]);
    expect(verdict.problems).toEqual([]);
    expect(occurrencesText(verdict.occurrences)).toBe(
      "2 occurrences (acme/widgets#3, acme/widgets#6)",
    );
  });

  it("refuses a source that is not queued, or queued with another class", () => {
    const verdict = proposalQueueVerdict(valid, [entry(`${PR}/3`), entry(`${PR}/6`, "flaky-test")]);
    expect(verdict.problems).toEqual([
      `sources.1: ${PR}/6 is queued as flaky-test, not missing-evidence`,
      "sources: 1 occurrence (acme/widgets#3) of missing-evidence in the queue; a proposal needs at least 2 distinct occurrences (sources of one issue, pull request, review record or commit count once)",
    ]);
    expect(proposalQueueVerdict(valid, [entry(`${PR}/3`)]).problems[0]).toBe(
      `sources.1: ${PR}/6 is the source of no queue entry`,
    );
  });

  it("refuses two sources of one pull request: a review comment and a requested change", () => {
    const sources = [`${PR}/3#discussion_r11`, `${PR}/3#pullrequestreview-22`];
    const proposal = { ...valid, sources, failsAt: { ...valid.failsAt, source: sources[0] ?? "" } };
    const verdict = proposalQueueVerdict(
      proposal,
      sources.map((s) => entry(s)),
    );
    expect(verdict.problems).toEqual([
      "sources: 1 occurrence (acme/widgets#3) of missing-evidence in the queue; a proposal needs at least 2 distinct occurrences (sources of one issue, pull request, review record or commit count once)",
    ]);
  });

  it("refuses a class enforced by another rule, accepts entries carrying the proposal's rule", () => {
    const queue = [entry(`${PR}/3`, "missing-evidence", "hook:x"), entry(`${PR}/6`)];
    expect(proposalQueueVerdict(valid, queue).problems).toEqual([
      `class: missing-evidence is enforced already: the entry from ${PR}/3 has rule "hook:x", not null or the proposal's "gate:evidence"`,
    ]);
    const shipped = [entry(`${PR}/3`, "missing-evidence", "gate:evidence"), entry(`${PR}/6`)];
    expect(proposalQueueVerdict(valid, shipped).problems).toEqual([]);
  });

  it("refuses a failsAt.source outside the sources", () => {
    const proposal = { ...valid, failsAt: { ...valid.failsAt, source: `${PR}/9` } };
    expect(proposalQueueVerdict(proposal, [entry(`${PR}/3`), entry(`${PR}/6`)]).problems).toEqual([
      `failsAt.source: ${PR}/9 is not one of sources`,
    ]);
  });

  it("writes one occurrence in the singular and zero without a list", () => {
    expect(occurrencesText([])).toBe("0 occurrences");
    expect(occurrencesText([{ key: "#1", label: "#1" }])).toBe("1 occurrence (#1)");
  });
});

const withPull = (pullRequest: unknown) => ({
  ...valid,
  failsAt: { ...valid.failsAt, pullRequest },
});

describe("failsAt.pullRequest", () => {
  it("accepts a pull request number with the bundle that carries its commits", () => {
    const proposal = withPull({ number: 7, bundle: "fixtures/pr-7.bundle" });
    expect(parseCorrectionProposal(proposal)).toEqual(proposal);
    expect(parseCorrectionProposal(valid).failsAt.pullRequest).toBeUndefined();
  });

  it("refuses a number that is not a positive whole number, naming the key path", () => {
    const message =
      "failsAt.pullRequest.number: must be a positive whole number: the pull request's number";
    for (const number of [0, -1, 1.5, "7", null, Number.MAX_SAFE_INTEGER + 1]) {
      expect(issuesOf(withPull({ number, bundle: "pr.bundle" }))).toEqual([message]);
    }
  });

  it("refuses a blank or missing bundle, an unknown key, and a bare number", () => {
    const blank = "failsAt.pullRequest.bundle: must be a non-blank string";
    expect(issuesOf(withPull({ number: 7, bundle: " " }))).toEqual([blank]);
    expect(issuesOf(withPull({ number: 7 }))).toEqual([blank]);
    expect(issuesOf(withPull({ number: 7, bundle: "b", ref: "x" }))).toEqual([
      'failsAt.pullRequest: Unrecognized key: "ref"',
    ]);
    expect(issuesOf(withPull(7))).toEqual([
      "failsAt.pullRequest: Invalid input: expected object, received number",
    ]);
  });
});

describe("squashMergeOf", () => {
  const history = [
    { sha: "c3", subject: "feat: three (#12)" },
    { sha: "c2", subject: "feat: two (#7)" },
    { sha: "c1", subject: "feat: one (#7) and more" },
    { sha: "c0", subject: "feat: zero (#7)" },
  ];

  it("finds the newest commit whose subject ends with ( #n ), as a squash merge writes it", () => {
    expect(squashMergeOf(7, history)).toBe("c2");
    expect(squashMergeOf(12, history)).toBe("c3");
  });

  it("finds nothing for another number, a number's prefix, or a number inside the subject", () => {
    expect(squashMergeOf(1, history)).toBeNull();
    expect(squashMergeOf(2, history)).toBeNull();
    expect(squashMergeOf(7, [{ sha: "c1", subject: "feat: one (#7) and more" }])).toBeNull();
  });
});

describe("squashCloseProblem", () => {
  const merge = { number: 7, merge: "c2", message: "feat: two (#7)\n\nCloses #5\n\nmore\n" };
  const record = (ticket: number) =>
    `https://github.com/acme/widgets/blob/${SHA}/.trellis/evidence/${String(ticket)}/review.json#finding-1`;

  it("ties a review record finding to the squash merge that closes its ticket", () => {
    expect(squashCloseProblem(merge, record(5))).toBeNull();
    expect(
      squashCloseProblem(merge, `${SHA}:.trellis/evidence/5/review.json#finding-2`),
    ).toBeNull();
  });

  it("refuses a squash merge that closes another ticket than the review record's", () => {
    const problem =
      'failsAt.pullRequest.number: c2, the squash merge of #7, does not close #6, the ticket of failsAt.source (no line "Closes #6")';
    expect(squashCloseProblem(merge, record(6))).toBe(problem);
    expect(squashCloseProblem({ ...merge, message: "Closes #56" }, record(5))).toBe(
      problem.replaceAll("#6", "#5"),
    );
  });

  it("asks nothing of a source that is no review record", () => {
    expect(squashCloseProblem(merge, `${PR}/3`)).toBeNull();
  });

  it("former evidence root: asks for `Closes #<N>` of a finding under a former root too", () => {
    const FORMER = ".former/evidence/";
    const former = `${SHA}:${FORMER}6/review.json#finding-1`;
    const problem =
      'failsAt.pullRequest.number: c2, the squash merge of #7, does not close #6, the ticket of failsAt.source (no line "Closes #6")';
    expect(squashCloseProblem(merge, former, [EVIDENCE_ROOT, FORMER])).toBe(problem);
    // Only the current root: the source is no review record, and nothing is asked of it.
    expect(squashCloseProblem(merge, former, [EVIDENCE_ROOT])).toBeNull();
  });
});
