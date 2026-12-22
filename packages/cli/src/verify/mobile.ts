import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  MOBILE_KEYS,
  applicationId,
  describeElement,
  findMobileElement,
  launchProblem,
  mobileScreenLines,
  parseMobileScreen,
  parseMobileTarget,
  typedParts,
} from "@aletha/core";
import type { MobileElement, MobileKey, MobileScreen } from "@aletha/core";
import { Command } from "commander";
import { runDrive, sessionOptions, wholeNumber } from "./drive-options.ts";
import type { DriveOptions } from "./drive-options.ts";
import { DriveError } from "./failure.ts";
import type { Device } from "./mobile-adb.ts";
import { colour, screenshot, videoStart, videoStop } from "./mobile-media.ts";
import { attach, closeSession, openSession } from "./mobile-session.ts";
import type { AttachOptions, MobileSession } from "./mobile-session.ts";

// `aletha drive mobile`: an app on an Android emulator, driven through `adb` alone. A target is
// looked up in the accessibility tree of the moment and never given as a coordinate.
// docs/architecture/drive.md, "Mobile".

const TIMEOUT: [number, number] = [1, 600];
const DEFAULT_TIMEOUT = "10";
/** How long an app may take to be in front after it was started. */
const LAUNCH_SECONDS = 10;
const LEVELS = { error: "E", warning: "W", info: "I", debug: "D" } as const;

type Timed = DriveOptions & { timeout: string };

/** The screen as it is now; null while the device cannot give it, with why. */
function screenNow(device: Device): MobileScreen | string {
  const answer = device.bytes("uiautomator", "dump", "/dev/tty").toString("utf8");
  const screen = parseMobileScreen(answer);
  if (screen !== null) return screen;
  return answer.includes("idle state")
    ? "the screen does not come to rest: something on it keeps moving"
    : "the device gave no accessibility tree of its screen";
}

/**
 * Looks at the screen until `look` finds what it looks for or `seconds` are over. The device waits
 * for a screen at rest each time, so this never spins.
 */
function untilSeen<T>(
  device: Device,
  seconds: number,
  look: (screen: MobileScreen) => T | string,
): T {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const screen = screenNow(device);
    const seen = typeof screen === "string" ? screen : look(screen);
    if (typeof seen !== "string") return seen;
    if (Date.now() >= deadline) throw new DriveError(seen);
  }
}

/** The one element `target` means, waited for; ambiguous and outdated targets end the wait. */
function locate(session: MobileSession, target: string, timeout: string): MobileElement {
  const seconds = wholeNumber(timeout, "--timeout", TIMEOUT);
  const meant = parseMobileTarget(target);
  if (meant === null)
    throw new DriveError("a target is a ref, a text or an accessibility id, not empty");
  return untilSeen(session.device, seconds, (screen) => {
    const match = findMobileElement(meant, screen, session.state.refs);
    if ("element" in match) return match.element;
    if (match.later) return match.problem;
    throw new DriveError(match.problem);
  });
}

function snapshot(session: MobileSession, timeout: string): void {
  const seconds = wholeNumber(timeout, "--timeout", TIMEOUT);
  const screen = untilSeen(session.device, seconds, (seen) => seen);
  session.keep({ refs: Object.fromEntries(screen.elements.map(({ ref, key }) => [ref, key])) });
  console.log(`screen of ${screen.packageName || "no app"}:`);
  for (const line of mobileScreenLines(screen)) console.log(line);
}

function tap(session: MobileSession, target: string, timeout: string): void {
  const element = locate(session, target, timeout);
  if (!element.enabled) throw new DriveError(`${describeElement(element)} is disabled`);
  const { left, top, right, bottom } = element.bounds;
  const middle = [(left + right) / 2, (top + bottom) / 2].map((at) => String(Math.floor(at)));
  session.device.shell("input", "tap", ...middle);
  console.log(`ok: tap ${describeElement(element)}`);
}

function type({ device }: MobileSession, text: string): void {
  const parts = typedParts(text);
  if (parts === null) {
    throw new DriveError(
      `Android's \`input text\` types the printable characters of ASCII only, not ${JSON.stringify(text)}`,
    );
  }
  for (const part of parts) device.shell("input", "text", part);
  console.log(`ok: type ${JSON.stringify(text)}`);
}

