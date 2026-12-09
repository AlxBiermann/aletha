// Driver of features/eslint-angular-preset.md: ESLint with the `node` and `angular` presets of
// `@aletha/eslint-plugin`, loaded from its `.ts` sources, on an Angular component and directive
// that subscribe in their setup code. Contract: ../SKILL.md.
import { join } from "node:path";
import { DriveFailure, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const CONFIG = "fixtures/eslint-plugin/angular-preset.config.mjs";
const RULE = "aletha/no-unmanaged-subscribe";

export const fixtures = [
  "eslint-plugin/angular-preset.config.mjs",
  "eslint-plugin/angular/subscriptions.ts",
  "eslint-plugin/angular/clean.ts",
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
  const unfixed = messages.filter((message) => !message.message.includes(". Fix: "));
  if (unfixed.length > 0) throw new DriveFailure(`${label}: a message names no fix`);
}

export default function drive() {
  lint({
    label: "the preset reports every setup-time subscribe in subscriptions.ts, each with its fix",
    file: "fixtures/eslint-plugin/angular/subscriptions.ts",
    exit: 1,
    expected: [
      `11:28 ${RULE} interval(…).subscribe()`,
      `16:5 ${RULE} params.subscribe()`,
      `20:5 ${RULE} get(…).subscribe()`,
      `38:26 ${RULE} pipe(…).subscribe()`,
    ],
  });
  lint({
    label: "the preset passes clean.ts (a service, toSignal, takeUntilDestroyed, an event handler)",
    file: "fixtures/eslint-plugin/angular/clean.ts",
    exit: 0,
    expected: [],
  });
}
