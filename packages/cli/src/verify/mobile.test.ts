import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import {
  chosenDevice,
  deviceCommand,
  dominantColour,
  findMobileElement,
  launchProblem,
  mobileScreenLines,
  parseMobileDevices,
  parseMobileScreen,
  setWebmDuration,
  typedParts,
} from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { installDevice } from "../../../../fixtures/mobile/stub.ts";
import type { World } from "../../../../fixtures/mobile/stub.ts";
import { runCli } from "../testing/index.ts";
import { cleanTemps, tempDir } from "./drive-web-harness.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/mobile");
const APP = "com.example.reference";
const PHONE = {
  devices: [{ serial: "R5CT", state: "device" }],
  properties: { "sys.boot_completed": "1", "ro.build.version.release": "15" },
};

afterEach(cleanTemps);

/** A folder with a stub device; `mobile` runs one action there. */
function device(change: Partial<World> = {}) {
  const cwd = tempDir();
  const stub = installDevice(cwd, change);
  const env = { ...process.env, PATH: [stub.bin, process.env.PATH ?? ""].join(delimiter) };
  const mobile = (...args: string[]) => runCli(["drive", "mobile", ...args], { cwd, env });
  const ok = (...args: string[]): string => {
    const { status, stdout, stderr } = mobile(...args);
    expect([status, stderr], args.join(" ")).toEqual([0, ""]);
    return stdout;
  };
  const refused = (...args: string[]): string => {
    const { status, stdout, stderr } = mobile(...args);
    expect([status, stdout], args.join(" ")).toEqual([1, ""]);
    expect(stderr).toMatch(/^drive mobile: [^\n]+\n$/);
    return stderr;
  };
  return { ...stub, cwd, mobile, ok, refused };
}

/** A stub device whose session has the app on the screen. */
function launched(change: Partial<World> = {}) {
  const stub = device(change);
  stub.ok("attach");
  stub.ok("launch", APP);
  return stub;
}

const files = (cwd: string, name: string) => join(cwd, ".aletha/.cache/drive/aletha", name);

describe("which device", () => {
  it("is the only emulator, and says what it is", () => {
    expect(device().ok("attach")).toBe(
      "attached: emulator-5554 (emulator pixel_test, Android 16, session aletha)\n",
    );
  });

  it.each<[string, Partial<World>, string[], RegExp]>([
    ["none runs", { devices: [] }, [], /no device is running; start one with `emulator -avd/],
    [
      "two run and none is named",
      {
        devices: [
          { serial: "emulator-5554", state: "device" },
          { serial: "emulator-5556", state: "device" },
        ],
      },
      [],
      /2 devices are running \(emulator-5554, emulator-5556\); name the one/,
    ],
    [
      "another is named",
      {},
      ["emulator-5560"],
      /no device "emulator-5560"; running: emulator-5554/,
    ],
    [
      "it is offline",
      { devices: [{ serial: "emulator-5554", state: "offline" }] },
      [],
      /emulator-5554 is offline/,
    ],
    ["it still boots", { properties: { "ro.kernel.qemu": "1" } }, [], /has not booted yet/],
    ["it is a phone", PHONE, [], /R5CT is no emulator, .* pass --allow-device R5CT$/],
    ["another phone is lent", PHONE, ["--allow-device", "OTHER"], /R5CT is no emulator/],
  ])("is refused when %s", (_name, world, args, reason) => {
    const stub = device(world);
    expect(stub.refused("attach", ...args).trim()).toMatch(reason);
    expect(stub.refused("snapshot")).toContain("is attached to no device");
  });

  it("may be a phone that is named, and may be one of several", () => {
    expect(device(PHONE).ok("attach", "--allow-device", "R5CT")).toContain("R5CT (device, ");
    const devices = ["emulator-5554", "emulator-5556"].map((serial) => ({
      serial,
      state: "device",
    }));
    expect(device({ devices }).ok("attach", "emulator-5556")).toContain("emulator-5556");
  });

  it("is refused without adb, by the name of what is missing", () => {
    const cwd = tempDir();
    const { status, stderr } = runCli(["drive", "mobile", "attach"], {
      cwd,
      env: { PATH: "/nonexistent" },
    });
    expect(status).toBe(1);
    expect(stderr).toMatch(
      /^drive mobile: adb is not on the PATH and not in ANDROID_HOME; install/,
    );
  });

  it("is found by the adb of ANDROID_HOME too", () => {
    const { bin, cwd } = device();
    const sdk = join(cwd, "sdk");
    mkdirSync(join(sdk, "platform-tools"), { recursive: true });
    writeFileSync(
      join(sdk, "platform-tools/adb"),
      `#!/bin/sh\nPATH="${process.env.PATH ?? ""}" exec "${bin}/adb" "$@"\n`,
      { mode: 0o755 },
    );
    const env = { PATH: "/nonexistent", ANDROID_HOME: sdk };
    expect(runCli(["drive", "mobile", "attach"], { cwd, env }).stdout).toContain("attached: ");
  });

  it("that went away is named", () => {
    const { set, refused } = launched();
    set({ devices: [] });
    expect(refused("snapshot")).toContain("device emulator-5554 does not answer");
  });
});

