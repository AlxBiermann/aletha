// Driver of features/eslint-solid-preset.md: ESLint with the `node` and `solid` presets of
// `@aletha/eslint-plugin`, loaded from its `.ts` sources, on Solid components whose effects only
// set signals. Contract: ../SKILL.md.
import { join } from "node:path";
import { DriveFailure, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const CONFIG = "fixtures/eslint-plugin/solid-preset.config.mjs";
const RULE = "aletha/no-derived-create-effect";

export const fixtures = [
  "eslint-plugin/solid-preset.config.mjs",
  "eslint-plugin/solid/effects.jsx",
  "eslint-plugin/solid/clean.jsx",
];

/** One line per ESLint message: `<line>:<column> <rule>`, then the names in its first backticks. */
function summarize(message) {
  const names = [...message.message.matchAll(/`([^`]+)`/g)].slice(0, 2).map(([, name]) => name);
  return [`${message.line}:${message.column}`, message.ruleId, ...names].join(" ");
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
 * Lints one file from the repo root (ESLint writes nothing, so no temp copy) and fails unless the
 * exit code matches and the messages are exactly `expected`, each naming its fix.
 */
function lint({ label, file, exit, expected }) {
  const args = ["--config", CONFIG, "--format", "json", file];
  const run = node([ESLINT, ...args], ROOT);
  const { code, stderr } = run;
  const messages = parseMessages(label, run);
  const lines = messages.map(summarize);
  console.log(
    `## ${label}\n$ eslint ${args.join(" ")}\n${[...lines, stderr.trim()].filter(Boolean).join("\n")}`,
  );
  console.log(`exit ${code}\n`);
  if (code !== exit) throw new DriveFailure(`${label}: exit ${code}, expected ${exit}`);
  if (lines.join("\n") !== expected.join("\n")) {
    throw new DriveFailure(`${label}: messages differ, expected:\n${expected.join("\n")}`);
  }
  const unfixed = messages.filter(
    (message) => !message.message.includes(". Fix: derive the value with `createMemo("),
  );
  if (unfixed.length > 0) {
    throw new DriveFailure(`${label}: a message does not name createMemo as the fix`);
  }
}

export default function drive() {
  lint({
    label:
      "the preset reports every effect in effects.jsx that only sets signals, each with its fix",
    file: "fixtures/eslint-plugin/solid/effects.jsx",
    exit: 1,
    expected: [
      `13:3 ${RULE} createEffect() setFullName`,
      `14:3 ${RULE} createRenderEffect() setInitials`,
      `17:3 ${RULE} createEffect() setState`,
      `24:3 ${RULE} createEffect() setShout`,
    ],
  });
  lint({
    label:
      "the preset passes clean.jsx (createMemo, a storage write, a request, a clamp, untrack, a deferred on)",
    file: "fixtures/eslint-plugin/solid/clean.jsx",
    exit: 0,
    expected: [],
  });
}
