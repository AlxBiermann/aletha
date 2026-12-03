import { describe, expect, it } from "vitest";
import { EVIDENCE_ROOTS, hotspots, hotspotsCsv, hotspotsText } from "./index.ts";
import type { LoggedCommit } from "./index.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");

// The second evidence root, the one the former name used.
const OLD_ROOT = EVIDENCE_ROOTS[1] ?? "";
const OLD_BUNDLE = `${OLD_ROOT}3/evidence.json`;

/** First-parent commit `n` at `committedAt` adding or modifying `paths`; `n` 0 is the root. */
function commit(n: number, committedAt: string, paths: readonly string[]): LoggedCommit {
  return {
    sha: sha(n),
    committedAt,
    parent: n === 0 ? null : sha(n - 1),
    subject: `change ${String(n)}`,
    body: "",
    changedPaths: paths,
    removedPaths: [],
  };
}

const files = (sizes: Record<string, number>) =>
  Object.entries(sizes).map(([path, size]) => ({ path, size }));

/** A reader for a window without review records: it must not be called. */
const noReviews = () => {
  throw new Error("no review record in the window, so nothing to read");
};

/** The text of a valid review record of `issue` with one finding per `[severity, file]`. */
function record(issue: number, findings: readonly (readonly [string, string])[]): string {
  return JSON.stringify({
    schema: 1,
    issue,
    reviewer: "omp task Review",
    changedHash: "a".repeat(64),
    verdict: "approve",
    findings: findings.map(([severity, file]) => ({
      severity,
      file,
      line: null,
      summary: "a finding",
      ...(severity === "blocker" || severity === "major" ? { resolution: "fixed" } : {}),
    })),
  });
}

