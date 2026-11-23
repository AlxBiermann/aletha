// Driver of features/ratchet.md: `trellis ratchet check|update`. Contract: ../SKILL.md.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  expectExact,
  expectRun,
  git,
  initGitRepo,
  withFixtures,
} from "../scripts/drive.mjs";

const MESSAGE = "'total' is never reassigned. Use 'const' instead.";
const BASELINE = ".trellis/baseline.json";
const BASE = "refs/remotes/origin/main";
const ADMIT = "--admit-new-rules";
const NEW_NOTE =
  "new rule(s) unknown to the baseline: prefer-const; a rule just turned on enters it only with " +
  "`trellis ratchet update --admit-new-rules`, in a change the owner merges";

export const fixtures = [
  "ratchet/two-violations.json",
  "ratchet/three-violations.json",
  "ratchet/one-violation.json",
  "ratchet/parse-error.json",
  "ratchet/existing-rule-new-file.json",
];

/** Asserts that the baseline in `dir` holds exactly `expected`. */
function expectBaseline(dir, label, expected) {
  const actual = readFileSync(join(dir, BASELINE), "utf8");
  if (actual !== expected) throw new DriveFailure(`${label}: baseline changed:\n${actual}`);
  console.log(`## ${label}\nok\n`);
}

/** `check` and `update` without the admission flag, from `--init` to a lowered baseline. */
function driveCounts(dir) {
  expectRun({
    label: "update --init writes the default baseline from the two-violation fixture",
    args: ["ratchet", "update", "--init", "--eslint-json", "two-violations.json"],
    cwd: dir,
    exit: 0,
    includes: ["wrote .trellis/baseline.json, 2 violation(s) in 2 file(s)"],
  });
  const initial = readFileSync(join(dir, BASELINE), "utf8");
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
      "check rejects a new violation, names its file, rule and counts, shows its message, and names the admission flag for its unknown rule",
    args: ["ratchet", "check", "--eslint-json", "three-violations.json"],
    cwd: dir,
    exit: 1,
    includes: [
      `src/c.ts: prefer-const 1 > 0 allowed\n  src/c.ts:2:5 ${MESSAGE}\nratchet check failed`,
      `fix: fix the new violation at its cause; the baseline only shrinks\n${NEW_NOTE}\n`,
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
  expectBaseline(dir, "the refused update left the baseline byte-identical", initial);
  driveMessages(dir);
  driveRejects(dir);
  drivePaths(dir);
}

/** Seven messages of one rule in one file, out of file order: five by position, then a count. */
function driveMessages(dir) {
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
  const shown = [
    [2, 1],
    [2, 5],
    [4, 8],
    [7, 3],
    [9, 1],
  ];
  expectRun({
    label: "check lists at most five messages per offender, in file order, then the rest's count",
    args: ["ratchet", "check", "--eslint-json", "seven.json"],
    cwd: dir,
    exit: 1,
    includes: [
      "src/c.ts: prefer-const 7 > 0 allowed\n" +
        shown.map(([line, column]) => `  src/c.ts:${line}:${column} ${MESSAGE}\n`).join("") +
        "  … 2 more\nratchet check failed",
    ],
  });
}

/** A parse error and a second `--init` are refused. */
function driveRejects(dir) {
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
}

/**
 * ESLint writes absolute paths under its working directory, symlinks resolved: accepted there,
 * rejected outside; then `update` lowers the baseline and keeps the fixed rule under `cleared`.
 */
function drivePaths(dir) {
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
    dir,
    "the baseline holds the remaining violation and keeps the fixed rule known under cleared",
    '{\n  "schema": 1,\n  "counts": {\n    "src/b.ts": {\n      "eqeqeq": 1\n    }\n  },\n' +
      '  "cleared": [\n    "no-unused-vars"\n  ]\n}\n',
  );
}

