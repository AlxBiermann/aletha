// Driver of features/ratchet.md: `aletha ratchet`. Contract: ../SKILL.md.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  expectExact,
  expectRun,
  git,
  gitAt,
  initGitRepo,
  makeTempDir,
  node,
  withFixtures,
} from "../scripts/drive.mjs";

const MESSAGE = "'total' is never reassigned. Use 'const' instead.";
const BASELINE = ".aletha/baseline.json";
const BASE = "refs/remotes/origin/main";
const ADMIT = "--admit-new-rules";
const NEW_NOTE =
  "new rule(s) unknown to the baseline: prefer-const; a rule just turned on enters it only with " +
  "`aletha ratchet update --admit-new-rules`, in a change the owner merges";

export const fixtures = [
  "ratchet/two-violations.json",
  "ratchet/three-violations.json",
  "ratchet/one-violation.json",
  "ratchet/parse-error.json",
  "ratchet/existing-rule-new-file.json",
  "ratchet/measured.json",
  "ratchet/measured-complexity-grown.json",
  "ratchet/measured-lines-grown.json",
  "ratchet/measured-shrunk.json",
  "ratchet/measured-unreadable.json",
  "ratchet/baseline-measured.json",
  "ratchet/baseline-measured-v1.json",
  "ratchet/sarif-two.json",
  "ratchet/sarif-three.json",
  "ratchet/admit-before.json",
  "ratchet/admit-after.json",
];
const GROWN =
  "src/a.js: complexity value 14 > 13 allowed\n" +
  "  src/a.js:3:1 Function 'run' has a complexity of 14. Maximum allowed is 10.\n";
const FIX_VALUE =
  "fix: an existing violation grew: bring the function or file back to its recorded value or " +
  "below; the baseline only shrinks\n";

/** Asserts that the baseline in `dir` holds exactly `expected`. */
function expectBaseline(dir, label, expected) {
  const actual = readFileSync(join(dir, BASELINE), "utf8");
  if (actual !== expected) throw new DriveFailure(`${label}: baseline changed:\n${actual}`);
  console.log(`## ${label}\nok\n`);
}

/** Local mode: both inputs are in the local folder, but the reported files belong to cwd. */
function driveExternal(folder) {
  const cwd = makeTempDir();
  const baseline = join(folder, "local", BASELINE);
  const run = (action, report, exit, ...includes) =>
    expectRun({
      label: `local mode: ${action} with external report ${report} and baseline`,
      args: [
        "ratchet",
        ...action.split(" "),
        "--eslint-json",
        join(folder, `${report}.json`),
        "--baseline",
        baseline,
      ],
      cwd,
      exit,
      includes,
    });
  run("update --init", "two-violations", 0, `wrote ${baseline}, 2 violation(s)`);
  run("check", "two-violations", 0, `within the baseline ${baseline}`);
  run("check", "three-violations", 1, "src/c.ts: prefer-const 1 > 0 allowed", MESSAGE);
  run("update", "one-violation", 0, "lowered: src/a.ts: no-unused-vars 1 → 0");
  run("check", "two-violations", 1, "src/a.ts: no-unused-vars 1 > 0 allowed");
}

/** `check` and `update` without the admission flag, from `--init` to a lowered baseline. */
function driveCounts(dir) {
  expectRun({
    label: "update --init writes the default baseline from the two-violation fixture",
    args: ["ratchet", "update", "--init", "--eslint-json", "two-violations.json"],
    cwd: dir,
    exit: 0,
    includes: ["wrote .aletha/baseline.json, 2 violation(s) in 2 file(s)"],
  });
  const initial = readFileSync(join(dir, BASELINE), "utf8");
  process.stdout.write(`$ cat .aletha/baseline.json\n${initial}\n`);
  expectExact({
    label: "check accepts the counts the baseline was made from and prints no message lines",
    args: ["ratchet", "check", "--eslint-json", "two-violations.json"],
    cwd: dir,
    exit: 0,
    out: "ratchet ok: 3 file(s) linted, 2 violation(s) within the baseline .aletha/baseline.json\n",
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
      "nothing written to .aletha/baseline.json",
    ],
  });
  expectBaseline(dir, "the refused update left the baseline byte-identical", initial);
  driveFiles(dir);
  driveMessages(dir);
  driveRejects(dir);
  drivePaths(dir);
}

/**
 * `check --files` on the baseline of `two-violations.json`: `three-violations.json` grows only
 * `src/c.ts`, so `src/a.ts` alone passes and `src/c.ts` fails with nothing about other files or
 * slack; `--base` is refused.
 */
