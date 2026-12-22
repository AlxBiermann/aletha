#!/usr/bin/env node
// A stand-in for `adb` and for the commands of an Android device behind it, for the tests of
// `aletha drive mobile`. It runs as each of them, by the name it is called with: `adb` joins its
// arguments and has a real shell read them again, as Android does, and the commands work on a small
// app (a counter, a list of todos, a switch) in `world.json`. `stub.ts` installs it.
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [, self, ...args] = process.argv;
const BIN = dirname(self);
const HOME = join(BIN, "..");
const WORLD = join(HOME, "world.json");
const world = JSON.parse(readFileSync(WORLD, "utf8"));
const save = () => writeFileSync(WORLD, JSON.stringify(world));
const say = (text) => process.stdout.write(`${text}\n`);
const WIDTH = 1080;
const HEIGHT = 2400;

/** Attribute values as Android writes them: in single quotes when they hold a double one. */
function attribute(value) {
  const text = String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  return text.includes('"') ? `'${text.replaceAll("'", "&apos;")}'` : `"${text}"`;
}

/** The elements of the app from top to bottom, each 100 pixels high. */
function elements() {
  const { app } = world;
  if (app.front !== "com.example.reference") {
    return [{ class: "android.widget.TextView", text: "Gallery" }];
  }
  return [
    { class: "android.widget.Button", text: `Count: ${app.count}`, tap: "count" },
    {
      class: "android.widget.EditText",
      text: app.typed || "New todo",
      hint: "New todo",
      tap: "field",
      focused: app.field,
    },
    { class: "android.widget.Button", text: "Add", tap: "add" },
    ...app.todos.map((text) => ({ class: "android.widget.TextView", text })),
    { class: "android.widget.CheckBox", text: "Dark mode", tap: "dark", checked: app.dark },
    { class: "android.widget.ImageButton", "content-desc": "Close", tap: "count" },
    { class: "android.widget.Button", text: "Send", enabled: false },
  ].map((element, i) => ({ ...element, top: 100 * (i + 1) }));
}

function dump() {
  if (world.restless > 0) {
    world.restless -= 1;
    save();
    return say("ERROR: could not get idle state.");
  }
  const nodes = elements().map(({ tap, top = 100, checked, focused, enabled = true, ...rest }) => {
    const all = {
      text: "",
      "content-desc": "",
      hint: "",
      ...rest,
      package: world.app.front,
      checkable: checked !== undefined,
      checked: checked === true,
      focused: focused === true,
      clickable: tap !== undefined,
      enabled,
      bounds: `[0,${top}][${WIDTH},${top + 100}]`,
    };
    return `<node ${Object.entries(all)
      .map(([key, value]) => `${key}=${attribute(value)}`)
      .join(" ")} />`;
  });
  const root = `<node class="android.widget.FrameLayout" package="${world.app.front}" bounds="[0,0][${WIDTH},${HEIGHT}]">`;
  return say(
    `<?xml version='1.0' ?><hierarchy rotation="0">${root}${nodes.join("")}</node></hierarchy>UI hierchary dumped to: /dev/tty`,
  );
}

function tapped(what) {
  const { app } = world;
  if (what === "count") app.count += 1;
  if (what === "field") app.field = true;
  if (what === "dark") app.dark = !app.dark;
  if (what === "add" && app.typed !== "") app.todos.push(app.typed);
  if (what === "add") app.typed = "";
}

function input([kind, ...rest]) {
  if (kind === "tap") {
    const y = Number(rest[1]);
    tapped(elements().find(({ top }) => y >= top && y < top + 100)?.tap);
  }
  // Android's own `input` reads `%s` as a blank and takes one argument only.
  if (kind === "text" && world.app.field) world.app.typed += rest[0].replaceAll("%s", " ");
  if (kind === "keyevent" && rest[0] === "KEYCODE_ENTER") tapped("add");
  if (kind === "keyevent" && rest[0] === "KEYCODE_HOME") world.app.front = "com.android.launcher3";
  save();
}

