// Driver of features/eslint-react-preset.md: ESLint with the `node` and `react` presets of
// `@trellis/eslint-plugin`, loaded from its `.ts` sources, and a framework layer that a config
// entry exempts from `trellis/no-use-effect`. Contract: ../SKILL.md.
import { join } from "node:path";
import { DriveFailure, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const CONFIG = "fixtures/eslint-plugin/react-preset.config.mjs";
const EFFECT = "trellis/no-use-effect";
const LAYER_FILE = "fixtures/eslint-plugin/react/framework/use-dark-mode.jsx";

export const fixtures = [
  "eslint-plugin/react-preset.config.mjs",
  "eslint-plugin/react/effects.jsx",
  "eslint-plugin/react/effects.tsx",
  "eslint-plugin/react/clean.tsx",
  "eslint-plugin/react/framework/use-dark-mode.jsx",
  "reference/vite-react/src/App.jsx",
  "reference/vite-react/src/main.jsx",
];

/** One line per ESLint message: `<line>:<column> <rule>`, then the name in backticks it starts with. */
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
 * Lints one file from the repo root (ESLint writes nothing, so no temp copy), with `extra` options
 * before it, and fails unless the exit code matches and the messages are exactly `expected`, each
 * naming its fix.
 */
function lint({ label, file, extra = [], exit, expected }) {
  const args = ["--config", CONFIG, "--format", "json", ...extra, file];
  const shown = ["eslint", ...args.map((arg) => (arg.startsWith("{") ? `'${arg}'` : arg))];
  const run = node([ESLINT, ...args], ROOT);
  const { code, stderr } = run;
  const messages = parseMessages(label, run);
  const lines = messages.map(summarize);
  console.log(
    `## ${label}\n$ ${shown.join(" ")}\n${[...lines, stderr.trim()].filter(Boolean).join("\n")}`,
  );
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
    label: "the preset reports every effect form in effects.jsx, each with its fix",
    file: "fixtures/eslint-plugin/react/effects.jsx",
    exit: 1,
    expected: [
      `3:10 ${EFFECT} useInsertionEffect`,
      `7:3 ${EFFECT} useEffect`,
      `14:3 ${EFFECT} useLayoutEffect`,
      `21:3 ${EFFECT} React.useInsertionEffect`,
      `27:9 ${EFFECT} React.useEffect`,
    ],
  });
  lint({
    label: "the preset reports every effect form in effects.tsx, each with its fix",
    file: "fixtures/eslint-plugin/react/effects.tsx",
    exit: 1,
    expected: [
      `5:1 ${EFFECT} react`,
      `9:14 ${EFFECT} useEffect`,
      `12:3 ${EFFECT} R.useLayoutEffect`,
      `25:3 ${EFFECT} R.useEffect`,
    ],
  });
  lint({
    label: "the preset passes clean.tsx (useSyncExternalStore, a local useEffect, a type import)",
    file: "fixtures/eslint-plugin/react/clean.tsx",
    exit: 0,
    expected: [],
  });
  lint({
    label: "the framework layer's config entry exempts its effect",
    file: LAYER_FILE,
    exit: 0,
    expected: [],
  });
  lint({
    label: "the same file is reported once the rule is on again: the exemption is the config entry",
    file: LAYER_FILE,
    extra: ["--rule", JSON.stringify({ [EFFECT]: "error" })],
    exit: 1,
    expected: [`5:3 ${EFFECT} useEffect`],
  });
  lint({
    label: "the reference app's dark-mode effect is reported",
    file: "fixtures/reference/vite-react/src/App.jsx",
    exit: 1,
    expected: [`51:3 ${EFFECT} useEffect`],
  });
  lint({
    label: "the reference app's entry passes",
    file: "fixtures/reference/vite-react/src/main.jsx",
    exit: 0,
    expected: [],
  });
}
