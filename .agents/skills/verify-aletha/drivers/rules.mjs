// Driver of features/rules.md: `aletha rules`, judged by `aletha ratchet --sarif`. Contract: ../SKILL.md.
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, ROOT, expectRun, makeTempDir, withFixtures } from "../scripts/drive.mjs";

export const fixtures = ["rules/python", "rules/java", "rules/rust", "rules/php", "rules/go"];

/** The workspace's pinned ast-grep: nothing is downloaded. */
const AST_GREP = join(ROOT, "node_modules/.bin/ast-grep");

/**
 * Per language: its fixture, the findings and files of its log, the file with the timers and how
 * many it has, the code appended there to add one timer, and the same code hidden by
 * `ast-grep-ignore`.
 */
const LANGUAGES = [
  {
    name: "Python",
    fixture: "rules/python",
    findings: 18,
    files: 4,
    timers: 5,
    file: "timers.py",
    rule: "ast-grep/python/no-imperative-timers",
    timer: "time.sleep(1)\n",
    hidden: "time.sleep(1)  # ast-grep-ignore\n",
  },
  {
    name: "Java",
    fixture: "rules/java",
    findings: 14,
    files: 4,
    timers: 5,
    file: "Timers.java",
    rule: "ast-grep/java/no-imperative-timers",
    timer:
      "class More {\n  void more() throws InterruptedException {\n    Thread.sleep(1);\n  }\n}\n",
    hidden:
      "class Hidden {\n  void hidden() throws InterruptedException {\n    Thread.sleep(1); // ast-grep-ignore\n  }\n}\n",
  },
  {
    name: "Rust",
    fixture: "rules/rust",
    findings: 11,
    files: 3,
    timers: 5,
    file: "timers.rs",
    rule: "ast-grep/rust/no-imperative-timers",
    timer: "fn more() {\n    thread::sleep(Duration::from_millis(10));\n}\n",
    hidden: "fn hidden() {\n    thread::sleep(Duration::from_millis(10)); // ast-grep-ignore\n}\n",
  },
  {
    name: "PHP",
    fixture: "rules/php",
    findings: 12,
    files: 3,
    timers: 5,
    file: "timers.php",
    rule: "ast-grep/php/no-imperative-timers",
    timer: "sleep(1);\n",
    hidden: "sleep(1); // ast-grep-ignore\n",
  },
  {
    name: "Go",
    fixture: "rules/go",
    findings: 12,
    files: 3,
    timers: 3,
    file: "timers.go",
    rule: "ast-grep/go/no-imperative-timers",
    timer: "\nfunc waitMore() { time.Sleep(time.Second) }\n",
    hidden: "\nfunc waitHidden() { time.Sleep(1) } // ast-grep-ignore\n",
  },
];

/** Fails the drive unless the baseline in `dir` counts `rule` in `file`; prints the check. */
function expectBaselined(dir, file, rule) {
  const { counts } = JSON.parse(readFileSync(join(dir, ".aletha/baseline.json"), "utf8"));
  const count = counts[file]?.[rule];
  if (!(count > 0)) throw new DriveFailure(`baseline: no count of ${rule} in ${file}`);
  console.log(`## the baseline counts ${String(count)} ${rule} in ${file}\nok\n`);
}

const RULES = ["rules", "--out", "rules.sarif", "--ast-grep", AST_GREP];

/** `rules` and `ratchet update --init` on the fixture copy `dir` of `language`. */
function baseline(dir, language) {
  expectRun({
    label: `rules writes the log of the ${language.name} fixture`,
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: [
      `rules: ${String(language.findings)} finding(s) in ${String(language.files)} file(s): rules.sarif\n`,
    ],
  });
  expectRun({
    label: "ratchet update --init takes the log as its baseline",
    args: ["ratchet", "update", "--init", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 0,
    includes: ["ratchet update --init: wrote .aletha/baseline.json"],
  });
}

/** A grown violation in the repository fails the ratchet on the next log. */
function driveRatchet(dir, language) {
  baseline(dir, language);
  expectBaselined(dir, language.file, language.rule);
  appendFileSync(join(dir, language.file), language.timer);
  console.log(`## a timer appended to ${language.file}:\n${language.timer}ok\n`);
  expectRun({ label: "rules again", args: RULES, cwd: dir, exit: 0, includes: ["rules.sarif"] });
  expectRun({
    label: "ratchet check refuses the new timer, naming its file and rule",
    args: ["ratchet", "check", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 1,
    includes: [
      `${language.file}: ${language.rule} ${String(language.timers + 1)} > ${String(language.timers)} allowed`,
      "ratchet check failed: 1 count(s)",
    ],
  });
}

/** A timer hidden by `ast-grep-ignore` still fails the ratchet: the comment is counted. */
function driveSuppression(dir, language) {
  baseline(dir, language);
  appendFileSync(join(dir, language.file), language.hidden);
  console.log(`## a hidden timer appended to ${language.file}:\n${language.hidden}ok\n`);
  expectRun({
    label: "rules again counts the suppression, not the hidden timer",
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: [
      `rules: ${String(language.findings + 1)} finding(s) in ${String(language.files)} file(s): rules.sarif\n`,
    ],
  });
  expectRun({
    label: "ratchet check refuses the suppression, naming its file and rule",
    args: ["ratchet", "check", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 1,
    includes: [
      `${language.file}: ast-grep/suppression 1 > 0 allowed`,
      "ratchet check failed: 1 count(s)",
    ],
  });
}

/** An ast-grep that fails leaves no log behind. */
function driveFailure(dir) {
  const tools = makeTempDir();
  const failing = join(tools, "ast-grep");
  writeFileSync(failing, "#!/bin/sh\necho 'ast-grep broke' >&2\nexit 2\n");
  chmodSync(failing, 0o755);
  expectRun({
    label: "rules with an ast-grep that exits 2 writes nothing",
    args: ["rules", "--out", "failed.sarif", "--ast-grep", failing],
    cwd: dir,
    exit: 1,
    includes: ["rules: ast-grep exited 2\nast-grep broke\n"],
  });
  if (existsSync(join(dir, "failed.sarif"))) throw new DriveFailure("failed.sarif was written");
  console.log("## no failed.sarif\nok\n");
}

export default function drive() {
  for (const language of LANGUAGES) {
    withFixtures([language.fixture, language.fixture], (dir, other) => {
      driveRatchet(dir, language);
      driveSuppression(other, language);
    });
  }
  withFixtures(["rules/python"], driveFailure);
}