function start(activity) {
  if (!activity.startsWith("com.example.reference/")) {
    return say(
      `Starting: Intent { cmp=${activity} }\nError type 3\nError: Activity class {${activity}} does not exist.`,
    );
  }
  world.app = {
    ...world.app,
    front: world.covered ? "android" : "com.example.reference",
    count: 0,
    todos: [],
    typed: "",
    field: false,
  };
  save();
  return say("Starting: Intent\nStatus: ok\nLaunchState: COLD\nComplete");
}

/** What `screencap` writes without `-p`: a header and the pixels, the text line of each in black. */
function pixels() {
  const raw = Buffer.alloc(16 + WIDTH * HEIGHT * 4);
  [WIDTH, HEIGHT, 1, 1].forEach((value, i) => raw.writeUInt32LE(value, 4 * i));
  const fading = world.fading > 0;
  if (fading) world.fading -= 1;
  if (fading) save();
  raw.fill(
    Buffer.from(
      fading ? `${world.fading % 10}0e0e0ff` : world.app.dark ? "1a1a1aff" : "ffffffff",
      "hex",
    ),
    16,
  );
  // The counter, at 100 to 200, is a grey button.
  raw.fill(Buffer.from("d6d7d7ff", "hex"), 16 + 100 * WIDTH * 4, 16 + 200 * WIDTH * 4);
  return raw;
}

const RECORDING = join(HOME, "recording.webm");

/** Records until it is interrupted, as the real one does. */
function screenrecord() {
  const keep = setInterval(() => undefined, 1000);
  process.on("SIGINT", () => {
    clearInterval(keep);
    if (world.encoder) copyFileSync(join(BIN, "../sample.webm"), RECORDING);
    else writeFileSync(RECORDING, "");
  });
}

const PACKAGE = "com.example.reference";
const tools = {
  getprop: ([name]) => say(world.properties[name] ?? ""),
  uiautomator: dump,
  input,
  wm: ([what]) => what === "size" && say(`Physical size: ${WIDTH}x${HEIGHT}`),
  am: (words) =>
    words[0] === "start" ? start(words.at(-1)) : ((world.app.front = "none"), save()),
  cmd: (words) =>
    say(words.at(-1) === PACKAGE ? `priority=0\n${PACKAGE}/.MainActivity` : "No activity found"),
  pm: ([what]) => {
    if (what === "list")
      return say(`package:${PACKAGE}.other uid:10151\npackage:${PACKAGE} uid:10150`);
    world.app.dark = false;
    save();
    return say("Success");
  },
  date: () => say("1797926316.870718723"),
  logcat: (words) =>
    say(`--------- beginning of main\nI/ReferenceApp: ready\u001b[31m for ${words.join(" ")}`),
  screencap: ([png]) =>
    process.stdout.write(png === "-p" ? readFileSync(join(HOME, "sample.png")) : pixels()),
  screenrecord,
  ps: () =>
    say(
      spawnSync("/bin/ps", ["-A", "-o", "pid=,args="], { encoding: "utf8" })
        .stdout.split("\n")
        .filter((line) => line.includes(join(BIN, "screenrecord")))
        .map((line) => `${line.trim().split(" ")[0]} screenrecord`)
        .join("\n"),
    ),
  timeout: ([, ...words]) =>
    process.exit(spawnSync(words[0], words.slice(1), { stdio: "inherit" }).status ?? 1),
  cat: () => process.stdout.write(readFileSync(RECORDING)),
  rm: () => rmSync(RECORDING, { force: true }),
  adb,
};

function adb(words) {
  if (words[0] === "devices") {
    const lines = world.devices.map(({ serial, state }) => `${serial}\t${state}`);
    return say(["List of devices attached", ...lines, ""].join("\n"));
  }
  const [, serial, kind, ...rest] = words;
  if (!world.devices.some((device) => device.serial === serial)) {
    process.stderr.write(`adb: device '${serial}' not found\n`);
    process.exit(1);
  }
  if (kind === "install")
    return say(
      world.installs
        ? "Performing Streamed Install\nSuccess"
        : "Failure [INSTALL_FAILED_OLDER_SDK]",
    );
  appendFileSync(join(HOME, "lines.log"), `${rest.join(" ")}\n`);
  const shell = spawnSync("/bin/sh", ["-c", rest.join(" ")], {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, PATH: `${BIN}:${process.env.PATH}` },
  });
  return process.exit(shell.status ?? 1);
}

tools[basename(self)](args);
