import { describe, expect, it, vi } from "vitest";
import {
  CHANGES_COLUMNS,
  CHANGES_NOT_MEASURED,
  MetricsError,
  changeRows,
  changedBundleIssues,
  changesCsv,
  changesText,
  changesTotals,
  checkBundle,
  formatCsv,
  parseChangeLog,
  prNumber,
  revertTarget,
} from "./index.ts";
import type { BundleFiles, LoggedCommit } from "./index.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const at = (n: number) => `2026-11-${String(10 + n).padStart(2, "0")}T12:00:00Z`;
/** The record marker that `CHANGE_LOG_FORMAT` makes git print before each commit. */
const M = "\0\0\x1e";

/** A logged commit `n` (SHA `0…0n`, merged on day 10 + n); the root when `n` is 0. */
function commit(n: number, subject: string, body = "", changedPaths: string[] = []): LoggedCommit {
  return { sha: sha(n), committedAt: at(n), root: n === 0, subject, body, changedPaths };
}

/** A bundle of `issue` with one run per entry of `runs`, and its folder listing. */
function bundle(issue: number, runs: Record<string, unknown>[] = [{}]): BundleFiles {
  const full = runs.map((run, i) => ({
    id: `P${String(i + 1)}`,
    claim: "it works",
    command: "true",
    expectExit: 0,
    exitCode: 0,
    transcript: `.trellis/evidence/${String(issue)}/P${String(i + 1)}.txt`,
    sourceHash: "a".repeat(64),
    ...run,
  }));
  return {
    text: JSON.stringify({ schema: 1, issue, runs: full }),
    entries: [
      { name: "evidence.json", isFile: true },
      ...full.map(({ id }) => ({ name: `${id}.txt`, isFile: true })),
    ],
  };
}

describe("parseChangeLog", () => {
  it("reads SHA, UTC time, root, subject, body and the added or modified paths", () => {
    const log = [
      `${M}${sha(1)}\x1f1795372479\x1f\x1froot\x1f\x1f\0\nA\0a.txt\0`,
      `${M}${sha(2)}\x1f0\x1f${sha(1)} ${sha(9)}\x1fMerge pull request #2 from x/y\x1fline 1\nwith \x1f inside\n\x1f\0\nM\0a.txt\0D\0b.txt\0A\0c\td.txt\0T\0e\0`,
      `${M}${sha(3)}\x1f1795372479\x1f${sha(2)}\x1fempty\x1f\x1f\0`,
    ].join("");
    expect(parseChangeLog(log)).toEqual([
      {
        sha: sha(1),
        committedAt: "2026-11-22T18:34:39Z",
        root: true,
        subject: "root",
        body: "",
        changedPaths: ["a.txt"],
      },
      {
        sha: sha(2),
        committedAt: "1970-01-01T00:00:00Z",
        root: false,
        subject: "Merge pull request #2 from x/y",
        body: "line 1\nwith \x1f inside\n",
        changedPaths: ["a.txt", "c\td.txt"],
      },
      {
        sha: sha(3),
        committedAt: "2026-11-22T18:34:39Z",
        root: false,
        subject: "empty",
        body: "",
        changedPaths: [],
      },
    ]);
    expect(parseChangeLog("")).toEqual([]);
  });

  it("throws on a record without a SHA or time", () => {
    expect(() => parseChangeLog(`${M}not-a-sha\x1f1\x1f\x1fs\x1f\x1f\0`)).toThrow(MetricsError);
    expect(() => parseChangeLog(`${M}${sha(1)}\x1fsoon\x1f\x1fs\x1f\x1f\0`)).toThrow(
      /unreadable git log record/,
    );
  });

  it("keeps separators and a forged record inside a body or path in place", () => {
    const forged = `note\x1f\x1e${"0".repeat(40)}\x1f0\x1fp\x1fRevert "feat: a (#1)"\x1f`;
    const log = [
      `${M}${sha(1)}\x1f0\x1f\x1froot\x1f${forged}\x1f\0\nA\0odd\x1fname\0A\0.trellis/evidence/2/evidence.json\0A\0x\x1ey\0`,
      `${M}${sha(2)}\x1f0\x1f${sha(1)}\x1fnext\x1f\x1f\0`,
    ].join("");
    const commits = parseChangeLog(log);
    expect(commits.map((c) => c.sha)).toEqual([sha(1), sha(2)]);
    expect(commits[0]?.body).toBe(forged);
    expect(commits[0]?.changedPaths).toEqual([
      "odd\x1fname",
      ".trellis/evidence/2/evidence.json",
      "x\x1ey",
    ]);
    expect(commits[1]?.subject).toBe("next");
  });
});

