import { describe, expect, it, vi } from "vitest";
import {
  CHANGES_COLUMNS,
  CHANGES_NOT_MEASURED,
  EVIDENCE_ROOT,
  MetricsError,
  advisoryUsageLine,
  changeRows,
  changedBundles,
  changesCsv,
  changesText,
  changesTotals,
  checkBundle,
  formatCsv,
  parseChangeLog,
  prNumber,
  revertTarget,
  usageLine,
} from "./index.ts";
import type { BundleFiles, LoggedCommit } from "./index.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const at = (n: number) => `2026-11-${String(10 + n).padStart(2, "0")}T12:00:00Z`;
/** The record marker that `CHANGE_LOG_FORMAT` makes git print before each commit. */
const M = "\0\0\x1e";

/** A logged commit `n` (SHA `0…0n`, merged on day 10 + n, parent `n − 1`); the root when `n` is 0. */
function commit(n: number, subject: string, body = "", changedPaths: string[] = []): LoggedCommit {
  const parent = n === 0 ? null : sha(n - 1);
  return { sha: sha(n), committedAt: at(n), parent, subject, body, changedPaths, removedPaths: [] };
}

/** A bundle of `issue` under `root` with one run per entry of `runs`, and its folder listing. */
function bundle(issue: number, runs: Record<string, unknown>[] = [{}], root = EVIDENCE_ROOT) {
  const full = runs.map((run, i) => ({
    id: `P${String(i + 1)}`,
    claim: "it works",
    command: "true",
    expectExit: 0,
    exitCode: 0,
    transcript: `${root}${String(issue)}/P${String(i + 1)}.txt`,
    sourceHash: "a".repeat(64),
    ...run,
  }));
  const files: BundleFiles = {
    text: JSON.stringify({ schema: 1, issue, runs: full }),
    entries: [
      { name: "evidence.json", isFile: true },
      ...full.map(({ id }) => ({ name: `${id}.txt`, isFile: true })),
    ],
  };
  return files;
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
        parent: null,
        subject: "root",
        body: "",
        changedPaths: ["a.txt"],
        removedPaths: [],
      },
      {
        sha: sha(2),
        committedAt: "1970-01-01T00:00:00Z",
        parent: sha(1),
        subject: "Merge pull request #2 from x/y",
        body: "line 1\nwith \x1f inside\n",
        changedPaths: ["a.txt", "c\td.txt"],
        removedPaths: ["b.txt"],
        typeChangedPaths: ["e"],
      },
      {
        sha: sha(3),
        committedAt: "2026-11-22T18:34:39Z",
        parent: sha(2),
        subject: "empty",
        body: "",
        changedPaths: [],
        removedPaths: [],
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
      `${M}${sha(1)}\x1f0\x1f\x1froot\x1f${forged}\x1f\0\nA\0odd\x1fname\0A\0.aletha/evidence/2/evidence.json\0A\0x\x1ey\0`,
      `${M}${sha(2)}\x1f0\x1f${sha(1)}\x1fnext\x1f\x1f\0`,
    ].join("");
    const commits = parseChangeLog(log);
    expect(commits.map((c) => c.sha)).toEqual([sha(1), sha(2)]);
    expect(commits[0]?.body).toBe(forged);
    expect(commits[0]?.changedPaths).toEqual([
      "odd\x1fname",
      ".aletha/evidence/2/evidence.json",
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

describe("changedBundles", () => {
  it("takes each evidence.json under the evidence root once, ascending", () => {
    expect(
      changedBundles([
        ".aletha/evidence/12/evidence.json",
        ".aletha/evidence/3/evidence.json",
        ".aletha/evidence/3/P1.txt",
        ".aletha/evidence/0/evidence.json",
        ".aletha/evidence/07/evidence.json",
        "fixtures/.aletha/evidence/5/evidence.json",
        ".aletha/evidence/5/x/evidence.json",
      ]),
    ).toEqual([
      { issue: 3, root: EVIDENCE_ROOT },
      { issue: 12, root: EVIDENCE_ROOT },
    ]);
  });
});

describe("checkBundle", () => {
  const seven = { issue: 7, root: EVIDENCE_ROOT };

  it("passes a valid bundle whose runs all exited as expected", () => {
    expect(checkBundle(seven, bundle(7, [{}, { expectExit: 1, exitCode: 1 }]))).toEqual({
      passes: true,
      media: false,
    });
  });

  it("fails a failed run, invalid JSON, a parser finding and a missing file", () => {
    expect(checkBundle(seven, bundle(7, [{ exitCode: 2 }])).passes).toBe(false);
    expect(checkBundle(seven, { text: "{", entries: [] }).passes).toBe(false);
    const files = bundle(7);
    expect(checkBundle(seven, { ...files, entries: files.entries.slice(0, 1) }).passes).toBe(false);
    expect(checkBundle({ ...seven, issue: 8 }, files).passes).toBe(false);
    expect(checkBundle(seven, null).passes).toBe(false);
  });

  it("counts a screenshot or video artifact as media evidence, a trace not", () => {
    const artifact = (kind: string) => [{ artifacts: [{ kind, path: "media/a" }] }];
    expect(checkBundle(seven, bundle(7, artifact("screenshot"))).media).toBe(true);
    expect(checkBundle(seven, bundle(7, artifact("video"))).media).toBe(true);
    expect(checkBundle(seven, bundle(7, artifact("trace"))).media).toBe(false);
  });
});

describe("former evidence root", () => {
  // A stand-in for a root the evidence lived under before it moved (`.aletha/evidence/` after #449).
  const FORMER = ".former/evidence/";
  const BOTH = [EVIDENCE_ROOT, FORMER];
  const path = (root: string, issue: number) => `${root}${String(issue)}/evidence.json`;

  it("former evidence root: a bundle path counts under a listed root only, literally", () => {
    const paths = [path(FORMER, 4), ".other/evidence/5/evidence.json", `x/${path(FORMER, 6)}`];
    expect(changedBundles(paths, BOTH)).toEqual([{ issue: 4, root: FORMER }]);
    expect(changedBundles(paths, [EVIDENCE_ROOT])).toEqual([]);
  });

  it("former evidence root: a ticket's bundle under two roots counts once, under the current root", () => {
    expect(changedBundles([path(FORMER, 9), path(EVIDENCE_ROOT, 9)], BOTH)).toEqual([
      { issue: 9, root: EVIDENCE_ROOT },
    ]);
    expect(
      changedBundles([path(FORMER, 9), path(EVIDENCE_ROOT, 9)], [FORMER, EVIDENCE_ROOT]),
    ).toEqual([{ issue: 9, root: FORMER }]);
  });

  it("former evidence root: a bundle passes under its own root and fails under another", () => {
    const files = bundle(7, [{}], FORMER);
    expect(checkBundle({ issue: 7, root: FORMER }, files).passes).toBe(true);
    expect(checkBundle({ issue: 7, root: EVIDENCE_ROOT }, files).passes).toBe(false);
  });

  it("former evidence root: a commit that only moves a bundle does not list it; a move that changes it does", () => {
    const moved = (n: number, subject: string, issue: number): LoggedCommit => ({
      ...commit(n, subject, "", [path(EVIDENCE_ROOT, issue)]),
      removedPaths: [path(FORMER, issue)],
    });
    const commits = [
      commit(0, "root"),
      commit(1, "feat: a (#1)", "", [path(FORMER, 1), path(FORMER, 2), path(FORMER, 3)]),
      moved(2, "chore: move the root (#2)", 1),
      moved(3, "chore: move and change the record (#3)", 2),
      moved(4, "chore: move and add a file (#4)", 3),
    ];
    const three = bundle(3);
    const trees: Record<string, BundleFiles> = {
      [`${sha(1)}:${FORMER}1/`]: bundle(1, [{}], FORMER),
      [`${sha(1)}:${FORMER}2/`]: bundle(2, [{}], FORMER),
      [`${sha(1)}:${FORMER}3/`]: bundle(3, [{}], FORMER),
      [`${sha(2)}:${FORMER}2/`]: bundle(2, [{}], FORMER),
      [`${sha(2)}:${EVIDENCE_ROOT}1/`]: bundle(1),
      [`${sha(3)}:${EVIDENCE_ROOT}2/`]: bundle(2, [{ claim: "it works, reworded" }]),
      [`${sha(3)}:${FORMER}3/`]: bundle(3, [{}], FORMER),
      // The same `evidence.json`, and the folder gained a review record.
      [`${sha(4)}:${EVIDENCE_ROOT}3/`]: {
        ...three,
        entries: [...three.entries, { name: "review.json", isFile: true }],
      },
    };
    const read = (at: string, dir: string) => trees[`${at}:${dir}`] ?? null;
    const columns = (roots: readonly string[]) =>
      changeRows(commits, read, roots).map((r) => [r.pr, r.evidence, r.evidenceIssues]);
    expect(columns(BOTH)).toEqual([
      [1, "yes", [1, 2, 3]],
      [2, "no", []],
      [3, "yes", [2]],
      [4, "yes", [3]],
    ]);
    // Only the current root: the change that added the bundles loses them to the moves.
    expect(columns([EVIDENCE_ROOT])).toEqual([
      [1, "no", []],
      [2, "yes", [1]],
      [3, "yes", [2]],
      [4, "yes", [3]],
    ]);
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
  it("validates the usage file against its ticket, not the PR, before counting sessions", () => {
    const commits = [
      commit(0, "root"),
      commit(1, "feat: a (#99)", "", [".aletha/evidence/7/evidence.json"]),
    ];
    const session = usageLine({
      schema: 1,
      harness: "omp",
      session: "one",
      at: at(1),
      models: [{ model: "m", input: 3, output: 2, cacheRead: 0, cacheWrite: 0, cost: null }],
    });
    const tokens = (issue: number) => {
      const call = advisoryUsageLine({
        schema: 2,
        callId: "12345678-9abc-4def-8123-456789abcdef",
        provider: "local",
        at: at(1),
        measurement: "unknown",
        issue,
      });
      return changeRows(commits, () => ({ ...bundle(7), usage: () => session + call }))[0]?.tokens;
    };
    expect(tokens(7)?.total).toBe(5);
    expect(tokens(99)).toBeNull();
  });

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
    const evidence = (n: number) => `.aletha/evidence/${String(n)}/evidence.json`;
    const commits = [
      commit(0, "root", "", [evidence(9)]),
      commit(1, "feat: a (#1)", "", [evidence(1), evidence(2), "src/a.ts"]),
      commit(2, "feat: b (#2)", "", [evidence(3)]),
      commit(3, "feat: c (#3)", "", ["src/c.ts"]),
    ];
    const files: Record<string, BundleFiles> = {
      ".aletha/evidence/1/": bundle(1),
      ".aletha/evidence/2/": bundle(2, [{ artifacts: [{ kind: "screenshot", path: "s.png" }] }]),
      ".aletha/evidence/3/": { text: "not json", entries: [] },
    };
    const read = vi.fn((_sha: string, dir: string) => files[dir] ?? null);
    const rows = changeRows(commits, read);
    expect(rows.map((r) => [r.evidence, r.evidenceIssues, r.mediaEvidence])).toEqual([
      ["yes", [1, 2], true],
      ["invalid", [], false],
      ["no", [], false],
    ]);
    expect(read.mock.calls).toEqual([
      [sha(1), ".aletha/evidence/1/"],
      [sha(1), ".aletha/evidence/2/"],
      [sha(2), ".aletha/evidence/3/"],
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
      "merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens,tokens_by_model,cost_usd,stop_red_rounds,test_red_runs,handoff";
    expect(CHANGES_COLUMNS.join(",")).toBe(header);
    const rows = changeRows(
      [
        commit(0, "root"),
        commit(1, "feat: a (#1)", "", [".aletha/evidence/4/evidence.json"]),
        commit(2, "chore: b"),
      ],
      () => bundle(4),
    );
    expect(changesCsv(rows)).toBe(
      `${header}\n${at(1)},${sha(1)},1,change,yes,4,no,,,,,,,,,,,,,\n${at(2)},${sha(2)},,change,no,,no,,,,,,,,,,,,,\n`,
    );
  });

  it("sums the rounds files of the passing bundles only, and prints their cells and line", () => {
    const evidence = (n: number) => `.aletha/evidence/${String(n)}/evidence.json`;
    const red = (check: string) =>
      `${JSON.stringify({ schema: 1, at: "2026-11-01T10:00:00Z", source: "pre-push", red: [check] })}\n`;
    const failing = vi.fn(() => red("test"));
    const files: Record<string, BundleFiles> = {
      ".aletha/evidence/1/": { ...bundle(1), rounds: () => red("test") + red("lint") },
      ".aletha/evidence/2/": { ...bundle(2), rounds: () => red("test") },
      ".aletha/evidence/3/": { ...bundle(3, [{ exitCode: 1 }]), rounds: failing },
    };
    const rows = changeRows(
      [
        commit(0, "root"),
        commit(1, "feat: a (#1)", "", [evidence(1), evidence(2)]),
        commit(2, "feat: b (#3)", "", [evidence(3)]),
      ],
      (_sha, dir) => files[dir] ?? null,
    );
    expect(failing).not.toHaveBeenCalled();
    expect(rows.map(({ rounds }) => rounds)).toEqual([
      { stopRed: 0, testRed: 2, handoff: 0 },
      null,
    ]);
    const csv = changesCsv(rows).split("\n");
    expect(csv[1]).toMatch(/,,0,2,0$/);
    expect(csv[2]).toMatch(/,,,,,,$/);
    const text = changesText(rows).split("\n");
    expect(text[0]).toMatch(/ reverted_by=- red_rounds=0 test_red=2$/);
    expect(text[1]).toMatch(/ reverted_by=-$/);
    expect(text[4]).toBe(
      "rounds: 1 of 2 changes, 0 red stop rounds, 2 red test runs, 0 hand-overs",
    );
  });

  it("prints a text line per row, the totals and what is not measured", () => {
    const rows = changeRows([commit(0, "root"), commit(1, "feat: a (#1)")], () => null);
    expect(changesText(rows)).toBe(
      [
        `${at(1)} 0000000 #1 change evidence=no media=no reverted_by=-`,
        "1 changes, 0 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
        "tokens: 0 of 1 changes (none has a valid usage file in a passing bundle)",
        "not measured: rounds (no change has a valid rounds file in a passing bundle)",
        CHANGES_NOT_MEASURED,
        "",
      ].join("\n"),
    );
    expect(CHANGES_NOT_MEASURED).toBe(
      "not measured: started_at, opened_at, lead_time_hours, ci_runs, ci_flaky_runs, ci_minutes (need the GitHub API)",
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
