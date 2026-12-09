// Driver of features/rules.md: `aletha rules`, judged by `aletha ratchet --sarif`. Contract: ../SKILL.md.
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, ROOT, expectRun, makeTempDir, withFixtures } from "../scripts/drive.mjs";

export const fixtures = ["rules/python", "rules/rust"];

/** The workspace's pinned ast-grep: nothing is downloaded. */
const AST_GREP = join(ROOT, "node_modules/.bin/ast-grep");
const TIMERS = "ast-grep/python/no-imperative-timers";
const RUST_TIMERS = "ast-grep/rust/no-imperative-timers";

/** Fails the drive unless the baseline in `dir` counts `rule` in `file`; prints the check. */
function expectBaselined(dir, file, rule) {
  const { counts } = JSON.parse(readFileSync(join(dir, ".aletha/baseline.json"), "utf8"));
  const count = counts[file]?.[rule];
  if (!(count > 0)) throw new DriveFailure(`baseline: no count of ${rule} in ${file}`);
  console.log(`## the baseline counts ${String(count)} ${rule} in ${file}\nok\n`);
}

const RULES = ["rules", "--out", "rules.sarif", "--ast-grep", AST_GREP];

/** `rules` and `ratchet update --init` on the fixture copy `dir`, whose log has `summary`. */
function baseline(dir, language = "Python", summary = "18 finding(s) in 4 file(s)") {
  expectRun({
    label: `rules writes the log of the ${language} fixture`,
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: [`rules: ${summary}: rules.sarif\n`],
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

/** The Rust fixture: a grown timer, then a suppressed one, each fail the ratchet. */
function driveRust(dir) {
  baseline(dir, "Rust", "11 finding(s) in 3 file(s)");
  expectBaselined(dir, "timers.rs", RUST_TIMERS);
  appendFileSync(
    join(dir, "timers.rs"),
    "\nfn more() {\n    thread::sleep(Duration::from_millis(10));\n}\n",
  );
  console.log("## a sixth thread::sleep appended to timers.rs\nok\n");
  expectRun({
    label: "rules again",
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: ["rules: 12 finding(s)"],
  });
  expectRun({
    label: "ratchet check refuses the new Rust timer, naming its file and rule",
    args: ["ratchet", "check", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 1,
    includes: [`timers.rs: ${RUST_TIMERS} 6 > 5 allowed`, "ratchet check failed: 1 count(s)"],
  });
  appendFileSync(
    join(dir, "timers.rs"),
    "\nfn hidden() {\n    thread::sleep(Duration::from_millis(10)); // ast-grep-ignore\n}\n",
  );
  console.log("## a timer hidden by // ast-grep-ignore appended to timers.rs\nok\n");
  expectRun({
    label: "rules again counts the Rust suppression, not the hidden timer or its comment",
    args: RULES,
    cwd: dir,
    exit: 0,
    includes: ["rules: 13 finding(s) in 3 file(s): rules.sarif\n"],
  });
  expectRun({
    label: "ratchet check refuses the Rust suppression too",
    args: ["ratchet", "check", "--sarif", "rules.sarif"],
    cwd: dir,
    exit: 1,
    includes: ["timers.rs: ast-grep/suppression 1 > 0 allowed", "ratchet check failed: 2 count(s)"],
  });
}

export default function drive() {
  withFixtures(["rules/python", "rules/python", "rules/rust"], (dir, other, rust) => {
    driveRatchet(dir);
    driveFailure(dir);
    driveSuppression(other);
    driveRust(rust);
  });
}