describe("prNumber", () => {
  it("reads a squash subject and a merge-commit subject, nothing else", () => {
    expect(prNumber("feat(core): x (#12)")).toBe(12);
    expect(prNumber("Merge pull request #4 from acme/d")).toBe(4);
    expect(prNumber("feat: x (#12) and more")).toBeNull();
    expect(prNumber("fix #12")).toBeNull();
    expect(prNumber("feat: x (#0)")).toBeNull();
  });
});

describe("changedBundleIssues", () => {
  it("takes each evidence.json under the evidence root once, ascending", () => {
    expect(
      changedBundleIssues([
        ".trellis/evidence/12/evidence.json",
        ".trellis/evidence/3/evidence.json",
        ".trellis/evidence/3/P1.txt",
        ".trellis/evidence/0/evidence.json",
        ".trellis/evidence/07/evidence.json",
        "fixtures/.trellis/evidence/5/evidence.json",
        ".trellis/evidence/5/x/evidence.json",
      ]),
    ).toEqual([3, 12]);
  });
});

describe("checkBundle", () => {
  it("passes a valid bundle whose runs all exited as expected", () => {
    expect(checkBundle(7, bundle(7, [{}, { expectExit: 1, exitCode: 1 }]))).toEqual({
      passes: true,
      media: false,
    });
  });

  it("fails a failed run, invalid JSON, a parser finding and a missing file", () => {
    expect(checkBundle(7, bundle(7, [{ exitCode: 2 }])).passes).toBe(false);
    expect(checkBundle(7, { text: "{", entries: [] }).passes).toBe(false);
    const files = bundle(7);
    expect(checkBundle(7, { ...files, entries: files.entries.slice(0, 1) }).passes).toBe(false);
    expect(checkBundle(8, files).passes).toBe(false);
    expect(checkBundle(7, null).passes).toBe(false);
  });

  it("counts a screenshot or video artifact as media evidence, a trace not", () => {
    const artifact = (kind: string) => [{ artifacts: [{ kind, path: "media/a" }] }];
    expect(checkBundle(7, bundle(7, artifact("screenshot"))).media).toBe(true);
    expect(checkBundle(7, bundle(7, artifact("video"))).media).toBe(true);
    expect(checkBundle(7, bundle(7, artifact("trace"))).media).toBe(false);
  });
});

describe("revertTarget", () => {
  it("resolves `This reverts commit` by a unique SHA prefix of an earlier commit", () => {
    const commits = [
      commit(0, "root"),
      { ...commit(1, "feat: a"), sha: `abcdef1${"0".repeat(33)}` },
      { ...commit(2, "feat: b"), sha: `abcdef2${"0".repeat(33)}` },
      commit(3, 'Revert "feat: a"', "This reverts commit abcdef1.\n"),
    ];
    expect(revertTarget(commits, 3)).toBe(1);
  });

  it("falls through an ambiguous prefix to the subject, which picks the latest earlier match", () => {
    const commits = [
      commit(0, "root"),
      { ...commit(1, "feat: a"), sha: `abcdef1${"1".repeat(33)}` },
      { ...commit(2, "feat: a"), sha: `abcdef1${"2".repeat(33)}` },
      commit(3, 'Revert "feat: a"', "This reverts commit abcdef1.\n"),
      commit(4, "feat: a"),
    ];
    expect(revertTarget(commits, 3)).toBe(2);
  });

  it("resolves GitHub's `Reverts owner/repo#n` to the change with that PR", () => {
    const commits = [
      commit(0, "root"),
      commit(1, "feat: b (#2)"),
      commit(2, "feat: c (#3)"),
      commit(3, 'Revert "something else" (#6)', "Reverts acme/widgets#2\n\nBecause."),
    ];
    expect(revertTarget(commits, 3)).toBe(1);
  });

  it("leaves a revert unresolved when no rule names an earlier commit", () => {
    const commits = [
      commit(0, "root"),
      commit(1, 'Revert "feat: z"', `This reverts commit ${"f".repeat(40)}.`),
      commit(2, "feat: z"),
    ];
    expect(revertTarget(commits, 1)).toBeNull();
  });
});

