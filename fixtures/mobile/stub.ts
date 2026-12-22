// Installs `device.mjs` as an `adb` with a running emulator behind it into a folder of a test.
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** The commands `aletha drive mobile` runs on a device, and `adb` itself. */
const COMMANDS = [
  ..."adb am cat cmd date getprop input logcat pm ps rm".split(" "),
  ..."screencap screenrecord timeout uiautomator wm".split(" "),
];

/** What a test may set: the devices, what the first one is, and how it behaves. */
export interface World {
  devices: { serial: string; state: string }[];
  properties: Record<string, string>;
  installs: boolean;
  /** Whether the image has the encoder a video needs. */
  encoder: boolean;
  /** Whether a dialog of the system comes in front of every app. */
  covered: boolean;
  /** How many looks at the screen fail because something on it moves. */
  restless: number;
  /** How many pictures of the screen still show a window that fades in, each in another colour. */
  fading: number;
  app: {
    front: string;
    count: number;
    todos: string[];
    typed: string;
    field: boolean;
    dark: boolean;
  };
}

const EMULATOR: World = {
  devices: [{ serial: "emulator-5554", state: "device" }],
  properties: {
    "ro.kernel.qemu": "1",
    "ro.boot.qemu.avd_name": "pixel test",
    "ro.build.version.release": "16",
    "sys.boot_completed": "1",
  },
  installs: true,
  encoder: true,
  covered: false,
  restless: 0,
  fading: 0,
  app: {
    front: "com.android.launcher3",
    count: 0,
    todos: [],
    typed: "",
    field: false,
    dark: false,
  },
};

/** The stub in the new folder `dir`: its `PATH` entry, its world, and what its shell was given. */
export function installDevice(dir: string, change: Partial<World> = {}) {
  const home = join(dir, "device");
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  const own = realpathSync(import.meta.dirname);
  const script = join(home, "device.mjs");
  copyFileSync(join(own, "device.mjs"), script);
  chmodSync(script, 0o755);
  for (const name of COMMANDS) symlinkSync(script, join(bin, name));
  copyFileSync(join(own, "recording.webm"), join(home, "sample.webm"));
  copyFileSync(join(own, "../cockpit/media/greeting.png"), join(home, "sample.png"));
  const file = join(home, "world.json");
  writeFileSync(file, JSON.stringify({ ...EMULATOR, ...change }));
  return {
    bin,
    world: () => JSON.parse(readFileSync(file, "utf8")) as World,
    set: (next: Partial<World>) => {
      const now = JSON.parse(readFileSync(file, "utf8")) as World;
      writeFileSync(file, JSON.stringify({ ...now, ...next }));
    },
    /** Every line the device's shell got, oldest first. */
    lines: () => readFileSync(join(home, "lines.log"), "utf8").split("\n"),
  };
}
