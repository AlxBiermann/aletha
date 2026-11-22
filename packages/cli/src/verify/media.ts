import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VIDEO_CHAPTERS_SUFFIX, parseVideoChapters } from "@trellis/core";
import type { MediaState } from "@trellis/core";
import { DriveWebError, failureLine, isNotOpen } from "./failure.ts";
import { readState, takeState, writeState } from "./media-state.ts";
import { artifactPath, nextName } from "./paths.ts";
import { playwright } from "./playwright.ts";
import { makeOut, reasonOf, removeCreated, replaceable, suggest } from "./session.ts";
import type { Context } from "./session.ts";

// `trellis drive web video start|chapter|stop` and `trace start|stop`. Playwright CLI 1.65.1
// answers `video-chapter` and `video-stop` without a recording with exit 0 and loses a recording
// when the session closes, so Trellis decides from its own state (media-state.ts) whether a
// recording runs, and drops it when Playwright's answer shows it is gone.

type Kind = "video" | "trace";

const KINDS: readonly Kind[] = ["video", "trace"];
const EXTENSION: Record<Kind, string> = { video: ".webm", trace: ".zip" };
/** Playwright 1.65.1's answers to a stop when the recording Trellis started is not there. */
const GONE: Record<Kind, RegExp> = {
  video: /^No videos were recorded\./m,
  trace: /Must start tracing before stopping/,
};
/** Playwright 1.65.1's answers to a start while it already records, unknown to Trellis's state. */
const UNTRACKED: Record<Kind, RegExp> = {
  video: /Video recording has already been started/,
  trace: /Tracing has (?:been already|already been) started/,
};
const TRACE_START =
  "async page => { await page.context().tracing.start({ screenshots: true, snapshots: true }); }";

/** `state` without its `kind` entry. */
function without(state: MediaState, kind: Kind): MediaState {
  const { video, trace } = state;
  if (kind === "video") return trace === undefined ? {} : { trace };
  return video === undefined ? {} : { video };
}

/** Throws naming the stop command when a recording of `kind` already runs. */
function refuseRunning(ctx: Context, state: MediaState, kind: Kind): void {
  const running = state[kind];
  if (running === undefined) return;
  throw new DriveWebError(
    `${kind} "${running.name}" is already recording in session "${ctx.session.name}"; run \`${suggest(ctx, `${kind} stop`)}\` first`,
  );
}

/** The running recording of `kind`; throws naming the start command when none runs. */
function current<K extends Kind>(ctx: Context, state: MediaState, kind: K) {
  const running = state[kind];
  if (running !== undefined) return running as NonNullable<MediaState[K]>;
  throw new DriveWebError(
    `no ${kind} is recording in session "${ctx.session.name}"; run \`${suggest(ctx, `${kind} start`)}\` first`,
  );
}

/**
 * Runs a Playwright call on a running recording of `kind`. When the answer shows the recording is
 * gone (the session is not open, or Playwright has none), drops it from the state and throws.
 */
function runRecording(ctx: Context, state: MediaState, kind: Kind, args: readonly string[]): void {
  const { code, out } = playwright(ctx.session, args);
  const notOpen = isNotOpen(out);
  if (notOpen || GONE[kind].test(out)) {
    writeState(ctx, without(state, kind));
    if (notOpen) throw new DriveWebError(failureLine(out, ctx.session.name));
    throw new DriveWebError(
      `${kind} "${state[kind]?.name ?? ""}" is gone: session "${ctx.session.name}" was restarted since ${kind} start; run \`${suggest(ctx, `${kind} start`)}\` again`,
    );
  }
  if (code !== 0) throw new DriveWebError(failureLine(out, ctx.session.name));
}

/** Runs the start call of `kind`; a recording Trellis has no state for names `close`. */
function runStart(ctx: Context, kind: Kind, args: readonly string[]): void {
  const { code, out } = playwright(ctx.session, args);
  if (code === 0) return;
  if (!UNTRACKED[kind].test(out)) throw new DriveWebError(failureLine(out, ctx.session.name));
  throw new DriveWebError(
    `session "${ctx.session.name}" already records a ${kind} that Trellis has no state for (another --out, or its state file was removed); run \`${suggest(ctx, "close")}\` and open the session again`,
  );
}