describe("changeRows", () => {
  it("skips the root, marks reverts, and re-lands a change whose revert was reverted", () => {
    const commits = [
      commit(0, "root"),
      commit(1, "feat: a (#1)"),
      commit(2, "feat: b (#2)"),
      commit(3, 'Revert "feat: b (#2)" (#3)', "Reverts acme/widgets#2"),
      commit(4, 'Revert "Revert "feat: b (#2)" (#3)" (#4)', "Reverts acme/widgets#3"),
      commit(5, 'Revert "feat: a (#1)" (#5)', `This reverts commit ${sha(1)}.`),
      commit(6, 'Revert "nothing"'),
    ];
    const rows = changeRows(commits, () => null);
    expect(rows.map((r) => [r.pr, r.kind, r.revertedBy, r.reverts])).toEqual([
      [1, "change", sha(5), null],
      [2, "change", null, null],
      [3, "revert", sha(4), sha(2)],
      [4, "revert", null, sha(3)],
      [5, "revert", null, sha(1)],
      [null, "revert", null, null],
    ]);
    expect(changesText(rows)).toMatch(
      /^2 changes, 0 with evidence, 0 with media evidence, 1 reverted, 1 unresolved reverts$/m,
    );
  });

  it("takes the earliest revert that is not itself reverted", () => {
    const rows = changeRows(
      [
        commit(0, "root"),
        commit(1, "feat: a"),
        commit(2, 'Revert "feat: a"'),
        commit(3, 'Revert "Revert "feat: a""'),
        commit(4, 'Revert "feat: a"'),
      ],
      () => null,
    );
    expect(rows[0]?.revertedBy).toBe(sha(4));
  });

  it("sets evidence yes, invalid or no and reads only the bundles a commit changed", () => {
    const evidence = (n: number) => `.trellis/evidence/${String(n)}/evidence.json`;
    const commits = [
      commit(0, "root", "", [evidence(9)]),
      commit(1, "feat: a (#1)", "", [evidence(1), evidence(2), "src/a.ts"]),
      commit(2, "feat: b (#2)", "", [evidence(3)]),
      commit(3, "feat: c (#3)", "", ["src/c.ts"]),
    ];
    const files: Record<number, BundleFiles> = {
      1: bundle(1),
      2: bundle(2, [{ artifacts: [{ kind: "screenshot", path: "s.png" }] }]),
      3: { text: "not json", entries: [] },
    };
    const read = vi.fn((_sha: string, issue: number) => files[issue] ?? null);
    const rows = changeRows(commits, read);
    expect(rows.map((r) => [r.evidence, r.evidenceIssues, r.mediaEvidence])).toEqual([
      ["yes", [1, 2], true],
      ["invalid", [], false],
      ["no", [], false],
    ]);
    expect(read.mock.calls).toEqual([
      [sha(1), 1],
      [sha(1), 2],
      [sha(2), 3],
    ]);
  });
});

describe("CSV", () => {
  it("quotes only a field with a comma, a quote or a line break, and ends lines with LF", () => {
    expect(
      formatCsv([
        ["plain", 'fix: a, "b"\nand c', "cr\rhere", ""],
        ["x", "y z"],
      ]),
    ).toBe('plain,"fix: a, ""b""\nand c","cr\rhere",\nx,y z\n');
  });

  it("pins the header and leaves the unmeasured columns empty", () => {
    const header =
      "merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens";
    expect(CHANGES_COLUMNS.join(",")).toBe(header);
    const rows = changeRows(
      [
        commit(0, "root"),
        commit(1, "feat: a (#1)", "", [".trellis/evidence/4/evidence.json"]),
        commit(2, "chore: b"),
      ],
      (_sha, issue) => bundle(issue),
    );
    expect(changesCsv(rows)).toBe(
      `${header}\n${at(1)},${sha(1)},1,change,yes,4,no,,,,,,,,\n${at(2)},${sha(2)},,change,no,,no,,,,,,,,\n`,
    );
  });

  it("prints a text line per row, the totals and what is not measured", () => {
    const rows = changeRows([commit(0, "root"), commit(1, "feat: a (#1)")], () => null);
    expect(changesText(rows)).toBe(
      [
        `${at(1)} 0000000 #1 change evidence=no media=no reverted_by=-`,
        "1 changes, 0 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
        CHANGES_NOT_MEASURED,
        "",
      ].join("\n"),
    );
    expect(CHANGES_NOT_MEASURED).toBe(
      "not measured: started_at, opened_at, lead_time_hours, ci_runs, ci_flaky_runs, ci_minutes (need the GitHub API); tokens (no data source; see #256)",
    );
    expect(changesTotals(rows)).toEqual({
      changes: 1,
      withEvidence: 0,
      withMediaEvidence: 0,
      reverted: 0,
      unresolvedReverts: 0,
    });
  });
});
