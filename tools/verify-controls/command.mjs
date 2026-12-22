// The two ways to check the pairs (#1091): run them here (fixture installs and a browser needed),
// or read the records of a run made earlier, which holds only for the inputs it was made with.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { inputsOf, plant, readFaults } from "./faults.mjs";
import { runPair } from "./pair.mjs";
import { judge } from "./verdict.mjs";

const RECORDS_FILE = "fixtures/verify-controls/records.json";
const USAGE = "usage: node tools/verify-controls.mjs [--case <id>] | --capture | --check-records";
const OPTIONS = {
  case: { type: "string" },
  capture: { type: "boolean" },
  "check-records": { type: "boolean" },
};

const inconclusive = (reason) => ({ result: "inconclusive", reason });

/** What the record of `fault` shows today: nothing once an input changed. */
function recorded(root, fault, record) {
  if (record === undefined) return inconclusive(`no record in ${RECORDS_FILE}; capture one`);
  try {
    plant(readFileSync(join(root, fault.app, fault.file), "utf8"), fault);
  } catch (error) {
    return inconclusive(error.message);
  }
  const now = inputsOf(root, fault);
  const stale = Object.keys(now).filter((name) => record.inputs?.[name] !== now[name]);
  if (stale.length > 0) {
    return inconclusive(`the record is stale: ${stale.join(" and ")} changed since; capture again`);
  }
  return judge(record, fault);
}

function readRecords(root) {
  const file = join(root, RECORDS_FILE);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).cases ?? {}) : {};
}

/** Prints each case and the count; 0 only when every case was detected. */
function summarize(results, log) {
  const count = (wanted) => results.filter(({ result }) => result === wanted).length;
  const kinds = ["detected", "missed", "inconclusive"];
  log(`controls: ${kinds.map((kind) => `${count(kind)} ${kind}`).join(", ")}`);
  return results.length > 0 && count("detected") === results.length ? 0 : 1;
}

function printCase({ id, feature, fault }, { result, reason }, log) {
  log(`${id} ${feature}: ${result} (${fault})\n  ${reason}`);
}

function capture(root, results) {
  const cases = Object.fromEntries(
    results.map(({ id, inputs, control, changed, seconds }) => [
      id,
      { inputs, control, changed, seconds },
    ]),
  );
  const record = {
    schema: 1,
    capturedOn: new Date().toISOString().slice(0, 10),
    platform: `${process.platform} ${process.arch}, Node ${process.version}`,
    cases,
  };
  writeFileSync(join(root, RECORDS_FILE), `${JSON.stringify(record, null, 2)}\n`);
}

async function runAll(root, faults, { exec, log }) {
  const results = [];
  for (const fault of faults) {
    const started = performance.now();
    const pair = await runPair(root, fault, exec);
    const seconds = Math.round((performance.now() - started) / 1000);
    printCase(fault, pair, log);
    results.push({ id: fault.id, ...pair, seconds });
  }
  return results;
}

function optionsOf(argv) {
  try {
    const { values } = parseArgs({ args: argv, options: OPTIONS });
    return Object.keys(values).length > 1 ? null : values;
  } catch (error) {
    if (!String(error.code).startsWith("ERR_PARSE_ARGS")) throw error;
    return null;
  }
}

/** The command on the checkout `root`; `exec` runs builds and drives. Returns the exit code. */
export async function controlsCommand(argv, { root, exec, log }) {
  const options = optionsOf(argv);
  const faults = readFaults(root).filter(({ id }) => id === (options?.case ?? id));
  if (options === null || faults.length === 0) {
    log(USAGE);
    return 1;
  }
  if (options["check-records"]) {
    const records = readRecords(root);
    const results = faults.map((fault) => recorded(root, fault, records[fault.id]));
    results.forEach((result, i) => printCase(faults[i], result, log));
    return summarize(results, log);
  }
  const results = await runAll(root, faults, { exec, log });
  const code = summarize(results, log);
  if (options.capture && code === 0) {
    capture(root, results);
    log(`captured: ${RECORDS_FILE}; format it before you commit: pnpm gate --fix`);
  }
  return code;
}