/** Starts a recording of `kind` with the Playwright call `args(<absolute file>)`; returns its name. */
function startRecording(ctx: Context, kind: Kind, args: (file: string) => string[]): string {
  const created = makeOut(ctx.out);
  const name = ctx.name ?? nextName(ctx.out, kind, EXTENSION[kind]);
  const file = join(ctx.out, `${name}${EXTENSION[kind]}`);
  const chapters = join(ctx.out, `${name}${VIDEO_CHAPTERS_SUFFIX}`);
  try {
    replaceable(file, artifactPath(ctx.base, file));
    if (kind === "video") replaceable(chapters, artifactPath(ctx.base, chapters));
    runStart(ctx, kind, args(file));
  } catch (error) {
    removeCreated(ctx.out, created);
    throw error;
  }
  console.log(`recording: ${kind} ${artifactPath(ctx.base, file)}`);
  return name;
}

/** The shown path of `file`; throws when Playwright reported success but wrote no file. */
function written(ctx: Context, file: string): string {
  const shown = artifactPath(ctx.base, file);
  if (!existsSync(file)) throw new DriveWebError(`Playwright reported ${shown} but wrote no file`);
  return shown;
}

export function videoStart(ctx: Context): void {
  const state = readState(ctx);
  refuseRunning(ctx, state, "video");
  const name = startRecording(ctx, "video", (file) => ["video-start", file]);
  writeState(ctx, { ...state, video: { name, startedAt: Date.now(), chapters: [] } });
}

/** Shows the chapter card and records the chapter at its offset from `video start`. */
export function videoChapter(ctx: Context): void {
  const title = ctx.args[0] ?? "";
  const state = readState(ctx);
  const video = current(ctx, state, "video");
  const atMs = Math.max(video.chapters.at(-1)?.atMs ?? 0, Date.now() - video.startedAt);
  runRecording(ctx, state, "video", ["video-chapter", title]);
  const chapters = [...video.chapters, { title, atMs }];
  writeState(ctx, { ...state, video: { ...video, chapters } });
  console.log(`ok: video chapter ${title}`);
}

/** Stops the video, writes its chapter file next to it and prints both with the chapter titles. */
export function videoStop(ctx: Context): void {
  const state = readState(ctx);
  const video = current(ctx, state, "video");
  const name = `${video.name}${EXTENSION.video}`;
  runRecording(ctx, state, "video", ["video-stop"]);
  writeState(ctx, without(state, "video"));
  const shown = written(ctx, join(ctx.out, name));
  const file = join(ctx.out, `${video.name}${VIDEO_CHAPTERS_SUFFIX}`);
  const chapters = parseVideoChapters({ schema: 1, video: name, chapters: video.chapters });
  try {
    writeFileSync(file, `${JSON.stringify(chapters, null, 2)}\n`);
  } catch (error) {
    throw new DriveWebError(
      `cannot write ${artifactPath(ctx.base, file)} (${reasonOf(error)}); the video is at ${shown}, its chapters are lost`,
    );
  }
  console.log(`artifact: video ${shown}`);
  console.log(`chapters: ${artifactPath(ctx.base, file)}`);
  for (const { title } of chapters.chapters) console.log(`chapter: ${title}`);
}

export function traceStart(ctx: Context): void {
  const state = readState(ctx);
  refuseRunning(ctx, state, "trace");
  const name = startRecording(ctx, "trace", () => ["run-code", TRACE_START]);
  writeState(ctx, { ...state, trace: { name } });
}

/** Stops the trace into one zip that `playwright show-trace` opens. */
export function traceStop(ctx: Context): void {
  const state = readState(ctx);
  const file = join(ctx.out, `${current(ctx, state, "trace").name}${EXTENSION.trace}`);
  const code = `async page => { await page.context().tracing.stop({ path: ${JSON.stringify(file)} }); }`;
  runRecording(ctx, state, "trace", ["run-code", code]);
  writeState(ctx, without(state, "trace"));
  console.log(`artifact: trace ${written(ctx, file)}`);
}

/**
 * For `open` and `close`: a restarted or ended session has lost whatever it recorded, so remove
 * the state, any partial file of an unfinished recording, and say what was discarded.
 */
export function discardRecordings(ctx: Context): void {
  const state = takeState(ctx);
  for (const kind of KINDS) {
    const name = state[kind]?.name;
    if (name === undefined) continue;
    rmSync(join(ctx.out, `${name}${EXTENSION[kind]}`), { force: true });
    console.log(`drive web: discarded the unfinished ${kind} "${name}"`);
  }
}
