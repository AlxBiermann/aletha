// Checks the built app without a device: what is in the APK is what Android's launcher would show.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const DIR = import.meta.dirname;
export const APK = join(DIR, "build/outputs/apk/debug/reference-app-debug.apk");
export const build = "./gradlew --no-daemon assembleDebug";
const BUILD_TOOLS = "build-tools/36.0.0";
const EXPECTED = [
  "package: name='com.example.reference' versionCode='1' versionName='1.0.0'",
  "application-label:'Aletha reference app'",
  "launchable-activity: name='com.example.reference.MainActivity'",
];

/** `aapt2` of the Android SDK the environment names; null without one. */
export function sdkTool() {
  const { ANDROID_HOME } = process.env;
  const tool = ANDROID_HOME ? join(ANDROID_HOME, BUILD_TOOLS, "aapt2") : "";
  return tool !== "" && existsSync(tool) ? tool : null;
}

function smoke() {
  const tool = sdkTool();
  if (tool === null) throw new Error(`ANDROID_HOME names no Android SDK with ${BUILD_TOOLS}`);
  if (!existsSync(APK)) throw new Error(`the app is not built; run ${build}`);
  const { status, stdout, stderr } = spawnSync(tool, ["dump", "badging", APK], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (status !== 0) throw new Error(`aapt2 cannot read the APK: ${stderr}`);
  for (const line of EXPECTED) {
    if (!stdout.includes(line)) throw new Error(`the APK has no ${line}:\n${stdout}`);
    console.log(line);
  }
  if (stdout.includes("uses-permission:"))
    throw new Error(`the APK asks for a permission:\n${stdout}`);
}

if (import.meta.main) {
  try {
    smoke();
    console.log("smoke ok: mobile");
  } catch (error) {
    console.error(`smoke failed: mobile: ${error.message}`);
    process.exitCode = 1;
  }
}