function press({ device }: MobileSession, key: string): void {
  if (!Object.hasOwn(MOBILE_KEYS, key)) {
    throw new DriveError(
      `no key ${JSON.stringify(key)}; keys: ${Object.keys(MOBILE_KEYS).join(", ")}`,
    );
  }
  device.shell("input", "keyevent", MOBILE_KEYS[key as MobileKey]);
  // An app that is left moves away for a while, and one started meanwhile would go with it.
  screenNow(device);
  console.log(`ok: press ${key}`);
}

function install({ device }: MobileSession, app: string): void {
  if (!app.endsWith(".apk") || !existsSync(app)) {
    throw new DriveError(`install takes an .apk file that exists, got ${JSON.stringify(app)}`);
  }
  device.install(resolve(app));
  console.log(`installed: ${app}`);
}

/** The activity Android's launcher starts for the app `id`. */
function launcherOf(device: Device, id: string): string {
  const category = "android.intent.category.LAUNCHER";
  const answer = device.shell("cmd", "package", "resolve-activity", "--brief", "-c", category, id);
  const activity = answer.trim().split("\n").at(-1)?.trim() ?? "";
  if (activity.startsWith(`${id}/`)) return activity;
  throw new DriveError(`${id} is not installed or has no screen the launcher starts`);
}

/** Starts the app anew, so what it kept only in memory is gone; with `clear` its data as well. */
function launch(session: MobileSession, app: string, clear: boolean): void {
  const { device } = session;
  const id = applicationId(app);
  if (id === null) {
    throw new DriveError(
      `launch takes an application id such as com.example.app, or <id>/<activity>, got ${JSON.stringify(app)}`,
    );
  }
  const activity = app.includes("/") ? app : launcherOf(device, id);
  if (clear && device.shell("pm", "clear", id).trim() !== "Success") {
    throw new DriveError(`the data of ${id} cannot be removed; is it installed?`);
  }
  const launchedAt = /^\d+\.\d{3}/.exec(device.shell("date", "+%s.%N"))?.[0];
  if (launchedAt === undefined) throw new DriveError("the device does not tell its time");
  // Before the start: one that fails, crashes or stays covered has a log, and may still run.
  const started = [...new Set([...session.state.started, id])];
  session.keep({ app: { id, launchedAt }, started, refs: {} });
  const problem = launchProblem(device.shell("am", "start", "-S", "-W", "-n", activity));
  if (problem !== null) throw new DriveError(`cannot launch ${app}: ${problem}`);
  // Android says so once the app has drawn, whatever is in front of it by then.
  untilSeen(device, LAUNCH_SECONDS, (screen) =>
    screen.packageName === id ? screen : `${id} was started, but ${screen.packageName} is in front`,
  );
  console.log(`launched: ${id}${clear ? ", its data removed before" : ""}`);
}

/** What the app logged since it was launched, each line behind `|`. */
function logs({ device, state, name }: MobileSession, level: string): void {
  if (state.app === null) {
    throw new DriveError(`no app was launched in session "${name}"`);
  }
  if (!Object.hasOwn(LEVELS, level)) {
    throw new DriveError(
      `no level ${JSON.stringify(level)}; levels: ${Object.keys(LEVELS).join(", ")}`,
    );
  }
  const { id, launchedAt } = state.app;
  const packages = device.shell("pm", "list", "packages", "-U", id).split("\n");
  const user = packages
    .map((line) => line.trim().split(" uid:"))
    .find(([known]) => known === `package:${id}`)?.[1];
  if (user === undefined) throw new DriveError(`${id} is not installed any more`);
  const filter = `*:${LEVELS[level as keyof typeof LEVELS]}`;
  const text = device.shell("logcat", "-d", "-v", "tag", `--uid=${user}`, "-T", launchedAt, filter);
  const lines = text.split(/\r?\n/).filter((line) => line !== "" && !line.startsWith("--------- "));
  for (const line of lines) {
    console.log(`| ${stripVTControlCharacters(line).replace(/\p{Cc}/gu, " ")}`);
  }
  console.log(
    `${String(lines.length)} ${lines.length === 1 ? "line" : "lines"} of ${id} since its launch`,
  );
}

const run = async (action: () => void): Promise<void> => {
  process.exitCode = await runDrive("mobile", () => {
    action();
    return [];
  });
};

/** Adds an action that works on an attached session. */
function timed(command: Command): Command {
  return sessionOptions(command).option(
    "--timeout <seconds>",
    "seconds to wait for it, 1 to 600",
    DEFAULT_TIMEOUT,
  );
}

const TARGET_HELP =
  "a ref of the last snapshot (e3), a text, or an accessibility id (id=Close); text=e3 for a text that reads like a ref";

