// `node tools/skill-eval.mjs report <cases.json> <runs.json>` (#1090, #1092): scores what an
// operator observed in agent sessions, offline. It starts no session, asks no model and reads
// only the two files. How to run and record sessions: fixtures/skill-evals/*/README.md.
//
// A complete evaluation with bad results exits 0: that is data. Only input it cannot read is an
// error (exit 1, naming the trial or key).
import { readFileSync } from "node:fs";
import { report } from "./skill-eval/report.mjs";

const [command, casesFile, runsFile, ...rest] = process.argv.slice(2);
if (command !== "report" || runsFile === undefined || rest.length > 0) {
  console.error("usage: node tools/skill-eval.mjs report <cases.json> <runs.json>");
  process.exitCode = 1;
} else {
  try {
    console.log(report(readFileSync(casesFile, "utf8"), readFileSync(runsFile, "utf8")));
  } catch (error) {
    console.error(`skill-eval: ${error.message}`);
    process.exitCode = 1;
  }
}