function driveFiles(dir) {
  const args = ["ratchet", "check", "--files"];
  expectExact({
    label:
      "ratchet check --files: a listed file at its baseline passes; the grown file is not listed",
    args: [...args, "src/a.ts", "--eslint-json", "three-violations.json"],
    cwd: dir,
    exit: 0,
    out: "ratchet check ok: 1 file(s) at or below the baseline\n",
  });
  expectExact({
    label: "ratchet check --files: a listed file above its baseline fails, only what is above it",
    args: [...args, "src/c.ts", "src/a.ts", "--eslint-json", "three-violations.json"],
    cwd: dir,
    exit: 1,
    out: [
      "src/c.ts: prefer-const 1 > 0 allowed",
      `  src/c.ts:2:5 ${MESSAGE}`,
      "ratchet check failed: 1 count(s) above the baseline, 0 message(s) without a rule id",
      "fix: fix the new violation at its cause; the baseline only shrinks",
      NEW_NOTE,
      "",
    ].join("\n"),
  });
  expectExact({
    label: "ratchet check --files with --base is refused",
    args: [...args, "src/a.ts", "--eslint-json", "two-violations.json", "--base", BASE],
    cwd: dir,
    exit: 1,
    out: "ratchet check: --files and --base exclude each other; --files judges the listed files against their own baseline entries\n",
  });
  expectExact({
    label:
      "ratchet check --files: a linted file without a baseline entry is allowed 0 of each rule",
    args: [...args, "src/c.ts", "--eslint-json", "two-violations.json"],
    cwd: dir,
    exit: 0,
    out: "ratchet check ok: 1 file(s) at or below the baseline\n",
  });
  expectExact({
    label: "ratchet check --files: a listed file ESLint did not lint is refused, not passed",
    args: [...args, "src/typo.ts", "--eslint-json", "two-violations.json"],
    cwd: dir,
    exit: 1,
    out: 'ratchet check: --files: not among the files ESLint linted (a typo, a directory, or a file the ESLint run left out); lint each listed file\n  "src/typo.ts"\n',
  });
  expectExact({
    label: "ratchet check --files: a path outside the working directory is refused",
    args: [...args, "../x.ts", "--eslint-json", "two-violations.json"],
    cwd: dir,
    exit: 1,
    out: 'ratchet check: --files: path(s) not inside the working directory; run aletha from the directory ESLint ran in\n  "../x.ts"\n',
  });
  expectExact({
    label: "ratchet check --files with --admit-new-rules is refused",
    args: [...args, "src/a.ts", "--eslint-json", "two-violations.json", ADMIT],
    cwd: dir,
    exit: 1,
    out: "ratchet check: --files and --admit-new-rules exclude each other; --files judges the listed files against their own baseline entries\n",
  });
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
    includes: [".aletha/baseline.json exists"],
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
    '{\n  "schema": 2,\n  "counts": {\n    "src/b.ts": {\n      "eqeqeq": 1\n    }\n  },\n' +
      '  "values": {},\n  "cleared": [\n    "no-unused-vars"\n  ]\n}\n',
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
      `to ${BASELINE}; nothing written (\`aletha ratchet update\` lowers counts)\n`,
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
      "baseline, which `aletha ratchet update --admit-new-rules` writes\n",
  });
  driveIfChanged(dir);
}

const IF_CHANGED = "--admit-new-rules-if-changed";
const THREE_AT_BASE = ["ratchet", "check", "--eslint-json", "three-violations.json", "--base"];

/**
 * `check --base --admit-new-rules-if-changed`: admits the new rule only when a listed path differs
 * from the merge base (an untracked file, a rename, a deletion count), never without a merge base,
 * never a known rule's rise; then the usage refusals.
 */
function driveIfChanged(dir) {
  expectRun({
    label: "if-changed: a listed path absent on both sides is unchanged, so nothing is admitted",
    args: [...THREE_AT_BASE, BASE, IF_CHANGED, "eslint.config.js"],
    cwd: dir,
    exit: 1,
    includes: [
      `src/c.ts: prefer-const 1 > 0 allowed on ${BASE}\n`,
      "a rule just turned on is admitted only along with a change to eslint.config.js, in a change the owner merges\n",
    ],
  });
  writeFileSync(join(dir, "eslint.config.js"), "export default [];\n");
  console.log("$ echo 'export default [];' > eslint.config.js   (untracked)\n");
  expectExact({
    label: "if-changed: the listed path differs from the merge base, so the new rule is admitted",
    args: [...THREE_AT_BASE, BASE, IF_CHANGED, "package.json", "eslint.config.js"],
    cwd: dir,
    exit: 0,
    out:
      `ratchet ok: 3 file(s) linted, 3 violation(s) within the baseline ${BASELINE}\n` +
      `ratchet base: eslint.config.js differs from the merge base with ${BASE}: new rules are admitted\n` +
      `ratchet base: new rule prefer-const admitted: 1 count(s) in 1 file(s), not in ${BASE}'s baseline\n` +
      `ratchet base ok: ${BASELINE} is within ${BASE}\n`,
  });
  const date = "2026-01-01T00:00:00Z";
  const tree = gitAt(["rev-parse", "HEAD^{tree}"], dir, date);
  gitAt(
    ["update-ref", "refs/unrelated", gitAt(["commit-tree", tree, "-m", "x"], dir, date)],
    dir,
    date,
  );
  console.log("$ git update-ref refs/unrelated <a root commit unrelated to HEAD>\n");
  expectRun({
    label: "if-changed: without a merge base nothing is admitted, and the first line says so",
    args: [...THREE_AT_BASE, "refs/unrelated", IF_CHANGED, "eslint.config.js"],
    cwd: dir,
    exit: 1,
    includes: [
      "ratchet base: no merge base of HEAD and refs/unrelated: new rules are not admitted\nsrc/c.ts: prefer-const 1 > 0 allowed on refs/unrelated\n",
    ],
  });
  driveIfChangedMoves(dir);
  driveIfChangedRefusals(dir);
}

