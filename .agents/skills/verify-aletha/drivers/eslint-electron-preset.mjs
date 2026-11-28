// Driver of features/eslint-electron-preset.md: ESLint with the `node` and `electron` presets of
// `@aletha/eslint-plugin`, loaded from its `.ts` sources, on the preset's fixtures and on the
// Electron reference app's main process, as written and with a seeded `sandbox: false` that only
// ESLint's stdin sees. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, ENV, ROOT } from "../scripts/drive.mjs";

const ESLINT = join(ROOT, "node_modules/eslint/bin/eslint.js");
const CONFIG = "fixtures/eslint-plugin/electron-preset.config.mjs";
const RULE = "aletha/no-unsafe-web-preferences";
const REFERENCE_MAIN = "fixtures/reference/electron/main.js";

export const fixtures = [
  "eslint-plugin/electron-preset.config.mjs",
  "eslint-plugin/electron/main.ts",
  "eslint-plugin/electron/clean.ts",
  "reference/electron/main.js",
];

/** One line per ESLint message: `<line>:<column> <rule>`, then the option key it names. */
function summarize(message) {
  const key = /^`webPreferences\.([^`]+)`/.exec(message.message)?.[1];
  return [`${message.line}:${message.column}`, message.ruleId, key].filter(Boolean).join(" ");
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

/** Runs the repo's ESLint from the repo root with the fixture config, `input` on stdin if given. */
function eslint(args, input) {
  const run = spawnSync(
    process.execPath,
    [ESLINT, "--config", CONFIG, "--format", "json", ...args],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: ENV,
      input,
    },
  );
  if (run.error) throw run.error;
  return { code: run.status ?? 1, stdout: run.stdout, stderr: run.stderr };
}

/**
 * Lints one file (ESLint writes nothing, so no temp copy), or `input` under the file's name, and
 * fails unless the exit code matches and the messages are exactly `expected`, each naming its fix.
 */
function lint({ label, file, input, exit, expected }) {
  const args = input === undefined ? [file] : ["--stdin", "--stdin-filename", file];
  const run = eslint(args, input);
  const messages = parseMessages(label, run);
  const lines = messages.map(summarize);
  const shown = ["eslint", "--config", CONFIG, "--format", "json", ...args].join(" ");
  const stdin = input === undefined ? "" : " < (seeded copy)";
  console.log(
    `## ${label}\n$ ${shown}${stdin}\n${[...lines, run.stderr.trim()].filter(Boolean).join("\n")}`,
  );
  console.log(`exit ${run.code}\n`);
  if (run.code !== exit) throw new DriveFailure(`${label}: exit ${run.code}, expected ${exit}`);
  if (lines.join("\n") !== expected.join("\n")) {
    throw new DriveFailure(`${label}: messages differ, expected:\n${expected.join("\n")}`);
  }
  const unfixed = messages.filter((message) => !message.message.includes(". Fix: "));
  if (unfixed.length > 0) throw new DriveFailure(`${label}: a message names no fix`);
}

/** The reference main process with its one `sandbox: true` turned into `sandbox: false`. */
function seededReference() {
  const source = readFileSync(join(ROOT, REFERENCE_MAIN), "utf8");
  const seeded = source.split("sandbox: true");
  if (seeded.length !== 2) {
    throw new DriveFailure(
      `${REFERENCE_MAIN}: expected one "sandbox: true", found ${seeded.length - 1}`,
    );
  }
  return seeded.join("sandbox: false");
}

export default function drive() {
  lint({
    label:
      "the preset reports every unsafe form in main.ts, each with its fix, a child window and createRequire's require too",
    file: "fixtures/eslint-plugin/electron/main.ts",
    exit: 1,
    expected: [
      `11:7 ${RULE} nodeIntegration`,
      `12:7 ${RULE} contextIsolation`,
      `17:18 ${RULE} sandbox`,
      `24:44 ${RULE} webSecurity`,
      `33:52 ${RULE} nodeIntegrationInSubFrames`,
      `38:58 ${RULE} allowRunningInsecureContent`,
      `43:55 ${RULE} nodeIntegrationInWorker`,
    ],
  });
  lint({
    label:
      "the preset passes clean.ts (secure literals, defaults, a foreign class, a parameter, a denying handler, createRequire's require of another module)",
    file: "fixtures/eslint-plugin/electron/clean.ts",
    exit: 0,
    expected: [],
  });
  lint({
    label: "the preset passes the reference app's main process as shipped",
    file: REFERENCE_MAIN,
    exit: 0,
    expected: [],
  });
  lint({
    label: "the reference main process with sandbox: false on stdin is reported once",
    file: REFERENCE_MAIN,
    input: seededReference(),
    exit: 1,
    expected: [`23:7 ${RULE} sandbox`],
  });
}