describe("hotspots", () => {
  it("counts the changes from until − window + 1 to until, both days included, reverts in, root and evidence out", () => {
    const result = hotspots({
      commits: [
        commit(0, "2026-11-10T09:00:00Z", ["root.txt"]),
        commit(1, "2026-11-10T23:59:59Z", ["before.txt"]),
        commit(2, "2026-11-11T00:00:00Z", ["first.txt", ".aletha/evidence/2/P1.txt"]),
        commit(3, "2026-11-12T12:00:00Z", ["mid.txt", OLD_BUNDLE]),
        // A revert is a change too: its paths count.
        {
          ...commit(4, "2026-11-13T23:59:59Z", ["last.txt", "mid.txt"]),
          subject: 'Revert "change 3"',
        },
        commit(5, "2026-11-14T00:00:00Z", ["after.txt"]),
      ],
      files: files({
        "root.txt": 1,
        "before.txt": 1,
        "first.txt": 1,
        "mid.txt": 1,
        "last.txt": 1,
        "after.txt": 1,
        ".aletha/evidence/2/P1.txt": 1,
        [OLD_BUNDLE]: 1,
      }),
      counts: null,
      readReviews: noReviews,
      until: "2026-11-13",
      window: 3,
    });
    expect(result).toMatchObject({ first: "2026-11-11", changes: 3, gone: 0, measured: false });
    expect(result.rows.map(({ path, changes }) => [path, changes])).toEqual([
      ["mid.txt", 2],
      ["first.txt", 1],
      ["last.txt", 1],
    ]);
  });

  it("orders by changes, then bytes descending, then path by code unit; sums a file's counts", () => {
    const result = hotspots({
      commits: [
        commit(0, "2026-11-01T09:00:00Z", []),
        commit(1, "2026-11-02T09:00:00Z", ["b.ts", "a.ts", "Z.ts", "big.ts", "hot.ts"]),
        commit(2, "2026-11-02T10:00:00Z", ["hot.ts", "hot.ts"]),
      ],
      files: files({ "a.ts": 10, "b.ts": 10, "Z.ts": 10, "big.ts": 99, "hot.ts": 1 }),
      counts: new Map([
        [
          "hot.ts",
          new Map([
            ["max-lines", 1],
            ["complexity", 2],
          ]),
        ],
        ["gone.ts", new Map([["max-lines", 5]])],
      ]),
      readReviews: noReviews,
      until: "2026-11-02",
      window: 1,
    });
    expect(hotspotsCsv(result)).toBe(
      [
        "path,changes,bytes,violations,findings",
        "hot.ts,2,1,3,",
        "big.ts,1,99,0,",
        "Z.ts,1,10,0,",
        "a.ts,1,10,0,",
        "b.ts,1,10,0,",
        "",
      ].join("\n"),
    );
  });

  it("counts a changed path gone from the tree once, and leaves violations and findings empty without their sources", () => {
    const result = hotspots({
      commits: [
        commit(0, "2026-11-01T09:00:00Z", []),
        commit(1, "2026-11-02T09:00:00Z", ["kept.txt", "gone.txt"]),
        commit(2, "2026-11-02T10:00:00Z", ["gone.txt", "a,b.txt"]),
      ],
      files: files({ "kept.txt": 3, "a,b.txt": 2 }),
      counts: null,
      readReviews: noReviews,
      until: "2026-11-02",
      window: 1,
    });
    expect(hotspotsText(result, sha(7))).toBe(
      [
        `hotspots: 2026-11-02 to 2026-11-02 (1 day) at ${sha(7).slice(0, 7)}: 2 changes, 2 files`,
        "kept.txt changes=1 bytes=3 violations=- findings=-",
        "a,b.txt changes=1 bytes=2 violations=- findings=-",
        "1 changed paths are no longer a regular file in the tree",
        `not measured: violations (no readable .aletha/baseline.json at ${sha(7).slice(0, 7)})`,
        "not measured: findings (no review record merged in the window)",
        "",
      ].join("\n"),
    );
    expect(hotspotsCsv(result)).toBe(
      ["path,changes,bytes,violations,findings", "kept.txt,1,3,,", '"a,b.txt",1,2,,', ""].join(
        "\n",
      ),
    );
  });

  it("lists the first 20 rows in text, says how many more the CSV has, and quotes a path with a control character", () => {
    const paths = Array.from({ length: 22 }, (_, i) => `f${String(i).padStart(2, "0")}.txt`);
    const odd = "tab\there.txt";
    const result = hotspots({
      commits: [
        commit(0, "2026-11-01T09:00:00Z", []),
        commit(1, "2026-11-30T09:00:00Z", [odd]),
        commit(2, "2026-11-30T10:00:00Z", [odd, ...paths]),
      ],
      files: files({ [odd]: 1, ...Object.fromEntries(paths.map((path) => [path, 1])) }),
      counts: new Map(),
      readReviews: noReviews,
      until: "2026-11-30",
      window: 30,
    });
    const lines = hotspotsText(result, sha(1)).split("\n");
    expect(lines[0]).toBe(
      `hotspots: 2026-11-01 to 2026-11-30 (30 days) at ${sha(1).slice(0, 7)}: 2 changes, 23 files`,
    );
    expect(lines[1]).toBe('"tab\\there.txt" changes=2 bytes=1 violations=0 findings=-');
    expect(lines.slice(20)).toEqual([
      "f18.txt changes=1 bytes=1 violations=0 findings=-",
      "3 more files (--format csv lists all)",
      "not measured: findings (no review record merged in the window)",
      "",
    ]);
    expect(hotspotsCsv(result).split("\n")).toHaveLength(25);
  });

  it("prints the window line and what was not measured for a window without changes", () => {
    const result = hotspots({
      commits: [commit(0, "2026-11-01T09:00:00Z", ["a.txt"])],
      files: files({ "a.txt": 1 }),
      counts: new Map(),
      readReviews: noReviews,
      until: "2026-11-01",
      window: 30,
    });
    expect(hotspotsText(result, sha(0))).toBe(
      [
        `hotspots: 2026-10-03 to 2026-11-01 (30 days) at ${sha(0).slice(0, 7)}: 0 changes, 0 files`,
        "not measured: findings (no review record merged in the window)",
        "",
      ].join("\n"),
    );
  });
});

