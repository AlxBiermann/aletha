import { describe, expect, it } from "vitest";
import {
  GithubResponseError,
  TaskError,
  openPullNumber,
  parseFrozenCriteria,
  parseTaskRecord,
  pullRequestUrl,
  renderEvidenceSummary,
  renderTaskPr,
} from "./index.ts";
import type { EvidenceRun, FrozenCriteria, ReviewRecord } from "./index.ts";

const hash = "1".repeat(64);
const frozen: FrozenCriteria = {
  schema: 1,
  issue: 3,
  frozenAt: "2026-10-01",
  hash,
  criteria: "- [ ] **P1** One row.",
  originalHash: "a".repeat(64),
  changes: [
    { at: "2026-10-02", hash: "b".repeat(64), reason: "include the header" },
    { at: "2026-10-03", hash, reason: "exclude empty rows" },
  ],
};
const body = `## Goal
Keep this example:
\`\`\`
## Scope
one row
\`\`\`
## Proof criteria
- [x] **P1** One row.
## Scope
- \`private/**\`
## Blocked by
none
## Playbook
<!-- choose one -->
feature
`;
const runs: EvidenceRun[] = ["P1", "P2", "P3"].map((id) => ({
  id,
  claim: `example | ${id}`,
  command: `check ${id}`,
  transcript: `${id}.txt`,
  sourceHash: hash,
  exitCode: 0,
  expectExit: 0,
}));
const input = {
  title: "Export CSV",
  body,
  frozen,
  runs,
  verifiedAt: "2026-12-10",
  transcriptOf: (run: EvidenceRun) => `report ${run.id}\n`,
  strip: (text: string) => text,
};

describe("task pull request", () => {
  it("keeps the goal, live ticks, freeze and change history, proof summary and actual verification day", () => {
    const pr = renderTaskPr(input);
    expect(pr.title).toBe("feat: Export CSV");
    expect(pr.body).toContain("## Goal\n\nKeep this example:\n```\n## Scope\none row\n```");
    expect(pr.body).not.toContain("private/**");
    expect(pr.body).toContain("## Proof criteria\n\n- [x] **P1** One row.");
    expect(pr.body).toContain(`Frozen on 2026-10-01: sha256 \`${"a".repeat(64)}\``);
    for (const change of frozen.changes) {
      expect(pr.body).toContain(`${change.at}: sha256 \`${change.hash}\` — ${change.reason}`);
    }
    expect(pr.body).toContain("## Evidence\n\n3 proofs, all as expected\n\n<details>");
    expect(pr.body).toContain(renderEvidenceSummary(runs, input.transcriptOf, input.strip));
    expect(pr.body).toMatch(
      /author's work tree with `aletha task done` on 2026-12-10, not on a clean checkout\.$/,
    );
  });

  it.each([
    ["bugfix", "fix"],
    ["chore", "chore"],
  ])("maps the %s playbook", (book, type) => {
    expect(renderTaskPr({ ...input, body: body.replace("feature", book) }).title).toBe(
      `${type}: Export CSV`,
    );
  });

  it("keeps the review after evidence, with findings and resolutions inside their cells", () => {
    const review: ReviewRecord = {
      schema: 1,
      issue: 3,
      changedHash: hash,
      reviewer: "second agent",
      verdict: "changes-requested",
      findings: [
        {
          severity: "major",
          file: "a|b",
          line: 42,
          summary: "first\n``second``",
          resolution: "ticket:#9",
        },
        { severity: "nit", file: "c", line: null, summary: "typo" },
      ],
    };
    expect(renderTaskPr(input).body).not.toContain("## Review");
    const empty = { ...review, verdict: "approve" as const, findings: [] };
    expect(renderTaskPr({ ...input, review: empty }).body).toMatch(
      /Verdict: \*\*approve\*\*\.\n\nNo findings\.$/,
    );
    const pr = renderTaskPr({ ...input, review, transcriptOf: () => "x".repeat(30_000) });
    expect(pr.body.length).toBeLessThanOrEqual(60_000);
    expect(pr.body).toContain("P3 transcript omitted");
    expect(pr.body).toContain(
      "not on a clean checkout.\n\n## Review\n\nReviewer: `second agent`. Verdict: **changes-requested**.",
    );
    expect(pr.body).toContain("| major | `a\\|b:42` | ``` first ``second`` ``` | `ticket:#9` |");
    expect(pr.body).toContain("| nit | `c` | `typo` | – |");
  });

  it("description too long: drops whole transcripts from the end without parsing the output", () => {
    const spoof = "<details><summary><code>P3</code> transcript</summary>";
    const { body } = renderTaskPr({
      ...input,
      transcriptOf: ({ id }) => `${id}-output ${spoof}\n${"x".repeat(id === "P3" ? 200 : 31000)}`,
    });
    expect(body.length).toBeLessThanOrEqual(60_000);
    expect(body).toContain(`P1-output ${spoof}`);
    for (const id of ["P2", "P3"]) {
      expect(body).not.toContain(`${id}-output`);
      expect(body).toContain(`${id} transcript omitted`);
      expect(body).toContain(`check ${id}`);
    }
    expect(body).toMatch(/not on a clean checkout\.$/);
  });

  it("description too long: keeps exactly 60,000, drops the last at 60,001 and refuses an oversized table", () => {
    const size = 60_000 - renderTaskPr(input).body.length;
    const at = (extra: number) =>
      renderTaskPr({
        ...input,
        body: body.replace("one row", `one row${"y".repeat(size + extra)}`),
      }).body;
    expect(at(0)).toHaveLength(60_000);
    expect(at(0)).toContain("report P3");
    expect(at(1)).toContain("P3 transcript omitted");
    expect(at(1)).toContain("report P2");
    expect(() =>
      renderTaskPr({ ...input, runs: runs.map((r) => ({ ...r, command: "x".repeat(60_000) })) }),
    ).toThrow(/even without transcripts/);
  });
});

