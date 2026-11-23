// Driver of features/reference-electron.md: the smoke of the Electron reference fixture
// fixtures/reference/electron/ (docs/architecture.md, "Reference fixtures"), run as the `fixtures`
// CI job runs it, and its failure when Electron's binary is missing. Needs the fixture's install
// and the binary; never downloads: without them it fails at once and names the command.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { DriveFailure, ENV, FIXTURES, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = [
  "reference/electron/package.json",
  "reference/electron/pnpm-lock.yaml",
  "reference/electron/smoke.mjs",
];

const APP = join(FIXTURES, "reference/electron");
const ELECTRON = join(APP, "node_modules/electron");
const INSTALL = "pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts";
const DOWNLOAD = "pnpm --dir fixtures/reference/electron exec install-electron";
/** The smoke's checks, in order; each must print `ok: <check>`. */
const CHECKS = [
  "DevTools listen on 127.0.0.1 at an ephemeral port",
  'the window shows "Trellis reference app"',
  'the page shows "Electron 45.4.1", answered by the main process over IPC',
  "no Node in the page; window.app exposes only version()",
  "one click on the counter shows Count: 1",
  'Add with an empty input shows "Enter a todo first" and adds nothing',
  'Enter adds "Buy milk" and hides the alert',
  "Dark mode is checked",
  "Dark mode stays checked after a reload",
  'the console shows "reference app ready"',
  "window.close() quit the app with exit 0",
  "no process of the app is left",
];
const MISSING =
  "smoke failed: electron: the Electron 45.4.1 binary is missing and its download failed; " +
  `run \`${DOWNLOAD}\``;

/** Fails unless the fixture is installed and Electron's binary is there. */
function checkInstall() {
  if (!existsSync(join(ELECTRON, "install.js"))) {
    throw new DriveFailure(`the fixture is not installed: run \`${INSTALL}\` first`);
  }
  const pathFile = join(ELECTRON, "path.txt");
  const binary = existsSync(pathFile) && join(ELECTRON, "dist", readFileSync(pathFile, "utf8"));
  if (!binary || !existsSync(binary)) {
    throw new DriveFailure(`Electron's binary is missing: run \`${DOWNLOAD}\` first`);
  }
}

/** A port on 127.0.0.1 that nothing listens on (it was free a moment ago). */
function closedPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * Electron download settings that take precedence over `ELECTRON_MIRROR` in `@electron/get`
 * (`npm_config_electron_mirror`, a package config, a custom dir or file name); none reaches the
 * smoke.
 */
const DOWNLOAD_OVERRIDES = /^(npm_config_electron_|npm_package_config_electron_|electron_custom_)/i;

/** Runs the smoke with `env` added; Linux without a display gets one from `xvfb-run -a`. */
function smoke(env) {
  const script = join(APP, "smoke.mjs");
  const headless = process.platform === "linux" && !process.env.DISPLAY;
  const [command, args] = headless
    ? ["xvfb-run", ["-a", process.execPath, script]]
    : [process.execPath, [script]];
  const base = Object.entries(ENV).filter(([key]) => !DOWNLOAD_OVERRIDES.test(key));
  const full = { ...Object.fromEntries(base), ...env };
  const result = spawnSync(command, args, { cwd: APP, encoding: "utf8", env: full });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

/** When Electron's installer last wrote the real install (it rewrites `path.txt` on every unpack). */
const installStamp = () => statSync(join(ELECTRON, "path.txt")).mtimeMs;

/** Prints a step's exit code; fails with `problems` when there are any. */
function report(label, code, problems) {
  console.log(`exit ${code}`);
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
}

function driveSmoke() {
  const label = "the smoke, as the fixtures job runs it";
  console.log(`## ${label}`);
  console.log("$ node fixtures/reference/electron/smoke.mjs");
  const { code, stdout, stderr } = smoke({});
  process.stdout.write(stdout);
  const lines = stdout.trimEnd().split("\n");
  const problems = [
    ...(code === 0 ? [] : [`expected exit 0, got ${code}:\n${stderr}`]),
    ...CHECKS.filter((check) => !lines.includes(`ok: ${check}`)).map((c) => `missing "ok: ${c}"`),
    ...(lines.at(-1) === "smoke ok: electron" ? [] : ['the last line is not "smoke ok: electron"']),
    ...(/\b\d{4,5}\b|\/(tmp|var|private)\//.test(stdout)
      ? ["the output names a port or path"]
      : []),
  ];
  report(label, code, problems);
}

/**
 * The binary missing: Electron's own `ELECTRON_OVERRIDE_DIST_PATH` names a folder that does not
 * exist, its download cache is empty and its mirror a closed port, so nothing is downloaded and
 * the real install (which the installer would unpack into) stays as it is.
 */
async function driveMissingBinary() {
  const label = "a missing binary fails and names the download command";
  console.log(`## ${label}`);
  console.log(
    "$ ELECTRON_OVERRIDE_DIST_PATH=<missing dir> electron_config_cache=<empty dir> " +
      "ELECTRON_MIRROR=http://127.0.0.1:<closed port>/ node fixtures/reference/electron/smoke.mjs",
  );
  const temp = makeTempDir();
  const before = installStamp();
  const { code, stdout, stderr } = smoke({
    ELECTRON_OVERRIDE_DIST_PATH: join(temp, "missing"),
    electron_config_cache: join(temp, "cache"),
    ELECTRON_MIRROR: `http://127.0.0.1:${await closedPort()}/`,
  });
  const last = stderr.trimEnd().split("\n").at(-1);
  process.stdout.write(`${stdout}${last}\n`);
  const problems = [
    ...(code === 1 ? [] : [`expected exit 1, got ${code}`]),
    ...(last === MISSING ? [] : [`expected the last line "${MISSING}"`]),
    ...(stdout.includes("smoke ok") ? ['unexpected "smoke ok"'] : []),
    ...(installStamp() === before ? [] : ["the installer rewrote the real install"]),
  ];
  report(label, code, problems);
}

export default async function drive() {
  checkInstall();
  driveSmoke();
  await driveMissingBinary();
}
