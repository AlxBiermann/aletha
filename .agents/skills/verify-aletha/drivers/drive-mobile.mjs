// Driver of features/drive-mobile.md: every action of `aletha drive mobile` on the emulator that
// runs, with the reference app built in a temp copy. Contract: ../SKILL.md. It starts no emulator
// and fails at once without `adb` or without one; the logic itself is tested against a stub.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, aletha } from "../scripts/drive.mjs";
import { buildApp, checkDevice } from "./reference-mobile.mjs";

export const fixtures = ["reference/mobile"];

const SESSION = `drive-mobile-${process.pid}`;
const APP = "com.example.reference";
const APK = "build/outputs/apk/debug/reference-app-debug.apk";
const TEXT = `it's "5 $" & \`more\`; 100%s <b>`;

/** Calls `aletha drive mobile` in `cwd`; `mobile(args)` expects exit 0, `refused` exit 1. */
function caller(cwd) {
  const call = (args, exit, includes, excludes) => {
    const { code, out } = aletha(["drive", "mobile", ...args, "--session", SESSION], cwd);
    const shown = out.replaceAll(SESSION, "<session>");
    const line = `aletha drive mobile ${args.join(" ")}`;
    console.log(`$ ${line}\n${shown}exit ${code}`);
    if (code !== exit) throw new DriveFailure(`${line}: expected exit ${exit}, got ${code}`);
    for (const text of includes) {
      if (!out.includes(text)) throw new DriveFailure(`${line}: missing ${JSON.stringify(text)}`);
    }
    for (const text of excludes) {
      if (out.includes(text)) throw new DriveFailure(`${line}: unexpected ${JSON.stringify(text)}`);
    }
    return out;
  };
  return {
    mobile: (args, includes = [], excludes = []) => call(args, 0, includes, excludes),
    refused: (args, ...includes) => call(args, 1, ["drive mobile: ", ...includes], []),
  };
}

function targets({ mobile, refused }) {
  console.log("## a target is a text, a ref or an accessibility id, and exactly one element");
  const screen = mobile(
    ["snapshot"],
    ['button "Count: 0"', 'textbox "New todo" [', 'button "Add"'],
  );
  const [, ref] = /"Count: 0" \[ref=(e\d+)\]/.exec(screen) ?? [];
  mobile(["tap", ref], ['ok: tap button "Count: 0"']);
  refused(["tap", ref], "the screen changed since the snapshot");
  mobile(["wait", "Count: 1"], ["is on the screen"]);
  refused(["tap", "Delete", "--timeout", "1"], 'nothing with the text "Delete"');
  mobile(["tap", "New todo"]);
  mobile(["type", "Add"]);
  mobile(["press", "enter"]);
  refused(["tap", "Add"], 'the text "Add" names 2 elements');
}

function text({ mobile, refused }) {
  console.log("## a text arrives as it was typed");
  mobile(["type", TEXT]);
  mobile(["snapshot"], [`textbox "New todo": ${JSON.stringify(TEXT)}`]);
  mobile(["press", "enter"]);
  mobile(["snapshot"], [`text ${JSON.stringify(TEXT)}`], ["Enter a todo first"]);
  refused(["type", "Zoë"], "printable characters of ASCII only");
}

function pictures({ mobile }, dir) {
  console.log("## screenshot, colour and a video that starts at zero");
  mobile(["video", "start", "--name", "walk"], ["recording: video "]);
  mobile(["colour"], ["colour: #ffffff "]);
  mobile(["tap", "Dark mode"]);
  mobile(["colour"], ["colour: #1a1a1a "]);
  const files = [
    ["screenshot", mobile(["screenshot", "--name", "dark"]), "89504e47"],
    ["video", mobile(["video", "stop"]), "1a45dfa3"],
  ];
  for (const [kind, out, signature] of files) {
    const [, path] = new RegExp(`^artifact: ${kind} (\\S+)$`, "m").exec(out) ?? [];
    const bytes = readFileSync(join(dir, path));
    if (bytes.subarray(0, 4).toString("hex") !== signature || bytes.length < 5000) {
      throw new DriveFailure(`the ${kind} has ${bytes.length} bytes and no signature of its kind`);
    }
    console.log(`the ${kind} is a file of its kind\n`);
  }
}

export default function drive() {
  checkDevice();
  const dir = buildApp();
  const calls = caller(dir);
  const { mobile, refused } = calls;
  try {
    refused(["snapshot"], "is attached to no device");
    refused(["attach", "emulator-1"], 'no device "emulator-1"');
    mobile(["attach"], ["attached: emulator-"]);
    refused(["launch", "com.example.nothing"], "is not installed");
    mobile(["install", APK], [`installed: ${APK}`]);
    mobile(["launch", APP, "--clear"], [`launched: ${APP}, its data removed before`]);
    mobile(["logs"], ["| I/ReferenceApp: reference app ready"]);
    targets(calls);
    text(calls);
    pictures(calls, dir);
    console.log("## the setting survives a restart, the count and the todos do not");
    mobile(["launch", APP]);
    mobile(
      ["snapshot"],
      ['button "Count: 0"', 'checkbox "Dark mode" [checked]'],
      [JSON.stringify(TEXT)],
    );
    mobile(["press", "home"]);
    refused(["tap", "Count: 0", "--timeout", "1"], "on the screen of ");
    mobile(["launch", APP]);
    mobile(["press", "back"]);
    refused(["press", "volume"], "keys: back, home, enter");
  } finally {
    mobile(["close"], ["closed: session "]);
  }
  mobile(["close"], ["was not open"]);
}
