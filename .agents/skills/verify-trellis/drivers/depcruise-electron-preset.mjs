// Driver of features/depcruise-electron-preset.md: dependency-cruiser with the `electronBoundaries`
// preset of `@trellis/core`, loaded from its `.ts` sources by the fixture configs, against a
// well-layered app, an app with one crossing per rule, and the Electron reference app.
// Contract: ../SKILL.md.
import { appendFileSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, ROOT, makeTempDir, node } from "../scripts/drive.mjs";

const DEPCRUISE = join(ROOT, "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs");
const APP_CONFIG = "fixtures/depcruise-electron/app.config.mjs";
const REFERENCE_CONFIG = "fixtures/depcruise-electron/reference.config.mjs";
const REFERENCE = "fixtures/reference/electron";
const REFERENCE_FILES = ["main.js", "preload.cjs", "renderer.js"];
const BAD = "fixtures/depcruise-electron/bad/src";

export const fixtures = [
  "depcruise-electron/app.config.mjs",
  "depcruise-electron/reference.config.mjs",
  "depcruise-electron/good/src/main/index.js",
  "depcruise-electron/good/src/preload/index.cjs",
  "depcruise-electron/good/src/renderer/index.js",
  "depcruise-electron/good/src/shared/channels.js",
  "depcruise-electron/bad/src/main/window.js",
  "depcruise-electron/bad/src/preload/index.cjs",
  "depcruise-electron/bad/src/renderer/index.js",
  "depcruise-electron/bad/src/renderer/view.js",
  "depcruise-electron/bad/src/shared/channels.js",
  ...REFERENCE_FILES.map((file) => `reference/electron/${file}`),
];

/** `<rule>: <from> → <to>` for every violation of dependency-cruiser's `err-long` output, sorted. */
function violations(out) {
  return [...out.matchAll(/^ {2}error (\S+): (.+)$/gm)]
    .map(([, rule, edge]) => `${rule}: ${edge}`)
    .sort();
}

/**
 * Runs dependency-cruiser with `--output-type err-long` in `cwd` and fails unless the exit code
 * matches and the violations are exactly `expected`, each followed by its fix.
 */
function cruise({ label, config, targets, cwd = ROOT, exit, expected }) {
  const args = ["--config", config, "--output-type", "err-long", ...targets];
  // The config by absolute path, so a temp root as `cwd` still loads the repo's config.
  const run = [DEPCRUISE, "--config", join(ROOT, config), ...args.slice(2)];
  const { code, stdout, stderr } = node(run, cwd);
  const out = stdout + stderr;
  const where = cwd === ROOT ? "" : "   (cwd: temp copy)";
  console.log(
    `## ${label}\n$ depcruise ${args.join(" ")}${where}\n${out.trimEnd()}\nexit ${code}\n`,
  );
  if (code !== exit) throw new DriveFailure(`${label}: exit ${code}, expected ${exit}`);
  const found = violations(out);
  const wanted = [...expected].sort();
  if (found.join("\n") !== wanted.join("\n")) {
    throw new DriveFailure(`${label}: violations differ, expected:\n${wanted.join("\n")}`);
  }
  // err-long wraps the comment, so a line break may stand before or after "Fix:".
  const blocks = out.split(/^ {2}error /m).slice(1);
  if (blocks.some((block) => !/\.\s+Fix:\s/.test(block))) {
    throw new DriveFailure(`${label}: a violation names no fix`);
  }
}

/** The reference app's three files in a temp root, the preload requiring the main process. */
function referenceWithPreloadImportingMain() {
  const root = makeTempDir();
  const dir = join(root, REFERENCE);
  mkdirSync(dir, { recursive: true });
  for (const file of REFERENCE_FILES) copyFileSync(join(ROOT, REFERENCE, file), join(dir, file));
  appendFileSync(join(dir, "preload.cjs"), 'require("./main.js");\n');
  return root;
}

export default function drive() {
  cruise({
    label: "a well-layered app passes: main, preload and renderer import shared code",
    config: APP_CONFIG,
    targets: ["fixtures/depcruise-electron/good"],
    exit: 0,
    expected: [],
  });
  cruise({
    label: "an app with one crossing per rule fails with all nine, each with its fix",
    config: APP_CONFIG,
    targets: ["fixtures/depcruise-electron/bad"],
    exit: 9,
    expected: [
      `electron-renderer-no-node: ${BAD}/renderer/index.js → fs`,
      `electron-renderer-no-electron: ${BAD}/renderer/index.js → electron`,
      `electron-renderer-no-main: ${BAD}/renderer/index.js → ${BAD}/main/window.js`,
      `electron-renderer-no-preload: ${BAD}/renderer/index.js → ${BAD}/preload/index.cjs`,
      `electron-preload-no-node: ${BAD}/preload/index.cjs → path`,
      `electron-preload-no-main: ${BAD}/preload/index.cjs → ${BAD}/main/window.js`,
      `electron-main-no-renderer: ${BAD}/main/window.js → ${BAD}/renderer/view.js`,
      `electron-shared-no-node: ${BAD}/shared/channels.js → os`,
      `electron-shared-no-process-code: ${BAD}/shared/channels.js → ${BAD}/renderer/view.js`,
    ],
  });
  const targets = REFERENCE_FILES.map((file) => `${REFERENCE}/${file}`);
  cruise({
    label: "the reference app passes",
    config: REFERENCE_CONFIG,
    targets,
    exit: 0,
    expected: [],
  });
  cruise({
    label: "the reference app's preload requiring main.js fails with electron-preload-no-main",
    config: REFERENCE_CONFIG,
    targets,
    cwd: referenceWithPreloadImportingMain(),
    exit: 1,
    expected: [`electron-preload-no-main: ${REFERENCE}/preload.cjs → ${REFERENCE}/main.js`],
  });
}