describe("a target", () => {
  it("is found by its text, its ref and its accessibility id, and tapped in its middle", () => {
    const { ok, world, lines } = launched();
    expect(ok("snapshot")).toBe(
      [
        `screen of ${APP}:`,
        '- button "Count: 0" [ref=e1]',
        '- textbox "New todo" [ref=e2]',
        '- button "Add" [ref=e3]',
        '- checkbox "Dark mode" [not checked] [ref=e4]',
        '- imagebutton "Close" [ref=e5]',
        '- button "Send" [disabled] [ref=e6]',
        "",
      ].join("\n"),
    );
    expect(ok("tap", "e1")).toBe('ok: tap button "Count: 0"\n');
    expect(ok("tap", "id=Close")).toBe('ok: tap imagebutton "Close"\n');
    expect(ok("tap", "Count: 2")).toBe('ok: tap button "Count: 2"\n');
    expect(world().app.count).toBe(3);
    expect(lines()).toContain("'input' 'tap' '540' '150'");
  });

  it("that is missing, disabled, outdated or empty is not tapped", () => {
    const { ok, refused, world } = launched();
    ok("snapshot");
    expect(refused("tap", "Delete", "--timeout", "1")).toMatch(
      /nothing with the text "Delete" on the screen of com\.example\.reference, which starts with button "Count: 0", /,
    );
    expect(refused("tap", "Send")).toContain('button "Send" is disabled');
    expect(refused("tap", "e9")).toContain("no ref e9 in the last snapshot");
    expect(refused("tap", " ")).toContain("not empty");
    ok("tap", "e1");
    expect(refused("tap", "e1")).toContain("the screen changed since the snapshot that gave e1");
    expect(world().app.count).toBe(1);
  });

  it("that names two elements is not tapped, and a coordinate is only a text", () => {
    const { ok, refused, world } = launched();
    ok("tap", "New todo");
    ok("type", "Add");
    ok("press", "enter");
    expect(world().app.todos).toEqual(["Add"]);
    expect(refused("tap", "Add")).toContain(
      'the text "Add" names 2 elements: button "Add", text "Add"; take a new snapshot',
    );
    expect(world().app.todos).toEqual(["Add"]);
    expect(refused("tap", "540,150", "--timeout", "1")).toContain(
      'nothing with the text "540,150"',
    );
  });

  it("is waited for while the screen moves, and the wait ends", () => {
    const { ok, set, refused } = launched({ restless: 2 });
    expect(ok("wait", "Dark mode")).toBe('ok: checkbox "Dark mode" is on the screen\n');
    set({ restless: 1000 });
    expect(refused("snapshot", "--timeout", "1")).toContain("does not come to rest");
  });
});

describe("text for the device", () => {
  it.each([
    "Buy milk",
    `it's "quoted" and 'so on'`,
    "$HOME `id` $(id); ls | cat > x && y & (z) * ? [a] {b} ~ # \\ !",
    "100%s of %d %%s, <b> &amp; \\'",
    "-n --help",
  ])("arrives as it was typed: %s", (text) => {
    const { ok, world } = launched();
    ok("tap", "New todo");
    expect(ok("type", "--", text)).toBe(`ok: type ${JSON.stringify(text)}\n`);
    expect(world().app.typed).toBe(text);
    ok("tap", "Add");
    expect(ok("snapshot")).toContain(`- text ${JSON.stringify(text)} [ref=e4]\n`);
  });

  it.each(["Zoë", "two\nlines", "a\ttab", "😀", ""])(
    "that `input` cannot type is refused before anything is typed: %j",
    (text) => {
      const { ok, refused, world } = launched();
      ok("tap", "New todo");
      expect(refused("type", text)).toContain("printable characters of ASCII only");
      expect(world().app.typed).toBe("");
    },
  );

  it("never leaves its quotes, whatever a caller passes", () => {
    const { refused, lines } = launched();
    refused("launch", "com.example.app; reboot");
    refused("launch", "--clear", "reboot");
    refused("press", "KEYCODE_POWER; reboot");
    refused("logs", "I'; reboot; '");
    expect(lines().join("\n")).not.toContain("reboot");
    expect(deviceCommand(["a'b", "$(id)", ""])).toBe(`'a'\\''b' '$(id)' ''`);
  });
});