/** A rename and a deletion count as changed; a known rule's rise fails with a changed path. */
function driveIfChangedMoves(dir) {
  const admitted = (paths, verb) =>
    `ratchet ok: 3 file(s) linted, 3 violation(s) within the baseline ${BASELINE}\n` +
    `ratchet base: ${paths} ${verb} from the merge base with ${BASE}: new rules are admitted\n` +
    `ratchet base: new rule prefer-const admitted: 1 count(s) in 1 file(s), not in ${BASE}'s baseline\n` +
    `ratchet base ok: ${BASELINE} is within ${BASE}\n`;
  git(["mv", "one-violation.json", "moved.json"], dir);
  console.log("$ git mv one-violation.json moved.json\n");
  expectExact({
    label: "if-changed: both sides of a rename differ from the merge base",
    args: [...THREE_AT_BASE, BASE, IF_CHANGED, "one-violation.json", "moved.json"],
    cwd: dir,
    exit: 0,
    out: admitted("one-violation.json, moved.json", "differ"),
  });
  git(["mv", "moved.json", "one-violation.json"], dir);
  rmSync(join(dir, "parse-error.json"));
  console.log("$ git mv moved.json one-violation.json; rm parse-error.json\n");
  expectExact({
    label: "if-changed: a deleted path differs from the merge base",
    args: [...THREE_AT_BASE, BASE, IF_CHANGED, "parse-error.json"],
    cwd: dir,
    exit: 0,
    out: admitted("parse-error.json", "differs"),
  });
  git(["checkout", "--", "parse-error.json"], dir);
  mkdirSync(join(dir, "crates/a"), { recursive: true });
  writeFileSync(join(dir, "crates/a/Cargo.toml"), '[lints.clippy]\nall = "warn"\n');
  console.log("$ echo '[lints.clippy]…' > crates/a/Cargo.toml   (untracked)\n");
  expectExact({
    label: "if-changed: a glob admits on a change to a nested file it matches",
    args: [...THREE_AT_BASE, BASE, IF_CHANGED, ":(glob)**/Cargo.toml"],
    cwd: dir,
    exit: 0,
    out: admitted(":(glob)**/Cargo.toml", "differs"),
  });
  expectRun({
    label: "if-changed: without :(glob) the same text is a literal path, absent here",
    args: [...THREE_AT_BASE, BASE, IF_CHANGED, "**/Cargo.toml"],
    cwd: dir,
    exit: 1,
    includes: ["is admitted only along with a change to **/Cargo.toml, in a change"],
  });
  rmSync(join(dir, "crates"), { recursive: true });
  const written = readFileSync(join(dir, BASELINE), "utf8");
  const known = ["--eslint-json", "existing-rule-new-file.json"];
  expectRun({
    label:
      "if-changed: a baseline initialised with an eqeqeq in src/c.ts stands in for a raised one",
    args: ["ratchet", "update", "--init", ...known, "--baseline", "raised.json"],
    cwd: dir,
    exit: 0,
    includes: ["4 violation(s) in 3 file(s)"],
  });
  writeFileSync(join(dir, BASELINE), readFileSync(join(dir, "raised.json"), "utf8"));
  expectExact({
    label: "if-changed: a known rule's rise fails even when a listed path differs",
    args: ["ratchet", "check", ...known, "--base", BASE, IF_CHANGED, "eslint.config.js"],
    cwd: dir,
    exit: 1,
    out:
      `ratchet base: eslint.config.js differs from the merge base with ${BASE}: new rules are admitted\n` +
      `src/c.ts: eqeqeq 1 > 0 allowed on ${BASE}\n` +
      `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
      "fix: the baseline only shrinks: restore these counts from the base and fix the violations " +
      "instead; raising the baseline is an owner decision\n",
  });
  writeFileSync(join(dir, BASELINE), written);
}

/** Each usage refusal of `--admit-new-rules-if-changed` prints exactly its line. */
function driveIfChangedRefusals(dir) {
  expectExact({
    label: "if-changed: without --base it is a usage error",
    args: [
      "ratchet",
      "check",
      "--eslint-json",
      "three-violations.json",
      IF_CHANGED,
      "eslint.config.js",
    ],
    cwd: dir,
    exit: 1,
    out: `ratchet check: ${IF_CHANGED} needs --base <ref>; it compares the listed paths with the merge base of HEAD and <ref>\n`,
  });
  expectExact({
    label:
      "if-changed: a path or glob outside the working directory, one for everything in it, other pathspec magic and one starting with - are refused",
    args: [
      ...THREE_AT_BASE,
      BASE,
      IF_CHANGED,
      "../eslint.config.js",
      ".",
      ":(glob)**",
      ":(glob)../*.js",
      ":!x",
      `${IF_CHANGED}=-x`,
    ],
    cwd: dir,
    exit: 1,
    out:
      `ratchet check: ${IF_CHANGED}: path(s) empty, starting with -, absolute, the working directory itself or outside it; list paths below it, or globs as :(glob)<pattern>, the only pathspec magic taken\n` +
      '  "../eslint.config.js"\n  "."\n  ":(glob)**"\n  ":(glob)../*.js"\n  ":!x"\n  "-x"\n',
  });
  const clashes = [
    [[ADMIT], "--admit-new-rules admits new rules whatever the change"],
    [
      ["--admit-from", "two-violations.json"],
      "--admit-from admits what the config change adds, new rules included",
    ],
    [["--files", "src/a.ts"], "--files judges the listed files against their own baseline entries"],
  ];
  for (const [extra, why] of clashes) {
    expectExact({
      label: `if-changed: next to ${extra[0]} it is refused`,
      args: [...THREE_AT_BASE, BASE, ...extra, IF_CHANGED, "eslint.config.js"],
      cwd: dir,
      exit: 1,
      out: `ratchet: ${IF_CHANGED} and ${extra[0]} exclude each other; ${why}\n`,
    });
  }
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
    '{\n  "schema": 2,\n  "counts": {\n    "src/a.ts": {\n      "no-unused-vars": 1\n    },\n' +
    '    "src/b.ts": {\n      "eqeqeq": 1\n    }\n  },\n  "values": {},\n' +
    '  "cleared": [\n    "prefer-const"\n  ]\n}\n';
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

/** Measured values in a schema 2 baseline: a grown one is refused, a lowered one written. */
function driveMeasured(dir) {
  const check = (name) => ["ratchet", "check", "--eslint-json", name];
  const update = (name) => ["ratchet", "update", "--eslint-json", name];
  expectRun({
    label: "measured: update --init writes schema 2 with the value of each threshold violation",
    args: [...update("measured.json"), "--init"],
    cwd: dir,
    exit: 0,
    includes: ["wrote .aletha/baseline.json, 4 violation(s) in 3 file(s)"],
  });
  const initial = readFileSync(join(dir, "baseline-measured.json"), "utf8");
  process.stdout.write(`$ cat .aletha/baseline.json\n${initial}\n`);
  expectBaseline(
    dir,
    "the written baseline equals fixtures/ratchet/baseline-measured.json",
    initial,
  );
  expectExact({
    label: "measured: check refuses a function whose complexity grew while its count stayed 1",
    args: check("measured-complexity-grown.json"),
    cwd: dir,
    exit: 1,
    out:
      GROWN +
      "ratchet check failed: 0 count(s) above the baseline, 0 message(s) without a rule id, 1 measured value(s) above the baseline\n" +
      FIX_VALUE,
  });
  expectRun({
    label: "measured: check refuses a file that grew by ten lines",
    args: check("measured-lines-grown.json"),
    cwd: dir,
    exit: 1,
    includes: ["src/big.js: max-lines value 694 > 684 allowed\n"],
  });
  expectRun({
    label: "measured: update refuses the grown value",
    args: update("measured-complexity-grown.json"),
    cwd: dir,
    exit: 1,
    includes: [GROWN, "nothing written to .aletha/baseline.json"],
  });
  expectBaseline(dir, "the refused update left the baseline byte-identical", initial);
  expectExact({
    label: "measured: a message of a measured rule without a readable number is refused",
    args: check("measured-unreadable.json"),
    cwd: dir,
    exit: 1,
    out: "ratchet: cannot read the measured value of complexity in src/a.js:3: \"Function 'run' is too complex.\"\n",
  });
  expectRun({
    label: "measured: a value below the baseline is reported until the baseline is lowered",
    args: check("measured-shrunk.json"),
    cwd: dir,
    exit: 0,
    includes: ["4 violation(s) within the baseline", "; 1 count(s) below it"],
  });
  expectRun({
    label: "measured: update lowers the value",
    args: update("measured-shrunk.json"),
    cwd: dir,
    exit: 0,
    includes: ["lowered: src/a.js: complexity value 13 → 12\n", "1 measured value(s) lowered"],
  });
  expectBaseline(dir, "the baseline holds the lowered value", initial.replace("[13]", "[12]"));
  driveSchema1(dir, initial);
}

/** A schema 1 baseline: judged by counts with a notice, until `update --measure` writes values. */
function driveSchema1(dir, measured) {
  const v1 = ["--baseline", "baseline-measured-v1.json"];
  const grown = ["ratchet", "check", "--eslint-json", "measured-complexity-grown.json", ...v1];
  expectExact({
    label: "schema 1: check judges by counts, so the grown value passes, and names --measure",
    args: grown,
    cwd: dir,
    exit: 0,
    out:
      "ratchet: baseline-measured-v1.json is schema 1 and holds no measured values: an existing " +
      "violation can still grow; write them with `aletha ratchet update --eslint-json <file> --measure`\n" +
      "ratchet ok: 3 file(s) linted, 4 violation(s) within the baseline baseline-measured-v1.json\n",
  });
  expectExact({
    label: "schema 1: update --measure writes schema 2 with the values of the lint run",
    args: ["ratchet", "update", "--measure", "--eslint-json", "measured.json", ...v1],
    cwd: dir,
    exit: 0,
    out: "ratchet update: wrote baseline-measured-v1.json, 0 count(s) lowered, 3 measured value(s) written (schema 2), 4 violation(s) remain\n",
  });
  const written = readFileSync(join(dir, "baseline-measured-v1.json"), "utf8");
  if (written !== measured) throw new DriveFailure(`update --measure wrote:\n${written}`);
  console.log("## the measured baseline equals fixtures/ratchet/baseline-measured.json\nok\n");
  expectRun({
    label: "schema 2 after --measure: the same grown value is now refused",
    args: grown,
    cwd: dir,
    exit: 1,
    includes: [GROWN, FIX_VALUE],
  });
}

/** SARIF logs next to or instead of ESLint: `<tool>/<rule>` ids, one baseline, `--files` refused. */
function driveSarif(dir) {
  const all = ["--eslint-json", "two-violations.json", "--sarif", "sarif-two.json"];
  expectExact({
    label:
      "sarif: update --init writes the ESLint report's and the SARIF log's counts into one baseline",
    args: ["ratchet", "update", "--init", ...all],
    cwd: dir,
    exit: 0,
    out: "ratchet update --init: wrote .aletha/baseline.json, 4 violation(s) in 4 file(s)\n",
  });
  const written = JSON.parse(readFileSync(join(dir, BASELINE), "utf8"));
  const expected = {
    "app/db.py": { "ruff/F401": 1 },
    "app/main.py": { "ruff/C901": 1 },
    "src/a.ts": { "no-unused-vars": 1 },
    "src/b.ts": { eqeqeq: 1 },
  };
  if (JSON.stringify(written.counts) !== JSON.stringify(expected)) {
    throw new DriveFailure(
      `sarif: the baseline counts are not the expected ones:\n${JSON.stringify(written.counts)}`,
    );
  }
  console.log(`## sarif: the baseline holds ruff/C901 and ruff/F401 next to ESLint's rules\nok\n`);
  expectExact({
    label: "sarif: check refuses a new violation in the SARIF log, named as ruff/C901",
    args: [
      "ratchet",
      "check",
      "--eslint-json",
      "two-violations.json",
      "--sarif",
      "sarif-three.json",
    ],
    cwd: dir,
    exit: 1,
    out:
      "app/api.py: ruff/C901 1 > 0 allowed\n" +
      "  app/api.py:22:5 `create` is too complex (12 > 10)\n" +
      "ratchet check failed: 1 count(s) above the baseline, 0 message(s) without a rule id\n" +
      "fix: fix the new violation at its cause; the baseline only shrinks\n",
  });
  expectExact({
    label: "sarif: check --files next to --sarif is refused",
    args: ["ratchet", "check", ...all, "--files", "app/main.py"],
    cwd: dir,
    exit: 1,
    out: "ratchet check: --files and --sarif exclude each other; a SARIF log lists only the files with results, so a file the tool never analysed would pass as clean\n",
  });
}

const ADMIT_FROM = ["--admit-from", "admit-before.json"];
const ADMITTED_BY_CONFIG =
  "admitted by the config change: src/a.js: complexity 1 → 2\n" +
  "admitted by the config change: src/a.test.js: max-lines 0 → 1\n" +
  "admitted by the config change: src/c.js: no-var 0 → 1\n" +
  "admitted by the config change: src/a.js: complexity value 11\n";

/** Writes `name` in `dir`: the ESLint report `from` after the code grew under either config. */
function codeGrew(dir, from, name) {
  const results = JSON.parse(readFileSync(join(dir, from), "utf8"));
  const c = results.find(({ filePath }) => filePath === "src/c.js");
  c.messages.push({ ...c.messages.find(({ ruleId }) => ruleId === "eqeqeq"), line: 6 });
  writeFileSync(join(dir, name), JSON.stringify(results));
}

/**
 * `--admit-from`: a config change (complexity 12 → 10, `max-lines` 600 for test files, `no-var`
 * on) admits per file and rule only what the previous config's run of the same tree lacks.
 */
function driveAdmitFrom(dir) {
  expectRun({
    label: "admit-from: update --init from the previous config's run",
    args: ["ratchet", "update", "--init", "--eslint-json", "admit-before.json"],
    cwd: dir,
    exit: 0,
    includes: ["4 violation(s) in 3 file(s)"],
  });
  initGitRepo(dir);
  git(["update-ref", BASE, "HEAD"], dir);
  console.log(`$ git init, commit the baseline, update-ref ${BASE}\n`);
  expectRun({
    label: "admit-from: plain update refuses the known rule max-lines in a test file",
    args: ["ratchet", "update", "--eslint-json", "admit-after.json"],
    cwd: dir,
    exit: 1,
    includes: ["src/a.test.js: max-lines 1 > 0 allowed\n", "nothing written"],
  });
  expectExact({
    label: "admit-from: update --admit-from writes the counts and values the config change adds",
    args: ["ratchet", "update", "--eslint-json", "admit-after.json", ...ADMIT_FROM],
    cwd: dir,
    exit: 0,
    out:
      ADMITTED_BY_CONFIG +
      `ratchet update: wrote ${BASELINE}, 0 count(s) lowered, 3 count(s) admitted by the config change, 7 violation(s) remain\n`,
  });
  expectExact({
    label: "admit-from: a second update --admit-from writes nothing",
    args: ["ratchet", "update", "--eslint-json", "admit-after.json", ...ADMIT_FROM],
    cwd: dir,
    exit: 0,
    out: `ratchet update: ${BASELINE} unchanged\n`,
  });
  driveAdmitFromAtBase(dir);
}

/** `check --base --admit-from`, the code-grew refusal, and the usage refusals. */
function driveAdmitFromAtBase(dir) {
  expectExact({
    label: "admit-from: check --base --admit-from passes and names each admission",
    args: ["ratchet", "check", "--eslint-json", "admit-after.json", "--base", BASE, ...ADMIT_FROM],
    cwd: dir,
    exit: 0,
    out:
      `ratchet ok: 4 file(s) linted, 7 violation(s) within the baseline ${BASELINE}\n` +
      ADMITTED_BY_CONFIG.replaceAll("admitted by", "ratchet base: admitted by") +
      `ratchet base ok: ${BASELINE} is within ${BASE}\n`,
  });
  expectRun({
    label: "admit-from: check --base without --admit-from refuses the raised baseline",
    args: ["ratchet", "check", "--eslint-json", "admit-after.json", "--base", BASE],
    cwd: dir,
    exit: 1,
    includes: [`src/a.test.js: max-lines 1 > 0 allowed on ${BASE}\n`],
  });
  codeGrew(dir, "admit-after.json", "grew-after.json");
  codeGrew(dir, "admit-before.json", "grew-before.json");
  const written = readFileSync(join(dir, BASELINE), "utf8");
  expectRun({
    label: "admit-from: update refuses a rise both configs report (the code grew)",
    args: [
      "ratchet",
      "update",
      "--eslint-json",
      "grew-after.json",
      "--admit-from",
      "grew-before.json",
    ],
    cwd: dir,
    exit: 1,
    includes: ["src/c.js: eqeqeq 2 > 1 allowed\n", `nothing written to ${BASELINE}`],
  });
  expectBaseline(dir, "admit-from: the refused update left the baseline byte-identical", written);
  driveAdmitFromBeyond(dir, written);
  driveAdmitFromRefusals(dir);
}

/** `check --base --admit-from` fails a baseline raised beyond the config change; restores `written`. */
function driveAdmitFromBeyond(dir, written) {
  expectRun({
    label: "admit-from: a baseline initialised from the grown run stands in for a hand-raised one",
    args: [
      "ratchet",
      "update",
      "--init",
      "--eslint-json",
      "grew-after.json",
      "--baseline",
      "raised.json",
    ],
    cwd: dir,
    exit: 0,
    includes: ["8 violation(s) in 4 file(s)"],
  });
  writeFileSync(join(dir, BASELINE), readFileSync(join(dir, "raised.json"), "utf8"));
  expectExact({
    label: "admit-from: check --base --admit-from fails a baseline raised beyond the config change",
    args: [
      "ratchet",
      "check",
      "--eslint-json",
      "grew-after.json",
      "--base",
      BASE,
      "--admit-from",
      "grew-before.json",
    ],
    cwd: dir,
    exit: 1,
    out:
      `src/c.js: eqeqeq 2 > 1 allowed on ${BASE}\n` +
      `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
      "fix: the baseline only shrinks: restore these counts from the base and fix the violations " +
      "instead; raising the baseline is an owner decision\n",
  });
  writeFileSync(join(dir, BASELINE), written);
}

/** The usage refusals and the invalid `--admit-from` reports; none writes the baseline. */
function driveAdmitFromRefusals(dir) {
  const written = readFileSync(join(dir, BASELINE), "utf8");
  const after = ["--eslint-json", "admit-after.json"];
  expectExact({
    label: "admit-from: check --admit-from without --base is a usage error",
    args: ["ratchet", "check", ...after, ...ADMIT_FROM],
    cwd: dir,
    exit: 1,
    out: "ratchet check: --admit-from needs --base <ref>; check alone compares with the working baseline, which `aletha ratchet update --admit-from` writes\n",
  });
  const clashes = [
    [
      "update",
      ["--admit-new-rules"],
      "--admit-from admits what the config change adds, new rules included",
    ],
    [
      "check",
      ["--files", "src/a.js"],
      "--files judges the listed files against their own baseline entries",
    ],
    ["update", ["--init"], "--init records every count"],
    ["update", ["--measure"], "admit the config change first, then write the measured values"],
    [
      "update",
      ["--sarif", "sarif-two.json"],
      "the previous config's run covers ESLint only, so every SARIF count would look added",
    ],
  ];
  for (const [action, extra, why] of clashes) {
    expectExact({
      label: `admit-from: --admit-from next to ${extra[0]} is refused`,
      args: ["ratchet", action, ...after, ...extra, ...ADMIT_FROM],
      cwd: dir,
      exit: 1,
      out: `ratchet: --admit-from and ${extra[0]} exclude each other; ${why}\n`,
    });
  }
  writeFileSync(join(dir, "empty.json"), "[]");
  expectExact({
    label: "admit-from: an --admit-from report that is no valid ESLint JSON is refused",
    args: ["ratchet", "update", ...after, "--admit-from", "empty.json"],
    cwd: dir,
    exit: 1,
    out:
      "eslint json invalid: empty.json\n" +
      "  (root): lists no linted file; run eslint with -f json over the files the baseline covers\n",
  });
  const outside = JSON.parse(readFileSync(join(dir, "admit-before.json"), "utf8"));
  outside.push({ filePath: "/elsewhere/x.js", messages: [] });
  writeFileSync(join(dir, "outside.json"), JSON.stringify(outside));
  expectExact({
    label: "admit-from: an --admit-from report naming a file outside the tree is refused",
    args: ["ratchet", "update", ...after, "--admit-from", "outside.json"],
    cwd: dir,
    exit: 1,
    out:
      "eslint json invalid: outside.json: file(s) outside the working directory; run aletha from the directory ESLint ran in\n" +
      '  "/elsewhere/x.js"\n',
  });
  expectBaseline(dir, "admit-from: no refusal touched the baseline", written);
}

/** Produce scratch snapshots in their own checkout and bind the proposal to a config-only commit. */
function driveUpgrade(dir) {
  const scratch = makeTempDir();
  const config = "eslint.config.ratchet.mjs";
  const before = join(scratch, "before.json");
  const first = join(scratch, "static.json");
  const second = join(scratch, "exec.json");
  const init = (path, ...reports) =>
    expectRun({
      label: `plan-upgrade: snapshot ${path}`,
      args: ["ratchet", "update", "--init", "--baseline", path, ...reports],
      cwd: dir,
      exit: 0,
      includes: [`wrote ${path}`],
    });
  init(before, "--eslint-json", "admit-before.json", "--sarif", "sarif-two.json");
  init(BASELINE, "--eslint-json", "admit-before.json", "--sarif", "sarif-two.json");
  const baseline = readFileSync(join(dir, BASELINE), "utf8");
  const policy = {
    schema: 1,
    board: { repo: "example/repo" },
    branchPrefix: "work/",
    wip: { maxInProgress: 1 },
    protectedPaths: [config, ".aletha/ratchet-upgrade.json"],
    autoMerge: { enabled: false, mode: "native", method: "squash" },
  };
  writeFileSync(join(dir, ".aletha/policy.json"), JSON.stringify(policy));
  writeFileSync(join(dir, config), "export default [];\n");
  initGitRepo(dir);
  git(["update-ref", BASE, "HEAD"], dir);
  writeFileSync(join(dir, config), "throw new Error('never load the candidate config');\n");
  git(["commit", "-qam", "tighten lint"], dir);
  init(first, "--eslint-json", "admit-after.json");
  init(second, "--sarif", "sarif-three.json");
  const args = [
    "ratchet",
    "plan-upgrade",
    "--base",
    BASE,
    "--before",
    before,
    "--static",
    first,
    "--exec",
    second,
    "--reason",
    "Review the pinned upgrade",
  ];
  expectRun({
    label: "plan-upgrade: measured ESLint and wider SARIF counts for owner review",
    args,
    cwd: dir,
    exit: 0,
    includes: [
      '"reason": "Review the pinned upgrade"',
      `"path": "${config}"`,
      '"complexity" 1 → 2; added measurements: 11',
      '"ruff/C901" 0 → 1',
    ],
  });
  const planned = node([BIN, ...args], dir);
  if (planned.code !== 0) throw new DriveFailure(`plan-upgrade: ${planned.stderr}`);
  writeFileSync(join(dir, "source.js"), "const mixed = true;\n");
  git(["add", "source.js"], dir);
  git(["commit", "-qm", "mixed change"], dir);
  expectRun({
    label: "plan-upgrade: even one extra source file refuses the whole proposal",
    args,
    cwd: dir,
    exit: 1,
    includes: ["source.js: only edits to existing regular files"],
  });
  expectBaseline(dir, "plan-upgrade: neither invocation touched the baseline", baseline);
  driveReviewed(dir, config, planned.stdout);
}

function driveReviewed(dir, config, proposal) {
  const record = ".aletha/ratchet-upgrade.json";
  git(["switch", "-q", "main"], dir);
  writeFileSync(join(dir, record), proposal);
  git(["add", record], dir);
  git(["commit", "-qm", "approve the proposal alone"], dir);
  git(["update-ref", BASE, "HEAD"], dir);
  git(["switch", "-qc", "consume"], dir);
  git(["restore", "--source=feature", "--", config], dir);
  git(["rm", "-q", record], dir);
  git(["commit", "-qam", "apply only the approved edit"], dir);
  const first = ["--eslint-json", "admit-after.json"];
  const second = ["--sarif", "sarif-three.json"];
  const target = join(makeTempDir(), "target.json");
  expectRun({
    label: "reviewed-upgrade: prepare the expected joint baseline outside the checkout",
    args: ["ratchet", "update", "--init", "--baseline", target, ...first, ...second],
    cwd: dir,
    exit: 0,
    includes: [`wrote ${target}`],
  });
  const expected = readFileSync(target, "utf8");
  const apply = ["ratchet", "update", "--apply-upgrade", BASE, ...first, ...second];
  expectRun({
    label: "apply-upgrade: write from both phases at the approved config-only commit",
    args: apply,
    cwd: dir,
    exit: 0,
    includes: [
      "Review the pinned upgrade",
      "admitted src/a.js: complexity 1 → 2; added measurements: 11",
      "admitted app/api.py: ruff/C901 0 → 1",
      `wrote ${BASELINE}`,
    ],
  });
  expectBaseline(dir, "apply-upgrade: exact joint target", expected);
  git(["commit", "-qam", "install reviewed target"], dir);
  expectRun({
    label: "apply-upgrade: committed rerun changes nothing",
    args: apply,
    cwd: dir,
    exit: 0,
    includes: [`${BASELINE} unchanged`],
  });
  const check = ["ratchet", "check", "--base", BASE, IF_CHANGED, config, "--reviewed-upgrade"];
  for (const [mode, reports] of [
    ["static+exec", first],
    ["exec+static", second],
  ]) {
    expectRun({
      label: `reviewed-upgrade: ${mode} validates its own fresh report and the joint baseline`,
      args: [...check, mode, ...reports],
      cwd: dir,
      exit: 0,
      includes: [
        "Review the pinned upgrade",
        "admitted src/a.js: complexity 1 → 2; added measurements: 11",
        "admitted app/api.py: ruff/C901 0 → 1",
      ],
    });
  }
  expectRun({
    label: "reviewed-upgrade: fewer findings than reviewed are not a match",
    args: [...check, "exec+static", "--sarif", "sarif-two.json"],
    cwd: dir,
    exit: 1,
    includes: ["exec reports differ from approval", "ruff/C901"],
  });
  writeFileSync(join(dir, config), "different edit\n");
  git(["commit", "-qam", "substitute config"], dir);
  expectRun({
    label: "reviewed-upgrade: matching counts cannot authorize another config",
    args: [...check, "static+exec", ...first],
    cwd: dir,
    exit: 1,
    includes: [`${config}: expected the approved blob`],
  });
  expectBaseline(dir, "reviewed-upgrade: checks left the target intact", expected);
  git(["restore", "--source=HEAD^", "--", config], dir);
  git(["commit", "-qam", "restore approved config"], dir);
  git(["update-ref", BASE, "HEAD"], dir);
  expectRun({
    label: "apply-upgrade: a consumed approval cannot be replayed",
    args: apply,
    cwd: dir,
    exit: 1,
    includes: ["expected an approved upgrade"],
  });
  expectRun({
    label: "reviewed-upgrade: subsequent SARIF growth is red",
    args: [...check, "exec+static", ...second, "sarif-two.json"],
    cwd: dir,
    exit: 1,
    includes: ["app/main.py: ruff/C901 2 > 1 allowed"],
  });
  expectBaseline(dir, "apply-upgrade: later growth wrote nothing", expected);
}

export default function drive() {
  withFixtures(
    ["ratchet", "ratchet", "ratchet", "ratchet", "ratchet", "ratchet"],
    (counts, admission, measured, sarif, admitFrom, upgrade) => {
      driveExternal(counts);
      driveCounts(counts);
      driveAdmission(admission);
      driveMeasured(measured);
      driveSarif(sarif);
      driveAdmitFrom(admitFrom);
      driveUpgrade(upgrade);
    },
  );
}