/** `--admit-new-rules` on `update` and on `check --base`: what enters, what never does. */
function driveAdmission(dir) {
  expectRun({
    label: "admission: update --init on the two-violation fixture",
    args: ["ratchet", "update", "--init", "--eslint-json", "two-violations.json"],
    cwd: dir,
    exit: 0,
    includes: ["2 violation(s) in 2 file(s)"],
  });
  const initial = readFileSync(join(dir, BASELINE), "utf8");
  expectExact({
    label:
      "admission refuses the whole run when a known rule (eqeqeq) grows next to a new one, admitting nothing",
    args: ["ratchet", "update", ADMIT, "--eslint-json", "existing-rule-new-file.json"],
    cwd: dir,
    exit: 1,
    out:
      "src/c.ts: eqeqeq 1 > 0 allowed\n" +
      "  src/c.ts:4:11 Expected '===' and instead saw '=='.\n" +
      "ratchet update refused: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
      "fix: fix the new violation at its cause; the baseline only shrinks\n" +
      `ratchet update: nothing written to ${BASELINE}\n`,
  });
  expectBaseline(dir, "the refused admission left the baseline byte-identical", initial);
  initGitRepo(dir);
  git(["update-ref", BASE, "HEAD"], dir);
  console.log(`$ git init, commit the baseline, update-ref ${BASE}\n`);
  expectExact({
    label: "admission writes the counts of a rule the baseline does not know and names them",
    args: ["ratchet", "update", ADMIT, "--eslint-json", "three-violations.json"],
    cwd: dir,
    exit: 0,
    out:
      "admitted: prefer-const 1 count(s) in 1 file(s)\n" +
      `ratchet update: wrote ${BASELINE}, 0 count(s) lowered, 1 new rule(s) admitted, 3 violation(s) remain\n`,
  });
  const admitted = readFileSync(join(dir, BASELINE), "utf8");
  expectExact({
    label: "a second admission finds no new rule, refuses and writes nothing",
    args: ["ratchet", "update", ADMIT, "--eslint-json", "three-violations.json"],
    cwd: dir,
    exit: 1,
    out:
      "ratchet update --admit-new-rules: no new rule: every rule in three-violations.json is known " +
      `to ${BASELINE}; nothing written (\`trellis ratchet update\` lowers counts)\n`,
  });
  expectBaseline(dir, "the second admission left the baseline byte-identical", admitted);
  driveAdmissionAtBase(dir);
  driveCleared(dir);
}

/** `check --base` judges the admitted rule against the base's baseline, with and without the flag. */
function driveAdmissionAtBase(dir) {
  expectRun({
    label: "check --base without the flag refuses the admitted rule and names the flag",
    args: ["ratchet", "check", "--eslint-json", "three-violations.json", "--base", BASE],
    cwd: dir,
    exit: 1,
    includes: [
      `src/c.ts: prefer-const 1 > 0 allowed on ${BASE}\n`,
      `new rule(s) unknown to ${BASE}'s baseline: prefer-const; a rule just turned on is admitted only with \`--admit-new-rules\``,
    ],
  });
  expectExact({
    label: "check --base --admit-new-rules accepts a rule the base does not know and reports it",
    args: ["ratchet", "check", "--eslint-json", "three-violations.json", "--base", BASE, ADMIT],
    cwd: dir,
    exit: 0,
    out:
      `ratchet ok: 3 file(s) linted, 3 violation(s) within the baseline ${BASELINE}\n` +
      `ratchet base: new rule prefer-const admitted: 1 count(s) in 1 file(s), not in ${BASE}'s baseline\n` +
      `ratchet base ok: ${BASELINE} is within ${BASE}\n`,
  });
  expectExact({
    label: "check --admit-new-rules without --base is a usage error",
    args: ["ratchet", "check", "--eslint-json", "three-violations.json", ADMIT],
    cwd: dir,
    exit: 1,
    out:
      "ratchet check: --admit-new-rules needs --base <ref>; check alone compares with the working " +
      "baseline, which `trellis ratchet update --admit-new-rules` writes\n",
  });
}

/** A rule whose last count is fixed stays known under `cleared`, so it is never admitted again. */
function driveCleared(dir) {
  expectRun({
    label: "update lowers the admitted rule to zero",
    args: ["ratchet", "update", "--eslint-json", "two-violations.json"],
    cwd: dir,
    exit: 0,
    includes: ["lowered: src/c.ts: prefer-const 1 → 0"],
  });
  const cleared =
    '{\n  "schema": 1,\n  "counts": {\n    "src/a.ts": {\n      "no-unused-vars": 1\n    },\n' +
    '    "src/b.ts": {\n      "eqeqeq": 1\n    }\n  },\n  "cleared": [\n    "prefer-const"\n  ]\n}\n';
  expectBaseline(dir, "the baseline keeps prefer-const known under cleared", cleared);
  expectRun({
    label: "admission refuses the cleared rule: it is known, not new",
    args: ["ratchet", "update", ADMIT, "--eslint-json", "three-violations.json"],
    cwd: dir,
    exit: 1,
    includes: ["src/c.ts: prefer-const 1 > 0 allowed\n", "nothing written"],
  });
  expectBaseline(
    dir,
    "the refused admission of a cleared rule left the baseline as it was",
    cleared,
  );
}

export default function drive() {
  withFixtures(["ratchet", "ratchet"], (counts, admission) => {
    driveCounts(counts);
    driveAdmission(admission);
  });
}
