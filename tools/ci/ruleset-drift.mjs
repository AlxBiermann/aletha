// CLI of the scheduled job `ruleset-drift` (.github/workflows/ruleset-drift.yml):
//   node tools/ci/ruleset-drift.mjs --live <file|->
// Compares the live rules of the default branch (the response of
// GET /repos/{owner}/{repo}/rules/branches/{branch}, from a file or `-` for stdin) with
// .github/ruleset-main.json. Exit 1 naming every problem; exit 0 with the last line
// `ruleset ok: <n> rules`. Bypass actors are not compared: the workflow token cannot see them
// (docs/architecture.md, "Ruleset drift"); nor can the App `tools/ticket.mjs ship` acts as under
// `identity.agent: "app"`, so then the owner's `node tools/setup/github.mjs` is their only check.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EXPECTED_RULESET_FILE,
  expectedRulesetFromText,
  rulesetProblems,
} from "../lib/ruleset.mjs";
import { ROOT } from "../lib/sh.mjs";

const USAGE = "usage: node tools/ci/ruleset-drift.mjs --live <file|->";

const BYPASS_NOTE =
  "bypass actors: not checked (only a token with write access to the ruleset sees them)";

/** Report lines and exit code for the expected file's text and the live rules' text. */
export function driftReport(expectedText, liveText) {
  let expected;
  let rules;
  try {
    expected = expectedRulesetFromText(expectedText);
  } catch (error) {
    return { code: 1, lines: [`ruleset drift: ${error.message}`] };
  }
  try {
    rules = JSON.parse(liveText);
  } catch (error) {
    return { code: 1, lines: [`ruleset drift: the live rules are not JSON: ${error.message}`] };
  }
  const problems = rulesetProblems(expected, { rules, bypassActors: null });
  if (problems.length > 0) {
    const head = `ruleset on ${expected.branch} differs from ${EXPECTED_RULESET_FILE}:`;
    return { code: 1, lines: [head, ...problems.map((problem) => `  ${problem}`)] };
  }
  const count = Object.keys(expected.rules).length;
  return { code: 0, lines: [BYPASS_NOTE, `ruleset ok: ${count} rules`] };
}

/** The `--live` argument, or null when the arguments are anything else. */
export function liveArg(args) {
  return args.length === 2 && args[0] === "--live" && args[1] !== "" ? args[1] : null;
}

if (import.meta.main) {
  const live = liveArg(process.argv.slice(2));
  if (live === null) {
    console.error(USAGE);
    process.exit(1);
  }
  try {
    const expectedText = readFileSync(join(ROOT, EXPECTED_RULESET_FILE), "utf8");
    const liveText = readFileSync(live === "-" ? 0 : live, "utf8");
    const { code, lines } = driftReport(expectedText, liveText);
    for (const line of lines) console.log(line);
    process.exitCode = code;
  } catch (error) {
    console.error(`ruleset drift: ${error.message}`);
    process.exitCode = 1;
  }
}