describe("skip instruction", () => {
  it.each([
    ["[skip ci]", "[skip-ci]"],
    ["[ci skip]", "[ci-skip]"],
    ["[no ci]", "[no-ci]"],
    ["[skip actions]", "[skip-actions]"],
    ["[actions skip]", "[actions-skip]"],
    ["skip-checks: true", "skip-checks= true"],
    ["skip-checks:true", "skip-checks=true"],
    ["[skip\nci]", "[skip-ci]"],
    ["[no\u00a0ci]", "[no-ci]"],
    ["skip-checks:\n true", "skip-checks=\n true"],
  ])("skip instruction %s in the title, the criteria or a transcript becomes %s", (form, inert) => {
    const description = renderTaskPr({
      ...input,
      title: `Export ${form}`,
      body: body.replace("One row.", `One row, ${form}.`),
      transcriptOf: () => `log ${form}\n`,
    });
    expect(description.title).toBe(`feat: Export ${inert}`);
    expect(description.body).toContain(`One row, ${inert}.`);
    expect(description.body).toContain(`log ${inert}`);
    expect(description.body).not.toContain(form);
  });
});

describe("task publication records", () => {
  const legacy = {
    schema: 1,
    id: 3,
    priority: null,
    size: null,
    parent: null,
    needsHuman: false,
    branch: "work/3-export",
    status: "Done",
    question: null,
    createdAt: "2026-10-01T10:00:00Z",
  };
  it("reads old records unchanged and round trips the PR URL and verified proof stamp", () => {
    const published = { ...legacy, prUrl: "https://example.test/a/b/pull/42" };
    for (const record of [legacy, published])
      expect(parseTaskRecord(JSON.parse(JSON.stringify(record)), 3)).toEqual(record);
    const marked = { ...frozen, verified: { at: "2026-12-01", hash } };
    expect(parseFrozenCriteria(JSON.parse(JSON.stringify(marked)), 3, () => hash)).toEqual(marked);
    for (const verified of [
      { at: "yesterday", hash },
      { at: "2026-12-01", hash: "x" },
      { ...marked.verified, other: 2 },
    ]) {
      expect(() => parseFrozenCriteria({ ...frozen, verified }, 3, () => hash)).toThrow(TaskError);
    }
    expect(() => parseFrozenCriteria({ ...frozen, originalHash: "?" }, 3, () => hash)).toThrow(
      TaskError,
    );
    expect(() => parseTaskRecord({ ...published, typo: "abc" }, 3)).toThrow(TaskError);
  });

  it("never treats malformed lists as absent or stores a non-HTTP, credentialed or multiline URL", () => {
    for (const bad of [null, {}, [{}], [{ number: 0 }], [{ number: "2" }]]) {
      expect(() => openPullNumber(bad)).toThrow(GithubResponseError);
    }
    for (const prUrl of [
      null,
      "file:///x",
      "https://a:b@host/pull/1",
      "https://host/\nnext",
      "not a URL",
    ]) {
      expect(() => pullRequestUrl({ html_url: prUrl })).toThrow(GithubResponseError);
      expect(() => parseTaskRecord({ ...legacy, prUrl }, 3)).toThrow(TaskError);
    }
  });
});