describe("an app", () => {
  it("is started anew by launch, and keeps its data unless they are cleared", () => {
    const { ok } = launched();
    ok("tap", "Count: 0");
    ok("tap", "Dark mode");
    expect(ok("launch", APP)).toBe(`launched: ${APP}\n`);
    const again = ok("snapshot");
    expect(again).toContain('button "Count: 0"');
    expect(again).toContain('checkbox "Dark mode" [checked]');
    expect(ok("launch", APP, "--clear")).toBe(`launched: ${APP}, its data removed before\n`);
    expect(ok("snapshot")).toContain('checkbox "Dark mode" [not checked]');
  });

  it("that is not there is named, by id and by activity", () => {
    const { ok, refused } = device();
    ok("attach");
    expect(refused("launch", "com.example.other")).toContain("is not installed or has no screen");
    expect(refused("launch", "com.example.other/.Main")).toMatch(
      /cannot launch com\.example\.other\/\.Main: Error/,
    );
  });

  it("that something else stays in front of is not launched, but has its log and is stopped", () => {
    const { ok, refused, world } = device({ restless: 0, covered: true });
    ok("attach");
    expect(refused("launch", APP)).toContain(`${APP} was started, but android is in front`);
    expect(ok("logs")).toContain(`of ${APP} since its launch`);
    ok("close");
    expect(world().app.front).toBe("none");
  });

  it("is stopped by close also after another one was launched", () => {
    const { ok, refused, lines } = launched();
    refused("launch", "com.example.other/.Main");
    ok("close");
    const stops = lines().filter((line) => line.includes("'force-stop'"));
    expect(stops.map((line) => /'(com[^']+)'/.exec(line)?.[1])).toEqual([APP, "com.example.other"]);
  });

  it("is installed from a file that exists, and a refusal of the device is told", () => {
    const { ok, refused, cwd, set } = device();
    ok("attach");
    expect(refused("install", "app.apk")).toContain("an .apk file that exists");
    writeFileSync(join(cwd, "app.apk"), "");
    expect(ok("install", "app.apk")).toBe("installed: app.apk\n");
    set({ installs: false });
    expect(refused("install", "app.apk")).toContain("Failure [INSTALL_FAILED_OLDER_SDK]");
  });

  it("shows its own log since its launch, behind a bar and without terminal codes", () => {
    const { ok } = launched();
    expect(ok("logs", "warning")).toBe(
      `| I/ReferenceApp: ready for -d -v tag --uid=10150 -T 1797926316.870 *:W\n1 line of ${APP} since its launch\n`,
    );
  });

  it("is left for the home screen by its key, and its texts are gone then", () => {
    const { ok, refused } = launched();
    ok("press", "home");
    expect(refused("tap", "Count: 0", "--timeout", "1")).toContain("com.android.launcher3");
  });
});

