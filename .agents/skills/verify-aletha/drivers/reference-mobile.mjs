// Driver of features/reference-mobile.md: the Android reference app is built from its own files in
// a temp copy, its smoke passes, and its committed generated skill drives every feature on the
// emulator that runs. Contract: ../SKILL.md. It starts no emulator and fails at once without one.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  aletha,
  copyFixture,
  git,
  node,
} from "../scripts/drive.mjs";

const APP = "reference/mobile";
const SKILL = join(FIXTURES, "verify-generated/mobile/verify-reference-app");
export const fixtures = [
  "build.gradle",
  "settings.gradle",
  "gradlew",
  "gradle/verification-metadata.xml",
  "gradle/wrapper",
  "smoke.mjs",
  "src/main",
].map((path) => `${APP}/${path}`);

const BUILD = ["./gradlew", "--no-daemon", "--quiet", "assembleDebug"];
/** How long a first build may take, with Gradle and the plugin still to be downloaded. */
const BUILD_TIMEOUT_MS = 15 * 60 * 1000;

/** Fails unless `adb`, a running emulator, a JDK and the Android SDK are there. */
export function checkDevice() {
  const { ANDROID_HOME, JAVA_HOME } = ENV;
  const adbs = ["adb", ...(ANDROID_HOME ? [join(ANDROID_HOME, "platform-tools/adb")] : [])];
  const listed = adbs
    .map((adb) => spawnSync(adb, ["devices"], { encoding: "utf8", env: ENV }))
    .find(({ status }) => status === 0);
  const problems = [];
  if (listed === undefined) problems.push("adb is not on the PATH and not in ANDROID_HOME");
  else if (!/^emulator-\d+\tdevice$/m.test(listed.stdout)) {
    problems.push("adb lists no running emulator");
  }
  if (!ANDROID_HOME || !existsSync(join(ANDROID_HOME, "platforms/android-36"))) {
    problems.push("ANDROID_HOME names no SDK with platforms;android-36 and build-tools;36.0.0");
  }
  const java = JAVA_HOME ? join(JAVA_HOME, "bin/java") : "java";
  if (spawnSync(java, ["-version"], { env: ENV }).status !== 0) problems.push("no JDK 21");
  if (problems.length > 0) {
    throw new DriveFailure(
      `${problems.join("; ")}; docs/architecture/drive.md, "Mobile", says how to set them up`,
    );
  }
}

/** Builds the reference app in a temp copy of its files; the copy's path. */
export function buildApp() {
  const dir = copyFixture(APP);
  git(["init", "-q"], dir);
  const [command, ...args] = BUILD;
  console.log(`$ ${BUILD.join(" ")}   (cwd: temp copy of fixtures/${APP})`);
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: dir,
    encoding: "utf8",
    env: ENV,
    timeout: BUILD_TIMEOUT_MS,
  });
  if (status !== 0) throw new DriveFailure(`the build failed:\n${stdout}${stderr}`);
  console.log("exit 0");
  return dir;
}

export default function drive() {
  checkDevice();
  const dir = buildApp();
  const smoke = node([join(dir, "smoke.mjs")], dir);
  process.stdout.write(`$ node smoke.mjs\n${smoke.stdout}${smoke.stderr}`);
  if (smoke.code !== 0 || !smoke.stdout.endsWith("smoke ok: mobile\n")) {
    throw new DriveFailure("the smoke did not end with `smoke ok: mobile`");
  }
  for (const feature of ["counter", "todos", "dark-mode"]) {
    const args = ["verify", "drive", feature, "--skill", SKILL, "--root", dir];
    const { code, out } = aletha(args, dir);
    const last = out.trimEnd().split("\n").at(-1);
    console.log(`$ aletha verify drive ${feature}\n${last}\nexit ${code}`);
    if (code !== 0 || last !== `verify drive ${feature}: ok`) {
      throw new DriveFailure(`${BIN} verify drive ${feature}:\n${out}`);
    }
  }
}
