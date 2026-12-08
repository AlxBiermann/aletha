// Driver of features/eslint-node-preset.md: ESLint with the `node` preset of
// `@aletha/eslint-plugin`, loaded from its `.ts` sources. Contract: ../SKILL.md.
import { join } from "node:path";
import { DriveFailure, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const CONFIG = "fixtures/eslint-plugin/node-preset.config.mjs";
const TIMERS = "aletha/no-imperative-timers";
const COMMENTS = "aletha/no-comments";
const CATCHES = "aletha/no-swallowed-catch";

export const fixtures = [
  "eslint-plugin/node-preset.config.mjs",
  "eslint-plugin/node/timers.ts",
  "eslint-plugin/node/comments.ts",
  "eslint-plugin/node/catches.ts",
  "eslint-plugin/node/clean.ts",
];

/**
 * One line per ESLint message: `<line>:<column> <rule>`, then the name the message starts with in
 * backticks, if any (the timer of `no-imperative-timers`; `no-comments` names none).
 */
function summarize(message) {
  const name = /^`([^`]+)`/.exec(message.message)?.[1];
  return [`${message.line}:${message.column}`, message.ruleId, name].filter(Boolean).join(" ");
}

/** The messages of the one linted file in ESLint's JSON output; a `DriveFailure` otherwise. */
function parseMessages(label, { code, stdout, stderr }) {
  try {
    const [result, ...rest] = JSON.parse(stdout);
    if (!Array.isArray(result?.messages) || rest.length > 0) throw new Error("not one result");
    return result.messages;
  } catch (error) {
    throw new DriveFailure(
      `${label}: exit ${code}, no ESLint JSON result (${error.message})\n${stdout}${stderr}`,
    );
  }
}

/**
 * Lints one fixture from the repo root (ESLint writes nothing, so no temp copy) and fails unless
 * the exit code matches and the messages are exactly `expected`, each naming its fix.
 */
function lint({ label, file, exit, expected }) {
  const shown = ["eslint", "--config", CONFIG, "--format", "json", file].join(" ");
  const run = node([ESLINT, "--config", CONFIG, "--format", "json", file], ROOT);
  const { code, stderr } = run;
  const messages = parseMessages(label, run);
  const lines = messages.map(summarize);
  console.log(`## ${label}\n$ ${shown}\n${[...lines, stderr.trim()].filter(Boolean).join("\n")}`);
  console.log(`exit ${code}\n`);
  if (code !== exit) throw new DriveFailure(`${label}: exit ${code}, expected ${exit}`);
  if (lines.join("\n") !== expected.join("\n")) {
    throw new DriveFailure(`${label}: messages differ, expected:\n${expected.join("\n")}`);
  }
  const unfixed = messages.filter((message) => !message.message.includes(". Fix: "));
  if (unfixed.length > 0) throw new DriveFailure(`${label}: a message names no fix`);
}

export default function drive() {
  lint({
    label: "the preset reports every imperative timer form in timers.ts, each with its fix",
    file: "fixtures/eslint-plugin/node/timers.ts",
    exit: 1,
    expected: [
      `1:10 ${TIMERS} setTimeout`,
      `2:8 ${TIMERS} timers`,
      `7:18 ${TIMERS} setInterval`,
      `16:3 ${TIMERS} globalThis.setTimeout`,
    ],
  });
  lint({
    label:
      "the preset reports each comment in comments.ts, but not the top reference or @ts-expect-error",
    file: "fixtures/eslint-plugin/node/comments.ts",
    exit: 1,
    expected: [`2:1 ${COMMENTS}`, `5:1 ${COMMENTS}`, `7:31 ${COMMENTS}`],
  });
  lint({
    label:
      "the preset reports each swallowed catch in catches.ts, but not the one that rethrows what it does not expect",
    file: "fixtures/eslint-plugin/node/catches.ts",
    exit: 1,
    expected: [`4:5 ${CATCHES}`, `12:5 ${CATCHES}`, `18:5 ${CATCHES}`],
  });
  lint({
    label:
      "the preset passes clean.ts (AbortSignal.timeout, clearTimeout, a shadowed setTimeout, a rethrowing catch)",
    file: "fixtures/eslint-plugin/node/clean.ts",
    exit: 0,
    expected: [],
  });
}
