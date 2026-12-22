import { chosenDevice, parseMobileDevices, parseMobileState } from "@aletha/core";
import type { MobileState } from "@aletha/core";
import type { DriveOptions } from "./drive-options.ts";
import { sessionDir } from "./drive-options.ts";
import { readState, removeState, writeState } from "./drive-state.ts";
import { DriveError } from "./failure.ts";
import { Device, listDevices } from "./mobile-adb.ts";
import { artifactPath, baseDir } from "./paths.ts";

// The session of `aletha drive mobile`: which device it is attached to, the app it launched and the
// refs of its last snapshot. One file in the session's folder; on the device nothing is kept but a
// recording that runs.

const STATE = "mobile-state.json";

/** One call of a session. */
export interface MobileSession {
  readonly name: string;
  readonly out: string;
  readonly state: MobileState;
  readonly device: Device;
  /** Keeps `change` for the next call. */
  readonly keep: (change: Partial<MobileState>) => void;
  /** `file` as an `artifact:` line prints it. */
  readonly shown: (file: string) => string;
}

function stateOf(out: string, session: string): MobileState | null {
  const repair = `run \`aletha drive mobile attach --session ${session}\` after removing it`;
  return readState(out, STATE, parseMobileState, repair);
}

/** The session of `options`; refused when it is attached to nothing. */
export function openSession(options: DriveOptions): MobileSession {
  const out = sessionDir(options);
  const { session: name } = options;
  const state = stateOf(out, name);
  if (state === null) {
    throw new DriveError(
      `session "${name}" is attached to no device; run \`aletha drive mobile attach --session ${name}\``,
    );
  }
  return {
    name,
    out,
    state,
    device: new Device(state.serial),
    keep: (change) => {
      writeState(out, STATE, { ...state, ...change });
    },
    shown: (file) => artifactPath(baseDir(process.cwd(), options.out), file),
  };
}

/** Where a recording of the session `name` lies on the device. */
export const recordingOn = (name: string): string => `/data/local/tmp/aletha-${name}.webm`;

/** Whether the process `pid` on `device` is a recording: its number may belong to another by now. */
export function records(device: Device, pid: number): boolean {
  const running = device.shell("ps", "-A", "-o", "PID,NAME").split("\n");
  return running.some(
    (line) => line.trim().split(/\s+/).join(" ") === `${String(pid)} screenrecord`,
  );
}

/** Ends the session's recording and its apps; what the device did not let go of. */
function release({ device, name, state }: MobileSession): string | null {
  try {
    if (state.video !== null) {
      if (records(device, state.video.pid)) device.shell("kill", String(state.video.pid));
      device.shell("rm", "-f", recordingOn(name));
    }
    for (const id of state.started) device.shell("am", "force-stop", id);
    return null;
  } catch (error) {
    if (!(error instanceof DriveError)) throw error;
    return error.message;
  }
}

/** Ends the session, whatever state its device is in; false when it was not attached. */
export function closeSession(options: DriveOptions): boolean {
  const out = sessionDir(options);
  if (stateOf(out, options.session) === null) return false;
  const session = openSession(options);
  const problem = release(session);
  if (session.state.video !== null) {
    console.log(`drive mobile: discarded the unfinished video "${session.state.video.name}"`);
  }
  if (problem !== null) console.log(`drive mobile: nothing was ended on the device: ${problem}`);
  return removeState(out, STATE);
}

const isEmulator = (device: Device) =>
  device.property("ro.kernel.qemu") === "1" || device.property("ro.boot.qemu") === "1";

/** What the device says of itself, as one word: it is output of the device. */
const word = (text: string) => text.replace(/[^\w.-]+/g, "_").slice(0, 60);

export interface AttachOptions extends DriveOptions {
  /** The serial number of a phone or tablet the caller lends to the drive. */
  allowDevice?: string;
}

/**
 * Attaches the session to the device `wanted`, by default the only one that runs. A drive installs
 * apps and removes their data, so a device that is no emulator has to be named with
 * `--allow-device`.
 */
export function attach(wanted: string | undefined, options: AttachOptions): void {
  const out = sessionDir(options);
  const chosen = chosenDevice(parseMobileDevices(listDevices()), wanted);
  if ("problem" in chosen) throw new DriveError(chosen.problem);
  const { serial } = chosen;
  const device = new Device(serial);
  const emulator = isEmulator(device);
  if (!emulator && options.allowDevice !== serial) {
    throw new DriveError(
      `${serial} is no emulator, and a drive installs apps and removes their data there; to lend it to the drive all the same, pass --allow-device ${serial}`,
    );
  }
  if (device.property("sys.boot_completed") !== "1") {
    throw new DriveError(
      `${serial} has not booted yet; attach again once it shows its home screen`,
    );
  }
  if (closeSession(options)) {
    console.log(`drive mobile: closed stale session "${options.session}" before attaching`);
  }
  device.shell("input", "keyevent", "KEYCODE_WAKEUP");
  device.shell("wm", "dismiss-keyguard");
  writeState(out, STATE, { schema: 1, serial, app: null, started: [], refs: {}, video: null });
  const kind = emulator ? `emulator ${word(device.property("ro.boot.qemu.avd_name"))}` : "device";
  const android = word(device.property("ro.build.version.release"));
  console.log(`attached: ${serial} (${kind}, Android ${android}, session ${options.session})`);
}