describe("pictures", () => {
  it("are a screenshot and the colour of the screen or of one element", () => {
    const { ok, cwd } = launched();
    const line = "artifact: screenshot .aletha/.cache/drive/aletha/end.png\n";
    expect(ok("screenshot", "--name", "end")).toBe(line);
    expect(readFileSync(files(cwd, "end.png")).subarray(1, 4).toString()).toBe("PNG");
    expect(ok("colour")).toMatch(/^colour: #ffffff \(96 % of the pixels\)\n$/);
    expect(ok("colour", "Count: 0")).toBe("colour: #d6d7d7 (100 % of the pixels)\n");
    ok("tap", "Dark mode");
    expect(ok("colour", "Dark mode")).toBe("colour: #1a1a1a (100 % of the pixels)\n");
  });

  it("give the colour of a screen at rest only", () => {
    const { ok, set, refused } = launched({ fading: 3 });
    expect(ok("colour")).toContain("colour: #ffffff ");
    set({ fading: 1000 });
    expect(refused("colour")).toContain("the colour changes with every look");
  });

  it("are a video that starts at zero, one at a time", () => {
    const { ok, refused, cwd } = launched();
    expect(refused("video", "stop")).toContain("no video is recording");
    ok("video", "start", "--name", "walk");
    expect(refused("video", "start")).toContain('video "walk" is already recording');
    expect(ok("video", "stop")).toBe("artifact: video .aletha/.cache/drive/aletha/walk.webm\n");
    const bytes = readFileSync(files(cwd, "walk.webm"));
    expect(bytes.subarray(0, 4).toString("hex")).toBe("1a45dfa3");
    expect(setWebmDuration(bytes)).toBeLessThan(60_000);
  });

  it("are refused when the device recorded nothing", () => {
    const { ok, refused } = launched({ encoder: false });
    ok("video", "start");
    expect(refused("video", "stop")).toContain("recorded nothing for the video");
    expect(refused("video", "stop")).toContain("no video is recording");
  });
});

describe("close", () => {
  it("stops the app and a running video, and is no error twice", () => {
    const { ok, world } = launched();
    ok("video", "start", "--name", "walk");
    expect(ok("close")).toBe(
      'drive mobile: discarded the unfinished video "walk"\nclosed: session aletha\n',
    );
    expect(world().app.front).toBe("none");
    expect(ok("close")).toBe("closed: session aletha was not open\n");
  });

  it("ends the session of a device that is gone, and says so", () => {
    const { ok, set } = launched();
    set({ devices: [] });
    expect(ok("close")).toMatch(/nothing was ended on the device: .*\nclosed: session aletha\n$/);
  });
});

describe("the answers of a real device", () => {
  const todos = readFileSync(join(FIXTURES, "todos.xml"), "utf8");

  it("give the tree of the reference app, with a text in single quotes", () => {
    const screen = parseMobileScreen(todos);
    expect(screen === null ? null : mobileScreenLines(screen)).toEqual([
      '- text "Aletha reference app" [ref=e1]',
      '- button "Count: 0" [ref=e2]',
      '- textbox "New todo" [focused] [ref=e3]',
      '- button "Add" [ref=e4]',
      '- text "Buy milk" [ref=e5]',
      `- text ${JSON.stringify('it\'s "q" $HOME <b> `id`; 100%s & #')} [ref=e6]`,
      '- checkbox "Dark mode" [not checked] [ref=e7]',
    ]);
  });

  it.each([
    ["cut off", todos.slice(0, -200)],
    ["an error", "ERROR: null root node returned by UiTestAutomationBridge.\n"],
    ["markup it cannot read", todos.replace('class="android.widget.Button"', "class=Button")],
  ])("are no screen when they are %s", (_name, answer) => {
    expect(parseMobileScreen(answer)).toBeNull();
  });

  it("show a text that hides or turns characters with these spelled out", () => {
    const screen = parseMobileScreen(todos.replace("Buy milk", "a&#x9b;31m &#x202e;b"));
    const lines = screen === null ? [] : mobileScreenLines(screen);
    expect(lines[4]).toBe(String.raw`- text "a\u009b31m \u202eb" [ref=e5]`);
  });

  it("tell a text that reads like a ref from a ref", () => {
    const screen = parseMobileScreen(todos.replace("Buy milk", "e2"));
    if (screen === null) throw new Error("no screen");
    expect(findMobileElement({ by: "ref", ref: "e2" }, screen, {})).toMatchObject({ later: false });
    expect(findMobileElement({ by: "text", text: "e2" }, screen, {})).toMatchObject({
      element: { ref: "e5" },
    });
  });

  it("give the length of a recording in place of the time since boot", () => {
    const bytes = readFileSync(join(FIXTURES, "recording.webm"));
    const before = Buffer.from(bytes);
    const ms = setWebmDuration(bytes);
    expect(ms).toBeGreaterThan(500);
    expect(ms).toBeLessThan(10_000);
    expect(bytes.length).toBe(before.length);
    expect(setWebmDuration(new Uint8Array(before.subarray(0, 200)))).toBeNull();
  });

  it("are read as they are, and never taken for a yes", () => {
    expect(launchProblem("Status: timeout\nError: x")).toBe("Error: x");
    expect(launchProblem("")).toBe("no answer");
    expect(parseMobileDevices("* daemon started\nList of devices attached\na\tdevice\n")).toEqual([
      { serial: "a", state: "device" },
    ]);
    expect(parseMobileDevices("error: could not connect")).toEqual([]);
    expect(chosenDevice([{ serial: "a", state: "unauthorized" }], undefined)).toHaveProperty(
      "problem",
    );
    expect(typedParts("%s%s")).toEqual(["%", "s%", "s"]);
    expect(dominantColour(new Uint8Array(40), null)).toBeNull();
  });
});
