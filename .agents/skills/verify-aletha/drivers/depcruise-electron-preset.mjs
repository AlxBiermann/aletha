// Driver of features/depcruise-electron-preset.md: dependency-cruiser with the `electronBoundaries`
// preset of `@aletha/core`, loaded from its `.ts` sources by the fixture configs and rendered as a
// file by `aletha gate boundaries`, against a
// well-layered app, an app with one crossing per rule, and the Electron reference app.
// Contract: ../SKILL.md.
import { appendFileSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DriveFailure, ROOT, aletha, makeTempDir, node } from "../scripts/drive.mjs";

const DEPCRUISE = join(ROOT, "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs");
const APP_CONFIG = "fixtures/depcruise-electron/app.config.mjs";
const BUILTIN_CONFIG = "fixtures/depcruise-electron/electron-builtin.config.mjs";
const REFERENCE_CONFIG = "fixtures/depcruise-electron/reference.config.mjs";
const GOOD = "fixtures/depcruise-electron/good";
const BAD = "fixtures/depcruise-electron/bad";
const REFERENCE = "fixtures/reference/electron";
const REFERENCE_FILES = ["main.js", "preload.cjs", "renderer.js"].map(
  (file) => `${REFERENCE}/${file}`,
);

export const fixtures = [
  "depcruise-electron/app.config.mjs",
  "depcruise-electron/electron-builtin.config.mjs",
  "depcruise-electron/reference.config.mjs",
  "depcruise-electron/good/src/main/index.js",
  "depcruise-electron/good/src/preload/api.ts",
  "depcruise-electron/good/src/preload/index.cjs",
  "depcruise-electron/good/src/renderer/index.js",
  "depcruise-electron/good/src/renderer/version.ts",
  "depcruise-electron/good/src/shared/channels.js",
  "depcruise-electron/bad/src/main/window.js",
  "depcruise-electron/bad/src/preload/index.cjs",
  "depcruise-electron/bad/src/renderer/index.js",
  "depcruise-electron/bad/src/renderer/view.js",
  "depcruise-electron/bad/src/shared/channels.js",
  ...REFERENCE_FILES.map((file) => file.replace(/^fixtures\//, "")),
];

/** One violation per rule in `bad/`, as `<rule>: <from> → <to>`. */
const BAD_VIOLATIONS = [
  `electron-renderer-no-node: ${BAD}/src/renderer/index.js → fs`,
  `electron-renderer-no-electron: ${BAD}/src/renderer/index.js → electron`,
  `electron-renderer-no-main: ${BAD}/src/renderer/index.js → ${BAD}/src/main/window.js`,
  `electron-renderer-no-preload: ${BAD}/src/renderer/index.js → ${BAD}/src/preload/index.cjs`,
  `electron-preload-no-node: ${BAD}/src/preload/index.cjs → path`,
  `electron-preload-no-main: ${BAD}/src/preload/index.cjs → ${BAD}/src/main/window.js`,
  `electron-main-no-renderer: ${BAD}/src/main/window.js → ${BAD}/src/renderer/view.js`,
  `electron-shared-no-node: ${BAD}/src/shared/channels.js → os`,
  `electron-shared-no-process-code: ${BAD}/src/shared/channels.js → ${BAD}/src/renderer/view.js`,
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
  const run = [DEPCRUISE, "--config", resolve(ROOT, config), ...args.slice(2)];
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

/**
 * A temp root with copies of the repo-relative `paths` (files or folders) at the same relative
 * paths, then each `[path, text]` of `appended` appended (the file is created when missing).
 */
function tempTree(paths, appended) {
  const root = makeTempDir();
  for (const path of paths) cpSync(join(ROOT, path), join(root, path), { recursive: true });
  for (const [path, text] of appended) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    appendFileSync(join(root, path), text);
  }
  return root;
}

function driveApps() {
  for (const config of [APP_CONFIG, BUILTIN_CONFIG]) {
    cruise({
      label: `a well-layered app passes (${config}): shared code and type-only imports are allowed`,
      config,
      targets: [GOOD],
      exit: 0,
      expected: [],
    });
    cruise({
      label: `an app with one crossing per rule fails with all nine, each with its fix (${config})`,
      config,
      targets: [BAD],
      exit: 9,
      expected: BAD_VIOLATIONS,
    });
  }
}

/**
 * The file a consumer gets: `aletha gate boundaries` prints it for the apps' layout, and
 * dependency-cruiser gives the preset's verdicts with it in a folder without `@aletha/core`.
 */
function driveRendered() {
  const role = (name) => `^fixtures/depcruise-electron/[^/]+/src/${name}/`;
  const roles = ["main", "preload", "renderer", "shared"];
  const args = ["gate", "boundaries", ...roles.flatMap((name) => [`--${name}`, role(name)])];
  const root = tempTree([GOOD, BAD], []);
  const { code, out } = aletha(args, root);
  console.log(`## aletha gate boundaries prints the config\n${out}exit ${code}\n`);
  if (code !== 0 || /require\((?!"node:fs"\))|^import /m.test(out)) {
    throw new DriveFailure("gate boundaries: expected exit 0 and a config that loads no package");
  }
  const config = join(root, "dependency-cruiser.cjs");
  writeFileSync(config, out);
  const label = "the rendered file";
  cruise({
    label: `${label}: a well-layered app passes`,
    config,
    targets: [GOOD],
    cwd: root,
    exit: 0,
    expected: [],
  });
  cruise({
    label: `${label}: an app with one crossing per rule fails with all nine, each with its fix`,
    config,
    targets: [BAD],
    cwd: root,
    exit: 9,
    expected: BAD_VIOLATIONS,
  });
  const refused = aletha([...args.slice(0, 2), "--main", "(", ...args.slice(4)], root);
  console.log(
    `## a pattern that does not compile is refused\n${refused.out}exit ${refused.code}\n`,
  );
  if (refused.code !== 1 || !refused.out.includes("--main: is not a valid regular expression")) {
    throw new DriveFailure("gate boundaries: expected a refusal naming --main");
  }
}

function driveTypeOnlyElectron() {
  const event = [
    `${GOOD}/src/renderer/event.ts`,
    'import type { IpcRendererEvent } from "electron";\n\nexport type Event = IpcRendererEvent;\n',
  ];
  cruise({
    label: "an `import type` of a built-in `electron` in the renderer passes",
    config: BUILTIN_CONFIG,
    targets: [GOOD],
    cwd: tempTree([GOOD], [event]),
    exit: 0,
    expected: [],
  });
  cruise({
    label: "an `import type` of an unresolved `electron` (not installed) is reported",
    config: APP_CONFIG,
    targets: [GOOD],
    cwd: tempTree([GOOD], [event]),
    exit: 1,
    expected: [`electron-renderer-no-electron: ${GOOD}/src/renderer/event.ts → electron`],
  });
}

function driveReference() {
  cruise({
    label: "the reference app passes",
    config: REFERENCE_CONFIG,
    targets: REFERENCE_FILES,
    exit: 0,
    expected: [],
  });
  cruise({
    label: "the reference app's preload requiring main.js fails with electron-preload-no-main",
    config: REFERENCE_CONFIG,
    targets: REFERENCE_FILES,
    cwd: tempTree(REFERENCE_FILES, [[`${REFERENCE}/preload.cjs`, 'require("./main.js");\n']]),
    exit: 1,
    expected: [`electron-preload-no-main: ${REFERENCE}/preload.cjs → ${REFERENCE}/main.js`],
  });
  cruise({
    label: "the reference app's renderer importing node:fs fails with electron-renderer-no-node",
    config: REFERENCE_CONFIG,
    targets: REFERENCE_FILES,
    cwd: tempTree(REFERENCE_FILES, [[`${REFERENCE}/renderer.js`, 'import "node:fs";\n']]),
    exit: 1,
    expected: [`electron-renderer-no-node: ${REFERENCE}/renderer.js → fs`],
  });
}

export default function drive() {
  driveApps();
  driveRendered();
  driveTypeOnlyElectron();
  driveReference();
}
