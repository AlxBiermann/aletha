// Driver of features/eslint-test-preset.md: ESLint with the `test` preset of
// `@trellis/eslint-plugin`, loaded from its `.ts` sources. Contract: ../SKILL.md.
import { join } from "node:path";
import { DriveFailure, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const CONFIG = "fixtures/eslint-plugin/test-preset.config.mjs";
const FLAKE = "trellis/no-flake-workarounds";
const TIMERS = "trellis/no-imperative-timers";

export const fixtures = [
  "eslint-plugin/test-preset.config.mjs",
  "eslint-plugin/test/workarounds.ts",
  "eslint-plugin/test/clean.ts",
];

/**
 * One line per ESLint message: `<line>:<column> <rule> <messageId>`, then the call or key the
 * message starts with in backticks.
 */
function summarize(message) {
  const name = /^`([^`]+)`/.exec(message.message)?.[1];
  const position = `${message.line}:${message.column}`;
  return [position, message.ruleId, message.messageId, name].filter(Boolean).join(" ");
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
    label: "the preset reports each skip, retry and sleep in workarounds.ts, each with its fix",
    file: "fixtures/eslint-plugin/test/workarounds.ts",
    exit: 1,
    expected: [
      `4:1 ${FLAKE} skipped describe.skip`,
      `10:33 ${FLAKE} retried retry`,
      `14:27 ${FLAKE} retried retries`,
      `17:9 ${FLAKE} slept page.waitForTimeout`,
      `18:34 ${TIMERS} imperativeTimer setTimeout`,
      `22:1 ${FLAKE} skipped xit`,
    ],
  });
  lint({
    label:
      "the preset passes clean.ts (a platform skipIf, expect.poll, vi.waitFor, retry: 0, queue.skip)",
    file: "fixtures/eslint-plugin/test/clean.ts",
    exit: 0,
    expected: [],
  });
}
