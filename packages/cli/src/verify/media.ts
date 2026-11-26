import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VIDEO_CHAPTERS_SUFFIX, parseVideoChapters } from "@aletha/core";
import type { MediaState } from "@aletha/core";
import { DriveWebError, failureLine, isNotOpen } from "./failure.ts";
import { STATE_FILE, readState, takeState, writeState } from "./media-state.ts";
import { artifactPath, nextName } from "./paths.ts";
import { playwright } from "./playwright.ts";
import { makeOut, reasonOf, removeCreated, replaceable, suggest } from "./session.ts";
import type { Context } from "./session.ts";

// `aletha drive web video start|chapter|stop` and `trace start|stop`, and what `perf start|stop`
// (perf.ts) shares with them. Playwright CLI 1.65.1 answers `video-chapter` and `video-stop`
// without a recording with exit 0 and loses a recording when the session closes, so Aletha decides
// from its own state (media-state.ts) whether a recording runs, and drops it when Playwright's
// answer shows it is gone.

type Kind = "video" | "trace" | "perf";
/** A recording whose state is its name alone. */
type NamedKind = "trace" | "perf";

const KINDS: readonly Kind[] = ["video", "trace", "perf"];
const EXTENSION: Record<Kind, string> = { video: ".webm", trace: ".zip", perf: ".json" };
/** Playwright 1.65.1's answers to a stop when the recording Aletha started is not there. */
const GONE: Record<Kind, RegExp> = {
  video: /^No videos were recorded\./m,
  trace: /Must start tracing before stopping/,
  perf: /Tracing is not started/,
};
/** Playwright 1.65.1's answers to a start while it already records, unknown to Aletha's state. */
const UNTRACKED: Record<Kind, RegExp> = {
  video: /Video recording has already been started/,
  trace: /Tracing has (?:been already|already been) started/,
  perf: /Cannot start recording trace while already recording trace/,
};
const TRACE_START =
  "async page => { await page.context().tracing.start({ screenshots: true, snapshots: true }); }";

/** `state` without its `kind` entry. */
function without(state: MediaState, kind: Kind): MediaState {
  const rest = { ...state };
  Reflect.deleteProperty(rest, kind);
  return rest;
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

/** Runs the start call of `kind`; a recording Aletha has no state for names `close`. */
function runStart(ctx: Context, kind: Kind, args: readonly string[]): void {
  const { code, out } = playwright(ctx.session, args);
  if (code === 0) return;
  if (!UNTRACKED[kind].test(out)) throw new DriveWebError(failureLine(out, ctx.session.name));
  throw new DriveWebError(
    `session "${ctx.session.name}" already records a ${kind} that Aletha has no state for (another --out, or its state file was removed); run \`${suggest(ctx, "close")}\` and open the session again`,
  );
}

/** The name of a new `kind` recording: `--name`, else counted; never the state file's own name. */
function recordingName(ctx: Context, kind: Kind): string {
  const name = ctx.name ?? nextName(ctx.out, kind, EXTENSION[kind]);
  if (`${name}${EXTENSION[kind]}` !== STATE_FILE) return name;
  throw new DriveWebError(
    `--name "${name}" would write the ${kind} over the session's state file ${STATE_FILE}; pass another --name`,
  );
}

/** Starts a recording of `kind` with the Playwright call `args(<absolute file>)`; returns its name. */
function startRecording(ctx: Context, kind: Kind, args: (file: string) => string[]): string {
  const name = recordingName(ctx, kind);
  const created = makeOut(ctx.out);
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

/**
 * Starts a `kind` recording with the Playwright call `args(<absolute file>)` and keeps its name
 * in the state. One that runs already is refused here, before Playwright is called.
 */
export function startNamed(ctx: Context, kind: NamedKind, args: (file: string) => string[]): void {
  const state = readState(ctx);
  refuseRunning(ctx, state, kind);
  const name = startRecording(ctx, kind, args);
  writeState(ctx, { ...state, [kind]: { name } });
}

/**
 * Stops the running `kind` recording with the Playwright call `args(<absolute file>)`, drops it
 * from the state and prints its artifact line once the file exists. Without a running one it
 * refuses before Playwright is called.
 */
export function stopNamed(ctx: Context, kind: NamedKind, args: (file: string) => string[]): void {
  const state = readState(ctx);
  const file = join(ctx.out, `${current(ctx, state, kind).name}${EXTENSION[kind]}`);
  runRecording(ctx, state, kind, args(file));
  writeState(ctx, without(state, kind));
  console.log(`artifact: ${kind} ${written(ctx, file)}`);
}

export function traceStart(ctx: Context): void {
  startNamed(ctx, "trace", () => ["run-code", TRACE_START]);
}

/** Stops the trace into one zip that `playwright show-trace` opens. */
export function traceStop(ctx: Context): void {
  stopNamed(ctx, "trace", (file) => [
    "run-code",
    `async page => { await page.context().tracing.stop({ path: ${JSON.stringify(file)} }); }`,
  ]);
}

/**
 * For `open`, `attach` and `close`: a restarted or ended session has lost whatever it recorded, so
 * remove the state, any partial file of an unfinished recording, and say what was discarded.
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
