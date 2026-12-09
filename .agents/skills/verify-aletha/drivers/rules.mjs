// Driver of features/rules.md: `aletha rules`, judged by `aletha ratchet --sarif`. Contract: ../SKILL.md.
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, ROOT, expectRun, makeTempDir, withFixtures } from "../scripts/drive.mjs";

export const fixtures = ["rules/python", "rules/php"];

/** The workspace's pinned ast-grep: nothing is downloaded. */
const AST_GREP = join(ROOT, "node_modules/.bin/ast-grep");
const TIMERS = "ast-grep/python/no-imperative-timers";
const PHP_TIMERS = "ast-grep/php/no-imperative-timers";

/** Fails the drive unless the baseline in `dir` counts `rule` in `file`; prints the check. */
function expectBaselined(dir, file, rule) {
  const { counts } = JSON.parse(readFileSync(join(dir, ".aletha/baseline.json"), "utf8"));
  const count = counts[file]?.[rule];
  if (!(count > 0)) throw new DriveFailure(`baseline: no count of ${rule} in ${file}`);
  console.log(`## the baseline counts ${String(count)} ${rule} in ${file}\nok\n`);
}

const RULES = ["rules", "--out", "rules.sarif", "--ast-grep", AST_GREP];

/** `rules` and `ratchet update --init` on the fixture copy `dir`. */
function baseline(dir) {
  expectRun({
    label: "rules writes the log of the Python fixture",
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: ["rules: 18 finding(s) in 4 file(s): rules.sarif\n"],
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
function driveRatchet(dir) {
  baseline(dir);
  expectBaselined(dir, "timers.py", TIMERS);
  appendFileSync(join(dir, "timers.py"), "time.sleep(1)\n");
  console.log("## a second time.sleep(1) appended to timers.py\nok\n");
  expectRun({ label: "rules again", args: RULES, cwd: dir, exit: 0, includes: ["rules.sarif"] });
  expectRun({
    label: "ratchet check refuses the new timer, naming its file and rule",
    args: ["ratchet", "check", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 1,
    includes: [`timers.py: ${TIMERS} 6 > 5 allowed`, "ratchet check failed: 1 count(s)"],
  });
}

/** A timer hidden by `# ast-grep-ignore` still fails the ratchet: the comment is counted. */
function driveSuppression(dir) {
  baseline(dir);
  appendFileSync(join(dir, "timers.py"), "time.sleep(1)  # ast-grep-ignore\n");
  console.log("## time.sleep(1)  # ast-grep-ignore appended to timers.py\nok\n");
  expectRun({
    label: "rules again counts the suppression, not the hidden timer",
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: ["rules: 19 finding(s) in 4 file(s): rules.sarif\n"],
  });
  expectRun({
    label: "ratchet check refuses the suppression, naming its file and rule",
    args: ["ratchet", "check", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 1,
    includes: ["timers.py: ast-grep/suppression 1 > 0 allowed", "ratchet check failed: 1 count(s)"],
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

/** The PHP fixture: its timers are counted, and a new one or a suppression fails the ratchet. */
function drivePhp(dir) {
  expectRun({
    label: "rules writes the log of the PHP fixture",
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: ["rules: 12 finding(s) in 3 file(s): rules.sarif\n"],
  });
  expectRun({
    label: "ratchet update --init takes the PHP log as its baseline",
    args: ["ratchet", "update", "--init", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 0,
    includes: ["ratchet update --init: wrote .aletha/baseline.json"],
  });
  expectBaselined(dir, "timers.php", PHP_TIMERS);
  appendFileSync(join(dir, "timers.php"), "sleep(1);\n");
  console.log("## sleep(1); appended to timers.php\nok\n");
  expectRun({ label: "rules again", args: RULES, cwd: dir, exit: 0, includes: ["rules.sarif"] });
  expectRun({
    label: "ratchet check refuses the new PHP timer, naming its file and rule",
    args: ["ratchet", "check", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 1,
    includes: [`timers.php: ${PHP_TIMERS} 6 > 5 allowed`, "ratchet check failed: 1 count(s)"],
  });
  appendFileSync(join(dir, "timers.php"), "usleep(1); // ast-grep-ignore\n");
  console.log("## usleep(1); // ast-grep-ignore appended to timers.php\nok\n");
  expectRun({
    label: "rules again counts the PHP suppression, not the hidden timer",
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: ["rules: 14 finding(s) in 3 file(s): rules.sarif\n"],
  });
  expectRun({
    label: "ratchet check refuses the PHP suppression, naming its file and rule",
    args: ["ratchet", "check", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 1,
    includes: [
      "timers.php: ast-grep/suppression 1 > 0 allowed",
      "ratchet check failed: 2 count(s)",
    ],
  });
}

export default function drive() {
  withFixtures(["rules/python", "rules/python", "rules/php"], (dir, other, php) => {
    driveRatchet(dir);
    driveFailure(dir);
    driveSuppression(other);
    drivePhp(php);
  });
}
