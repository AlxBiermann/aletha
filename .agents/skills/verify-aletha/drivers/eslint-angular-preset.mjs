// Driver of features/eslint-angular-preset.md: ESLint with the `node` and `angular` presets of
// `@aletha/eslint-plugin`, loaded from its `.ts` sources, on an Angular component and directive
// that subscribe in setup code or copy derived state. Contract: ../SKILL.md.
import { join } from "node:path";
import { DriveFailure, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const CONFIG = "fixtures/eslint-plugin/angular-preset.config.mjs";
const RULE = "aletha/no-unmanaged-subscribe";
const DERIVED = "aletha/no-derived-state-effect";

export const fixtures = [
  "eslint-plugin/angular-preset.config.mjs",
  "eslint-plugin/angular/subscriptions.ts",
  "eslint-plugin/angular/derived.ts",
  "eslint-plugin/angular/clean.ts",
];

/** Show the whole derivation fix, or just the receiver for the repeated subscription fix. */
function summarize({ line, column, ruleId, message }) {
  const detail = ruleId === RULE ? /^`([^`]+)`/.exec(message)?.[1] : message;
  return `${line}:${column} ${ruleId} ${detail}`;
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
    label: "the preset reports a signal-only effect and a field-only ngOnChanges in derived.ts",
    file: "fixtures/eslint-plugin/angular/derived.ts",
    exit: 1,
    expected: [
      `10:5 ${DERIVED} ` +
        "`effect()` only writes derived state into `total`. Fix: derive it with " +
        "`computed(() => …)`, or with `linkedSignal()` when it must stay writable; keep `effect()` " +
        "for work outside Angular's state (DOM, storage, logging).",
      `19:3 ${DERIVED} ` +
        "`ngOnChanges` only copies inputs into `label`. Fix: declare the inputs with `input()` " +
        "and derive `label` with `computed(() => …)`.",
    ],
  });
  lint({
    label: "the preset passes clean.ts (managed subscriptions, computed and a storage effect)",
    file: "fixtures/eslint-plugin/angular/clean.ts",
    exit: 0,
    expected: [],
  });
}
