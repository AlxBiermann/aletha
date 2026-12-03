import { describe, expect, it } from "vitest";
import { EVIDENCE_ROOTS, hotspots, hotspotsCsv, hotspotsText } from "./index.ts";
import type { LoggedCommit } from "./index.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");

// A bundle under the second evidence root, the one the former name used.
const OLD_BUNDLE = `${EVIDENCE_ROOTS[1] ?? ""}3/evidence.json`;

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
      until: "2026-11-02",
      window: 1,
    });
    expect(hotspotsCsv(result)).toBe(
      [
        "path,changes,bytes,violations",
        "hot.ts,2,1,3",
        "big.ts,1,99,0",
        "Z.ts,1,10,0",
        "a.ts,1,10,0",
        "b.ts,1,10,0",
        "",
      ].join("\n"),
    );
  });

  it("counts a changed path gone from the tree once, and leaves violations empty without a baseline", () => {
    const result = hotspots({
      commits: [
        commit(0, "2026-11-01T09:00:00Z", []),
        commit(1, "2026-11-02T09:00:00Z", ["kept.txt", "gone.txt"]),
        commit(2, "2026-11-02T10:00:00Z", ["gone.txt", "a,b.txt"]),
      ],
      files: files({ "kept.txt": 3, "a,b.txt": 2 }),
      counts: null,
      until: "2026-11-02",
      window: 1,
    });
    expect(hotspotsText(result, sha(7))).toBe(
      [
        `hotspots: 2026-11-02 to 2026-11-02 (1 day) at ${sha(7).slice(0, 7)}: 2 changes, 2 files`,
        "kept.txt changes=1 bytes=3 violations=-",
        "a,b.txt changes=1 bytes=2 violations=-",
        "1 changed paths are no longer a regular file in the tree",
        `not measured: violations (no readable .aletha/baseline.json at ${sha(7).slice(0, 7)})`,
        "",
      ].join("\n"),
    );
    expect(hotspotsCsv(result)).toBe(
      ["path,changes,bytes,violations", "kept.txt,1,3,", '"a,b.txt",1,2,', ""].join("\n"),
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
      until: "2026-11-30",
      window: 30,
    });
    const lines = hotspotsText(result, sha(1)).split("\n");
    expect(lines[0]).toBe(
      `hotspots: 2026-11-01 to 2026-11-30 (30 days) at ${sha(1).slice(0, 7)}: 2 changes, 23 files`,
    );
    expect(lines[1]).toBe('"tab\\there.txt" changes=2 bytes=1 violations=0');
    expect(lines.slice(20)).toEqual([
      "f18.txt changes=1 bytes=1 violations=0",
      "3 more files (--format csv lists all)",
      "",
    ]);
    expect(hotspotsCsv(result).split("\n")).toHaveLength(25);
  });

  it("prints the window line alone for a window without changes", () => {
    const result = hotspots({
      commits: [commit(0, "2026-11-01T09:00:00Z", ["a.txt"])],
      files: files({ "a.txt": 1 }),
      counts: new Map(),
      until: "2026-11-01",
      window: 30,
    });
    expect(hotspotsText(result, sha(0))).toBe(
      `hotspots: 2026-10-03 to 2026-11-01 (30 days) at ${sha(0).slice(0, 7)}: 0 changes, 0 files\n`,
    );
  });
});
