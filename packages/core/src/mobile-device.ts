// What `aletha drive mobile` says to an Android device and how it reads the answers, pure: the one
// function that quotes for the device's shell, the text `input` can type, the devices `adb` lists,
// the answer of a launch, and the colour of a part of the screen. docs/architecture/drive.md,
// "Mobile".
import type { MobileBounds } from "./mobile-tree.ts";

/**
 * `words` as one line for the shell of the device: `adb shell` joins its arguments with blanks and
 * has a shell there read the result again, so each word is quoted here, whatever it holds.
 */
export function deviceCommand(words: readonly string[]): string {
  return words.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
}

/** What `input text` can type: the printable characters of ASCII. */
const TYPED = /^[ -~]+$/;

/**
 * `text` in the parts `input text` has to get one by one: it reads `%s` as a blank, so no part holds
 * one. Null when it holds what `input` cannot type: anything but the printable characters of ASCII.
 */
export function typedParts(text: string): string[] | null {
  return TYPED.test(text) ? text.split(/(?<=%)(?=s)/) : null;
}

/** The keys `press` knows, by the name of Android's key event. */
export const MOBILE_KEYS = {
  back: "KEYCODE_BACK",
  home: "KEYCODE_HOME",
  enter: "KEYCODE_ENTER",
} as const;
export type MobileKey = keyof typeof MOBILE_KEYS;

/** A device `adb devices` lists; `state` is `device` for one that answers. */
export interface MobileDevice {
  readonly serial: string;
  readonly state: string;
}

export function parseMobileDevices(text: string): MobileDevice[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("List of devices attached"));
  return lines.slice(start + 1).flatMap((line) => {
    const [, serial, state] = /^(\S+)\s+(\S.*?)\s*$/.exec(line) ?? [];
    return start === -1 || serial === undefined || state === undefined ? [] : [{ serial, state }];
  });
}

const START_ONE =
  "start one with `emulator -avd <name>` (`emulator -list-avds` prints the names) and wait until it has booted";

/** The one device `wanted` means, by default the only one there is; or why none is chosen. */
export function chosenDevice(
  devices: readonly MobileDevice[],
  wanted: string | undefined,
): { readonly serial: string } | { readonly problem: string } {
  const names = devices.map(({ serial }) => serial).join(", ");
  if (devices.length === 0) return { problem: `no device is running; ${START_ONE}` };
  if (wanted === undefined && devices.length > 1) {
    return {
      problem: `${String(devices.length)} devices are running (${names}); name the one to attach to`,
    };
  }
  const device = devices.find(({ serial }) => wanted === undefined || serial === wanted);
  if (device === undefined) {
    return { problem: `no device ${JSON.stringify(wanted)}; running: ${names}` };
  }
  if (device.state === "device") return { serial: device.serial };
  return {
    problem: `the device ${device.serial} is ${device.state}, not ready; wait until it has booted`,
  };
}

/** The application id in `<application id>` or `<application id>/<activity>`; null for neither. */
export function applicationId(launched: string): string | null {
  const [, id] = /^([a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+)(?:\/\.?[\w.$]+)?$/.exec(launched) ?? [];
  return id ?? null;
}

/** Why `am start -W` started nothing, in its own words; null when the app is on the screen. */
export function launchProblem(answer: string): string | null {
  const lines = answer.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes("Status: ok")) return null;
  return (
    lines.find((line) => /^Error\b/.test(line)) ?? lines.find((line) => line !== "") ?? "no answer"
  );
}

const HEADER_BYTES = 16;
const PIXEL_BYTES = 4;
/** Android's `PixelFormat.RGBA_8888`. */
const RGBA = 1;

/** A colour as `#rrggbb` and which part of the pixels has it, from 0 to 1. */
export interface MobileColour {
  readonly colour: string;
  readonly share: number;
}

/** The pixels of `raw`, the answer of `screencap`; null when it is no such picture. */
function pictureOf(raw: Uint8Array) {
  if (raw.length < HEADER_BYTES) return null;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const whole = raw.length === HEADER_BYTES + width * height * PIXEL_BYTES;
  return whole && view.getUint32(8, true) === RGBA ? { view, width, height } : null;
}

/**
 * The most frequent colour of `raw`, the answer of `screencap`, inside `bounds` (null: the whole
 * screen): the background of what is there. Null when `raw` is no such picture.
 */
export function dominantColour(raw: Uint8Array, bounds: MobileBounds | null): MobileColour | null {
  const picture = pictureOf(raw);
  if (picture === null) return null;
  const { view, width, height } = picture;
  const { left, top, right, bottom } = bounds ?? { left: 0, top: 0, right: width, bottom: height };
  const [endX, endY] = [Math.min(right, width), Math.min(bottom, height)];
  const counts = new Map<number, number>();
  let pixels = 0;
  for (let y = Math.max(0, top); y < endY; y += 1) {
    for (let x = Math.max(0, left); x < endX; x += 1) {
      const colour = view.getUint32(HEADER_BYTES + (y * width + x) * PIXEL_BYTES) >>> 8;
      counts.set(colour, (counts.get(colour) ?? 0) + 1);
      pixels += 1;
    }
  }
  let [best, most] = [0, 0];
  for (const [colour, count] of counts) if (count > most) [best, most] = [colour, count];
  if (pixels === 0) return null;
  return { colour: `#${best.toString(16).padStart(6, "0")}`, share: most / pixels };
}