describe("hotspots findings", () => {
  const reviews = {
    ".aletha/evidence/5/review.json": record(5, [
      ["major", "hot.ts"],
      ["blocker", "hot.ts"],
      ["minor", "hot.ts"],
      ["nit", "hot.ts"],
      ["major", "cold.ts"],
      ["major", "nowhere.ts"],
    ]),
    [`${OLD_ROOT}6/review.json`]: record(6, [["blocker", "cold.ts"]]),
    ".aletha/evidence/7/review.json": "{ not json",
    ".aletha/evidence/9/review.json": record(8, [["major", "hot.ts"]]),
  };
  const paths = [...Object.keys(reviews), ".aletha/evidence/8/review.json"];
  const read: (readonly string[])[] = [];
  const result = hotspots({
    commits: [
      commit(0, "2026-11-01T09:00:00Z", []),
      // Records merged before and after the window are not read.
      commit(1, "2026-11-01T23:59:59Z", [".aletha/evidence/10/review.json"]),
      commit(2, "2026-11-02T09:00:00Z", ["hot.ts", "cold.ts", "calm.ts", ...paths.slice(0, 2)]),
      commit(3, "2026-11-02T10:00:00Z", ["hot.ts", ...paths.slice(2)]),
      commit(4, "2026-11-03T00:00:00Z", [".aletha/evidence/11/review.json"]),
    ],
    files: files({ "hot.ts": 5, "cold.ts": 4, "calm.ts": 3 }),
    counts: new Map(),
    readReviews: (asked) => {
      read.push(asked);
      return reviews;
    },
    until: "2026-11-02",
    window: 1,
  });

  it("reads the records the window merged once and counts their blocker and major findings per row", () => {
    expect(read).toEqual([paths]);
    expect(hotspotsCsv(result)).toBe(
      [
        "path,changes,bytes,violations,findings",
        "hot.ts,2,5,0,2",
        "cold.ts,1,4,0,2",
        "calm.ts,1,3,0,0",
        "",
      ].join("\n"),
    );
  });

  it("says how many records were read when one is missing, is no JSON or breaks the schema", () => {
    expect(hotspotsText(result, sha(2)).split("\n").slice(-2)).toEqual([
      "review records: 2 of 5 read",
      "",
    ]);
  });

  it("leaves out the read line when every record was read", () => {
    const one = { ".aletha/evidence/5/review.json": reviews[".aletha/evidence/5/review.json"] };
    const text = hotspotsText(
      hotspots({
        commits: [
          commit(0, "2026-11-01T09:00:00Z", []),
          commit(1, "2026-11-02T09:00:00Z", ["hot.ts", ...Object.keys(one)]),
        ],
        files: files({ "hot.ts": 5 }),
        counts: new Map(),
        readReviews: () => one,
        until: "2026-11-02",
        window: 1,
      }),
      sha(1),
    );
    expect(text).toBe(
      [
        `hotspots: 2026-11-02 to 2026-11-02 (1 day) at ${sha(1).slice(0, 7)}: 1 changes, 1 files`,
        "hot.ts changes=1 bytes=5 violations=0 findings=2",
        "",
      ].join("\n"),
    );
  });

  /** The hotspots of 11-02 to 11-03 over `commits` (after a root), `hot.ts` in the tree. */
  const moves = (commits: readonly LoggedCommit[], texts: Record<string, string>) =>
    hotspots({
      commits: [commit(0, "2026-11-01T09:00:00Z", []), ...commits],
      files: files({ "hot.ts": 5 }),
      counts: new Map(),
      readReviews: (asked) =>
        Object.fromEntries(asked.flatMap((p) => (texts[p] ? [[p, texts[p]]] : []))),
      until: "2026-11-03",
      window: 2,
    });
  const oldPath = `${OLD_ROOT}5/review.json`;
  const newPath = ".aletha/evidence/5/review.json";
  const text5 = record(5, [["major", "hot.ts"]]);
  /** Commit `n` moving the record of issue 5 from the former root to the current one. */
  const move = (n: number, at: string): LoggedCommit => ({
    ...commit(n, at, ["hot.ts", newPath]),
    removedPaths: [oldPath],
  });

  it("leaves out a record a change of the window only moved, merged before the window", () => {
    const result = moves(
      [commit(1, "2026-11-01T10:00:00Z", [oldPath]), move(2, "2026-11-02T09:00:00Z")],
      { [newPath]: text5 },
    );
    expect(result.reviews).toEqual({ merged: 0, read: 0 });
    expect(result.rows.map(({ findings }) => findings)).toEqual([null]);
  });

  it("counts a record merged in the window once, under the path it was moved to", () => {
    const result = moves(
      [commit(1, "2026-11-02T09:00:00Z", ["hot.ts", oldPath]), move(2, "2026-11-03T09:00:00Z")],
      { [newPath]: text5 },
    );
    expect(result.reviews).toEqual({ merged: 1, read: 1 });
    expect(result.rows.map(({ findings }) => findings)).toEqual([1]);
  });

  it("leaves findings empty and says so when no record of the window could be read", () => {
    const result = moves([commit(1, "2026-11-02T09:00:00Z", ["hot.ts", newPath])], {});
    expect(hotspotsText(result, sha(1)).split("\n").slice(1)).toEqual([
      "hot.ts changes=1 bytes=5 violations=0 findings=-",
      "review records: 0 of 1 read",
      "not measured: findings (no review record of the window could be read)",
      "",
    ]);
    expect(hotspotsCsv(result)).toBe("path,changes,bytes,violations,findings\nhot.ts,1,5,0,\n");
  });
});
