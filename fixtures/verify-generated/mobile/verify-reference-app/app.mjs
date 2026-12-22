// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const APK = "build/outputs/apk/debug/reference-app-debug.apk";
const BUILD = "./gradlew --no-daemon assembleDebug";
const ID = "com.example.reference";
/** What the build command reads. */
const INPUTS = ["src", "build.gradle", "settings.gradle", "gradle", "gradlew"];

/** The first of `path` and everything below it that was modified after `time`, or null. */
function newer(root, path, time) {
  const stat = statSync(join(root, path));
  if (stat.mtimeMs > time) return path;
  if (!stat.isDirectory()) return null;
  for (const name of readdirSync(join(root, path))) {
    const found = newer(root, `${path}/${name}`, time);
    if (found !== null) return found;
  }
  return null;
}

/** What `adb devices` prints, from the `PATH` or the SDK in `ANDROID_HOME`; null without `adb`. */
function devices() {
  const sdk = process.env.ANDROID_HOME;
  for (const adb of ["adb", ...(sdk ? [join(sdk, "platform-tools/adb")] : [])]) {
    const { status, stdout } = spawnSync(adb, ["devices"], { encoding: "utf8" });
    if (status === 0) return stdout;
  }
  return null;
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  for (const input of INPUTS) {
    if (!existsSync(join(ctx.root, input))) {
      ctx.fail(`${input} is missing; restore it with git restore ${input}`);
    }
  }
  if (!existsSync(join(ctx.root, APK))) ctx.fail(`${APK} is missing; run ${BUILD}`);
  const built = statSync(join(ctx.root, APK)).mtimeMs;
  for (const input of INPUTS) {
    const changed = newer(ctx.root, input, built);
    if (changed !== null) ctx.fail(`${APK} is older than ${changed}; run ${BUILD}`);
  }
  const listed = devices();
  if (listed === null) {
    ctx.fail("adb is not on the PATH and not in ANDROID_HOME; install Android's platform tools");
  }
  if (!/^emulator-\d+\tdevice$/m.test(listed)) {
    ctx.fail(
      "no emulator runs; start one with emulator -avd <name>, emulator -list-avds prints the names",
    );
  }
}

/** One `aletha drive mobile` call in the run's session; resolves to `{ code, out }`. */
export function mobile(ctx, label, args, expect = {}) {
  return ctx.aletha(["drive", "mobile", ...args, "--session", ctx.session], { label, ...expect });
}

/** Installs the built app on the emulator that runs and starts it as after a fresh install. */
export async function launch(ctx) {
  await mobile(ctx, "attach to the emulator", ["attach"]);
  await mobile(ctx, "install the built app", ["install", APK]);
  await mobile(ctx, "start it with its data removed", ["launch", ID, "--clear"]);
  return { url: null, stop: () => {} };
}

/** Starts the app again; what it kept only in memory is gone. */
export function restart(ctx) {
  return mobile(ctx, "start the app again", ["launch", ID]);
}

/**
 * Asserts the whole screen of the app: the count, the text of the field, whether the refusal shows,
 * the todos in their order, and the switch. What is not given is as after a first start.
 */
export async function screen(ctx, label, state = {}) {
  const { count = 0, field = "", refused = false, todos = [], dark = false } = state;
  const expected = [
    'text "Aletha reference app"',
    `button "Count: ${count}"`,
    `textbox "New todo"${field === "" ? "" : `: ${JSON.stringify(field)}`}`,
    'button "Add"',
    ...(refused ? ['text "Enter a todo first"'] : []),
    ...todos.map((todo) => `text ${JSON.stringify(todo)}`),
    `checkbox "Dark mode" [${dark ? "checked" : "not checked"}]`,
  ];
  const { out } = await mobile(ctx, label, ["snapshot"], { includes: [`screen of ${ID}:`] });
  const [, ...lines] = out.trimEnd().split("\n");
  const found = lines.map((line) =>
    line.replace(/^ *- /, "").replace(/(?: \[focused\])? \[ref=e\d+\]$/, ""),
  );
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    ctx.fail(`${label}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`);
  }
}

/** Fails when the app logged a crash; its own line says that it got ready. */
export function noCrash(ctx) {
  return mobile(ctx, "the app got ready and logged no crash", ["logs", "info"], {
    includes: ["I/ReferenceApp: reference app ready"],
    excludes: ["AndroidRuntime: FATAL"],
  });
}
