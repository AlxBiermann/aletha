import { z } from "zod";

// The chapter file of a video that `aletha drive web video stop` writes next to it:
// `<out>/<name>.chapters.json` beside `<out>/<name>.webm`. Playwright burns each chapter into the
// frames as a title card but stores no chapter metadata, so this file is the only machine-readable
// record of them; V-5 reads it for `artifacts[].chapter` in `evidence.json`. `atMs` comes from
// the clock of the machine running Aletha, measured from `video start`: approximate, not the
// video's frame clock. Also here: the recording state the file is built from, which
// `aletha drive web` keeps between calls in `<out>/media-state.json`.

/** What follows a video's name in its chapter file name: `video-1.webm` → `video-1.chapters.json`. */
export const VIDEO_CHAPTERS_SUFFIX = ".chapters.json";

/** A drive name (`--session`, `--name` of `aletha drive web`): lower-case letters, digits, inner dashes. */
export const DRIVE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** A video file name `video stop` writes: a drive name plus `.webm`. */
const VIDEO_FILE = new RegExp(`${DRIVE_NAME.source.slice(0, -1)}\\.webm$`);

const chapterSchema = z.strictObject({
  title: z
    .string()
    .regex(/\S/, "must not be blank")
    .regex(/^[^\n\r]*$/, "must be one line"),
  atMs: z.number().int("must be an integer").nonnegative("must not be negative"),
});

/** Chapters in recorded order, each `atMs` at least the one before it. */
const chaptersSchema = z.array(chapterSchema).superRefine((chapters, ctx) => {
  chapters.forEach(({ atMs }, index) => {
    const previous = chapters[index - 1]?.atMs;
    if (previous === undefined || atMs >= previous) return;
    const message = `must not be below the previous chapter's atMs (${String(previous)})`;
    ctx.addIssue({ code: "custom", path: [index, "atMs"], message });
  });
});

/** Schema of a chapter file, schema version 1. */
const videoChaptersSchema = z.strictObject({
  schema: z.literal(1),
  video: z.string().regex(VIDEO_FILE, "expected a file name <name>.webm"),
  chapters: chaptersSchema,
});

const driveName = z.string().regex(DRIVE_NAME, "expected a drive name ([a-z0-9-], up to 63)");

/**
 * Schema of `<out>/media-state.json`: the running video (name, start time in ms since the epoch,
 * chapters so far), the running Playwright trace (name) and the running performance trace (name)
 * of one `aletha drive web` session.
 */
const mediaStateSchema = z.strictObject({
  video: z
    .strictObject({
      name: driveName,
      startedAt: z.number().int("must be an integer").nonnegative("must not be negative"),
      chapters: chaptersSchema,
    })
    .optional(),
  trace: z.strictObject({ name: driveName }).optional(),
  perf: z.strictObject({ name: driveName }).optional(),
});

export type VideoChapters = z.infer<typeof videoChaptersSchema>;
export type VideoChapter = VideoChapters["chapters"][number];
export type MediaState = z.infer<typeof mediaStateSchema>;

/** Invalid chapter file or media state; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class VideoChaptersError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "VideoChaptersError";
    this.issues = issues;
  }
}

function parseWith<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new VideoChaptersError(
    result.error.issues.map(
      (issue) =>
        `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`,
    ),
  );
}

/** Validates parsed JSON against the chapter file schema; throws a `VideoChaptersError` naming each key path. */
export function parseVideoChapters(input: unknown): VideoChapters {
  return parseWith(videoChaptersSchema, input);
}

/** Validates parsed JSON as a drive session's media state; throws a `VideoChaptersError` naming each key path. */
export function parseMediaState(input: unknown): MediaState {
  return parseWith(mediaStateSchema, input);
}