/** The actions that find something on the screen. */
function screenActions(mobile: Command): void {
  timed(mobile.command("snapshot"))
    .description("print the accessibility tree of the screen, one element per line with its ref")
    .action((options: Timed) =>
      run(() => {
        snapshot(openSession(options), options.timeout);
      }),
    );
  timed(mobile.command("tap <target>"))
    .description(`tap one element: ${TARGET_HELP}`)
    .action((target: string, options: Timed) =>
      run(() => {
        tap(openSession(options), target, options.timeout);
      }),
    );
  timed(mobile.command("wait <target>"))
    .description("wait until one element is on the screen")
    .action((target: string, options: Timed) =>
      run(() => {
        const element = locate(openSession(options), target, options.timeout);
        console.log(`ok: ${describeElement(element)} is on the screen`);
      }),
    );
  timed(mobile.command("colour [target]"))
    .description("print the most frequent colour of one element, or of the whole screen")
    .action((target: string | undefined, options: Timed) =>
      run(() => {
        const session = openSession(options);
        colour(session, target === undefined ? null : locate(session, target, options.timeout));
      }),
    );
}

/** The actions that need no look at the screen. */
function appActions(mobile: Command): void {
  sessionOptions(mobile.command("install <apk>"))
    .description("install an app on the device, over an older one of the same id")
    .action((app: string, options: DriveOptions) =>
      run(() => {
        install(openSession(options), app);
      }),
    );
  sessionOptions(mobile.command("launch <id>"))
    .description("start an app anew by its application id, or <id>/<activity>")
    .option("--clear", "remove the app's data first, as after a fresh install")
    .action((app: string, options: DriveOptions & { clear?: boolean }) =>
      run(() => {
        launch(openSession(options), app, options.clear === true);
      }),
    );
  sessionOptions(mobile.command("type <text>"))
    .description("type text into the field that has the focus; printable ASCII only")
    .action((text: string, options: DriveOptions) =>
      run(() => {
        type(openSession(options), text);
      }),
    );
  sessionOptions(mobile.command("press <key>"))
    .description(`press a key: ${Object.keys(MOBILE_KEYS).join(", ")}`)
    .action((key: string, options: DriveOptions) =>
      run(() => {
        press(openSession(options), key);
      }),
    );
  sessionOptions(mobile.command("logs [level]"))
    .description(
      "print what the app logged since its launch (error|warning|info|debug, default: info)",
    )
    .action((level: string | undefined, options: DriveOptions) =>
      run(() => {
        logs(openSession(options), level ?? "info");
      }),
    );
}

type Named = DriveOptions & { name?: string };

function mediaActions(mobile: Command): void {
  sessionOptions(mobile.command("screenshot"))
    .description("save a PNG of the screen in the output directory")
    .option("--name <name>", "file name without .png")
    .action((options: Named) =>
      run(() => {
        screenshot(openSession(options), options.name);
      }),
    );
  const video = mobile.command("video").description("record the screen, 170 seconds at most");
  sessionOptions(video.command("start"))
    .description("start recording the screen into a WebM video")
    .option("--name <name>", "file name without .webm")
    .action((options: Named) =>
      run(() => {
        videoStart(openSession(options), options.name);
      }),
    );
  sessionOptions(video.command("stop"))
    .description("stop the video and save it in the output directory")
    .action((options: DriveOptions) =>
      run(() => {
        videoStop(openSession(options));
      }),
    );
}

/** `aletha drive mobile <action>`. */
export function mobileCommand(): Command {
  const mobile = new Command("mobile").description(
    "drive an app on a running Android emulator through adb; it starts no emulator itself",
  );
  sessionOptions(mobile.command("attach [device]"))
    .description("attach to a running emulator, e.g. emulator-5554; without a name to the only one")
    .option("--allow-device <serial>", "attach to this phone or tablet although it is no emulator")
    .action((device: string | undefined, options: AttachOptions) =>
      run(() => {
        attach(device, options);
      }),
    );
  appActions(mobile);
  screenActions(mobile);
  mediaActions(mobile);
  sessionOptions(mobile.command("close"))
    .description(
      "stop the app and a running video; the emulator runs on and the app stays installed",
    )
    .action((options: DriveOptions) =>
      run(() => {
        const { session } = options;
        const open = closeSession(options);
        console.log(`closed: session ${session}${open ? "" : " was not open"}`);
      }),
    );
  return mobile;
}
