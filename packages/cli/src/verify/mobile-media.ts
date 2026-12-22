import { join } from "node:path";
import { rmSync, writeFileSync } from "node:fs";
import { dominantColour, setWebmDuration } from "@aletha/core";
import type { MobileElement } from "@aletha/core";
import { checkName } from "./drive-options.ts";
import { makeOutDir } from "./drive-state.ts";
import { DriveError } from "./failure.ts";
import { recordingOn, records } from "./mobile-session.ts";
import type { MobileSession } from "./mobile-session.ts";
import { nextName } from "./paths.ts";
import { isFileError } from "./playwright.ts";

// Pictures of the screen for `aletha drive mobile`: a screenshot, a video, and the colour of a part.

/** `screenrecord` ends by itself after this; its own limit without an option is 180 s. */
const VIDEO_SECONDS = 170;
/** The longer side of a video in pixels: Android's VP8 encoder refuses the size of a phone. */
const VIDEO_SIDE = 1280;
/** How long `screenrecord` may take to write the end of its file. */
const FINISH_SECONDS = "20";
const PNG = "89504e470d0a1a0a";

/** The file `<name><ext>` in the session's folder, `name` counted when it is not given. */
function fileFor(session: MobileSession, given: string | undefined, prefix: string, ext: string) {
  if (given !== undefined) checkName(given, "--name");
  makeOutDir(session.out);
  const name = given ?? nextName(session.out, prefix, ext);
  return { name, file: join(session.out, `${name}${ext}`) };
}

function save(session: MobileSession, file: string, bytes: Uint8Array): void {
  try {
    writeFileSync(file, bytes);
  } catch (error) {
    if (!isFileError(error)) throw error;
    throw new DriveError(`cannot write ${session.shown(file)}: ${(error as Error).message}`);
  }
}

export function screenshot(session: MobileSession, name: string | undefined): void {
  const { file } = fileFor(session, name, "screenshot", ".png");
  const bytes = session.device.bytes("screencap", "-p");
  if (bytes.subarray(0, 8).toString("hex") !== PNG) {
    throw new DriveError("the device gave no picture of its screen");
  }
  save(session, file, bytes);
  console.log(`artifact: screenshot ${session.shown(file)}`);
}

/** Looks at the screen for its colour at most this often while one fades into another. */
const LOOKS_MAX = 10;

/**
 * Prints the most frequent colour inside `element`, or of the whole screen, once two pictures in a
 * row agree: a window that opens fades in, which the accessibility tree does not show.
 */
export function colour({ device }: MobileSession, element: MobileElement | null): void {
  let before = "";
  for (let looks = 0; looks < LOOKS_MAX; looks += 1) {
    const found = dominantColour(device.bytes("screencap"), element?.bounds ?? null);
    if (found === null) throw new DriveError("the device gave no picture of its screen");
    if (found.colour === before) {
      const share = String(Math.round(found.share * 100));
      console.log(`colour: ${found.colour} (${share} % of the pixels)`);
      return;
    }
    before = found.colour;
  }
  throw new DriveError("the colour changes with every look: something on the screen keeps moving");
}

/** The size of the video: the screen's, with a longer side the encoder takes; both sides even. */
function videoSize(session: MobileSession): string {
  const sizes = [...session.device.shell("wm", "size").matchAll(/size: (\d+)x(\d+)/g)];
  const [, width, height] = (sizes.at(-1) ?? []).map(Number);
  if (width === undefined || height === undefined) {
    throw new DriveError("the device does not say how large its screen is");
  }
  const scale = Math.min(1, VIDEO_SIDE / Math.max(width, height));
  const [w, h] = [width, height].map((side) => 2 * Math.round((side * scale) / 2));
  return `${String(w)}x${String(h)}`;
}

/** Starts a recording on the device, where it runs on between the calls. */
export function videoStart(session: MobileSession, given: string | undefined): void {
  const { device, name: owner, state } = session;
  if (state.video !== null) {
    throw new DriveError(
      `video "${state.video.name}" is already recording in session "${owner}"; run \`aletha drive mobile video stop --session ${owner}\` first`,
    );
  }
  const { name, file } = fileFor(session, given, "video", ".webm");
  rmSync(file, { force: true });
  const pid = device.start(
    "screenrecord",
    // Both are options of Android's own that its help does not list; the default is an MP4 file.
    "--output-format=webm",
    "--codec-name=c2.android.vp8.encoder",
    `--size=${videoSize(session)}`,
    `--time-limit=${String(VIDEO_SECONDS)}`,
    recordingOn(owner),
  );
  session.keep({ video: { name, pid } });
  console.log(`recording: video ${session.shown(file)}`);
}

/** Ends the recording, waits until the device wrote its file, and brings it here. */
export function videoStop(session: MobileSession): void {
  const { device, name: owner, state } = session;
  if (state.video === null) {
    throw new DriveError(
      `no video is recording in session "${owner}"; run \`aletha drive mobile video start --session ${owner}\` first`,
    );
  }
  const { name, pid } = state.video;
  if (records(device, pid)) {
    device.shell("kill", "-INT", String(pid));
    // `$0` is the process: waiting on the device ends with it, not after a time.
    const wait = "while kill -0 $0 2>/dev/null; do sleep 0.1; done";
    device.shell("timeout", FINISH_SECONDS, "sh", "-c", wait, String(pid));
  } else {
    console.log(`drive mobile: the video ended by itself, at most ${String(VIDEO_SECONDS)} s long`);
  }
  const bytes = device.bytes("cat", recordingOn(owner));
  device.shell("rm", "-f", recordingOn(owner));
  session.keep({ video: null });
  if (setWebmDuration(bytes) === null) {
    throw new DriveError(
      `the device recorded nothing for the video "${name}": its Android may lack the VP8 encoder of an emulator image`,
    );
  }
  const file = join(session.out, `${name}.webm`);
  save(session, file, bytes);
  console.log(`artifact: video ${session.shown(file)}`);
}
