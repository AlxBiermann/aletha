import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { deviceCommand } from "@aletha/core";
import { DriveError } from "./failure.ts";

// The calls of `aletha drive mobile` to `adb`, the one tool it needs. A command for the device goes
// through `deviceCommand`, so nothing a caller passes is read by the device's shell.

/** The most a call may answer with: the picture of a large screen is 35 MB. */
const MAX_BYTES = 256 * 1024 * 1024;
const CALL_SECONDS = 60;
/** An app of some hundred megabytes takes a while to reach the device. */
const INSTALL_SECONDS = 240;

const MISSING =
  "adb is not on the PATH and not in ANDROID_HOME; install Android's platform tools (brew install android-platform-tools, or https://developer.android.com/tools/releases/platform-tools)";

/** Where `adb` can be: on the `PATH`, else in the SDK the environment names. */
function places(): string[] {
  const { ANDROID_HOME, ANDROID_SDK_ROOT } = process.env;
  const sdks = [ANDROID_HOME, ANDROID_SDK_ROOT].filter((sdk) => sdk !== undefined && sdk !== "");
  return ["adb", ...sdks.map((sdk) => join(sdk ?? "", "platform-tools/adb"))];
}

interface Answer {
  readonly code: number;
  readonly out: Buffer;
  /** The first line that says something, of the error output before the other. */
  readonly line: string;
}

const firstLine = (...texts: readonly string[]): string =>
  texts
    .flatMap((text) => text.split("\n"))
    .map((line) => stripVTControlCharacters(line).trim())
    .find((line) => line !== "" && !line.startsWith("* daemon")) ?? "no output";

/** Runs `adb <args>` where it is found first. */
function run(args: readonly string[], seconds: number): Answer {
  for (const adb of places()) {
    const { error, status, stdout, stderr } = spawnSync(adb, args, {
      timeout: seconds * 1000,
      maxBuffer: MAX_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") continue;
    if (code === "ETIMEDOUT") {
      throw new DriveError(`adb did not answer within ${String(seconds)} s: adb ${args.join(" ")}`);
    }
    if (error) throw new DriveError(`cannot run adb: ${error.message}`);
    const line = firstLine(stderr.toString("utf8"), stdout.subarray(0, 4096).toString("utf8"));
    return { code: status ?? 1, out: stdout, line };
  }
  throw new DriveError(MISSING);
}

/** The answer of `adb devices`; `adb` starts its own server for it when none runs. */
export function listDevices(): string {
  const { code, out, line } = run(["devices"], CALL_SECONDS);
  if (code !== 0) throw new DriveError(`adb devices failed: ${line}`);
  return out.toString("utf8");
}

/** The device `serial`, as `adb` reaches it. */
export class Device {
  readonly serial: string;

  constructor(serial: string) {
    this.serial = serial;
  }

  /** Runs `words` in the device's shell; its bytes. A command that fails there is a refusal. */
  bytes(...words: readonly string[]): Buffer {
    return this.#answer("exec-out", deviceCommand(words));
  }

  /** As `bytes`, but the text; `exec-out` hides the exit code, which this one reads. */
  shell(...words: readonly string[]): string {
    return this.#answer("shell", deviceCommand(words)).toString("utf8");
  }

  /**
   * Starts `words` in the background on the device, where they outlive this call; their process.
   * The only line that is more than quoted words, and none of it is a caller's.
   */
  start(...words: readonly string[]): number {
    const line = `nohup ${deviceCommand(words)} >/dev/null 2>&1 </dev/null & echo $!`;
    const pid = Number(this.#answer("shell", line).toString("utf8").trim());
    if (Number.isSafeInteger(pid) && pid > 1) return pid;
    throw new DriveError(`the device ${this.serial} did not start ${words[0] ?? ""}`);
  }

  property(name: string): string {
    return this.shell("getprop", name).trim();
  }

  /** Installs the file `apk`, over an older one of the same app. */
  install(apk: string): void {
    const { code, line, out } = run(["-s", this.serial, "install", "-r", apk], INSTALL_SECONDS);
    if (code === 0 && /^Success$/m.test(out.toString("utf8"))) return;
    throw new DriveError(`cannot install ${apk}: ${line}`);
  }

  #answer(kind: "shell" | "exec-out", line: string): Buffer {
    const { code, out, line: said } = run(["-s", this.serial, kind, line], CALL_SECONDS);
    if (code === 0) return out;
    if (/^(?:adb: |error: )/.test(said)) {
      throw new DriveError(`the device ${this.serial} does not answer (${said}); attach again`);
    }
    throw new DriveError(`${line} failed on the device: ${said}`);
  }
}
