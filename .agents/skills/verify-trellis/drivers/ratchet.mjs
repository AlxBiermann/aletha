// Driver of features/ratchet.md: `trellis ratchet check|update`. Contract: ../SKILL.md.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, expectExact, expectRun, withFixtures } from "../scripts/drive.mjs";

const MESSAGE = "'total' is never reassigned. Use 'const' instead.";

export const fixtures = [
  "ratchet/two-violations.json",
  "ratchet/three-violations.json",
  "ratchet/one-violation.json",
  "ratchet/parse-error.json",
];

export default function drive() {
  withFixtures(["ratchet"], (dir) => {
    const baseline = join(dir, ".trellis/baseline.json");
    const expectBaseline = (label, expected) => {
      const actual = readFileSync(baseline, "utf8");
      if (actual !== expected) {
        throw new DriveFailure(`${label}: baseline changed:\n${actual}`);
      }
      console.log(`## ${label}\nok\n`);
    };
    expectRun({
      label: "update --init writes the default baseline from the two-violation fixture",
      args: ["ratchet", "update", "--init", "--eslint-json", "two-violations.json"],
      cwd: dir,
      exit: 0,
      includes: ["wrote .trellis/baseline.json, 2 violation(s) in 2 file(s)"],
    });
    const initial = readFileSync(baseline, "utf8");
    process.stdout.write(`$ cat .trellis/baseline.json\n${initial}\n`);
    expectExact({
      label: "check accepts the counts the baseline was made from and prints no message lines",
      args: ["ratchet", "check", "--eslint-json", "two-violations.json"],
      cwd: dir,
      exit: 0,
      out: "ratchet ok: 3 file(s) linted, 2 violation(s) within the baseline .trellis/baseline.json\n",
    });
    expectRun({
      label:
        "check rejects a new violation, names its file, rule and counts, and shows its message",
      args: ["ratchet", "check", "--eslint-json", "three-violations.json"],
      cwd: dir,
      exit: 1,
      includes: [
        `src/c.ts: prefer-const 1 > 0 allowed\n  src/c.ts:2:5 ${MESSAGE}\nratchet check failed`,
        "fix: fix the new violation at its cause; the baseline only shrinks",
      ],
    });
    expectRun({
      label: "update refuses a grown count and shows its message",
      args: ["ratchet", "update", "--eslint-json", "three-violations.json"],
      cwd: dir,
      exit: 1,
      includes: [
        `src/c.ts: prefer-const 1 > 0 allowed\n  src/c.ts:2:5 ${MESSAGE}\n`,
        "nothing written to .trellis/baseline.json",
      ],
    });
    expectBaseline("the refused update left the baseline byte-identical", initial);
    // Seven messages of one rule in one file, out of file order: the first five by line, then
    // column, and a count of the rest.
    const three = JSON.parse(readFileSync(join(dir, "three-violations.json"), "utf8"));
    const [template] = three[2].messages;
    const spots = [
      [9, 1],
      [2, 5],
      [7, 3],
      [2, 1],
      [11, 2],
      [4, 8],
      [13, 1],
    ];
    three[2].messages = spots.map(([line, column]) => ({ ...template, line, column }));
    writeFileSync(join(dir, "seven.json"), JSON.stringify(three));
    expectRun({
      label: "check lists at most five messages per offender, in file order, then the rest's count",
      args: ["ratchet", "check", "--eslint-json", "seven.json"],
      cwd: dir,
      exit: 1,
      includes: [
        "src/c.ts: prefer-const 7 > 0 allowed\n" +
          [
            [2, 1],
            [2, 5],
            [4, 8],
            [7, 3],
            [9, 1],
          ]
            .map(([line, column]) => `  src/c.ts:${line}:${column} ${MESSAGE}\n`)
            .join("") +
          "  … 2 more\nratchet check failed",
      ],
    });
    expectRun({
      label: "check fails on a parse error (no rule id)",
      args: ["ratchet", "check", "--eslint-json", "parse-error.json"],
      cwd: dir,
      exit: 1,
      includes: ["src/c.ts:4:12 no rule id: Parsing error", "fix: a message without a rule id"],
    });
    expectRun({
      label: "update --init refuses an existing baseline",
      args: ["ratchet", "update", "--init", "--eslint-json", "one-violation.json"],
      cwd: dir,
      exit: 1,
      includes: [".trellis/baseline.json exists"],
    });
    // ESLint writes absolute paths under its working directory, symlinks resolved.
    const real = realpathSync(dir);
    const absolute = (name, outside = "") =>
      JSON.stringify(
        JSON.parse(readFileSync(join(dir, name), "utf8")).map((result) => ({
          ...result,
          filePath: join(outside || real, result.filePath),
        })),
      );
    writeFileSync(join(dir, "absolute-one.json"), absolute("one-violation.json"));
    writeFileSync(join(dir, "outside.json"), absolute("one-violation.json", "/elsewhere"));
    expectRun({
      label: "absolute paths outside the working directory are rejected",
      args: ["ratchet", "check", "--eslint-json", "outside.json"],
      cwd: dir,
      exit: 1,
      includes: ["file(s) outside the working directory", '  "/elsewhere/src/a.ts"'],
    });
    expectRun({
      label: "absolute paths under the working directory count as repo-relative ones",
      args: ["ratchet", "check", "--eslint-json", "absolute-one.json"],
      cwd: dir,
      exit: 0,
      includes: ["1 violation(s) within the baseline", "1 count(s) below it"],
    });
    expectRun({
      label: "update lowers the baseline to the fixed state",
      args: ["ratchet", "update", "--eslint-json", "absolute-one.json"],
      cwd: dir,
      exit: 0,
      includes: ["lowered: src/a.ts: no-unused-vars 1 → 0", "1 count(s) lowered"],
    });
    expectBaseline(
      "the baseline now holds only the remaining violation",
      '{\n  "schema": 1,\n  "counts": {\n    "src/b.ts": {\n      "eqeqeq": 1\n    }\n  }\n}\n',
    );
  });
}
