// Driver of features/eslint-vue-preset.md: ESLint with the `node` and `vue` presets of
// `@aletha/eslint-plugin`, loaded from its `.ts` sources, on Vue composables whose watchers only
// write refs. Contract: ../SKILL.md.
import { join } from "node:path";
import { DriveFailure, ROOT, node } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const CONFIG = "fixtures/eslint-plugin/vue-preset.config.mjs";
const RULE = "aletha/no-derived-watch";

export const fixtures = [
  "eslint-plugin/vue-preset.config.mjs",
  "eslint-plugin/vue/watchers.js",
  "eslint-plugin/vue/nuxt.ts",
  "eslint-plugin/vue/clean.js",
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
    (message) => !message.message.includes(". Fix: derive it with `computed("),
  );
  if (unfixed.length > 0) {
    throw new DriveFailure(`${label}: a message does not name computed as the fix`);
  }
}

export default function drive() {
  lint({
    label:
      "the preset reports every watcher in watchers.js that only writes refs, each with its fix",
    file: "fixtures/eslint-plugin/vue/watchers.js",
    exit: 1,
    expected: [
      `12:3 ${RULE} watch() fullName`,
      `15:3 ${RULE} watchEffect() initials`,
      `16:3 ${RULE} watchPostEffect() greeting`,
      `23:3 ${RULE} watchSyncEffect() length`,
    ],
  });
  lint({
    label: "the preset reports Nuxt's auto-imported watch in nuxt.ts, not its DOM watcher",
    file: "fixtures/eslint-plugin/vue/nuxt.ts",
    exit: 1,
    expected: [`4:3 ${RULE} watch() total`],
  });
  lint({
    label: "the preset passes clean.js (computed, a request, a storage write, fs.watch)",
    file: "fixtures/eslint-plugin/vue/clean.js",
    exit: 0,
    expected: [],
  });
}
