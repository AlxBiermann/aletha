import { describe, expect, it } from "vitest";
import {
  VIDEO_CHAPTERS_SUFFIX,
  VideoChaptersError,
  parseMediaState,
  parseVideoChapters,
} from "./index.ts";

const valid = {
  schema: 1,
  video: "video-1.webm",
  chapters: [
    { title: "Greeting", atMs: 0 },
    { title: "Done", atMs: 1250 },
    { title: "Same time", atMs: 1250 },
  ],
};

function issuesOf(input: unknown, parse: (input: unknown) => unknown = parseVideoChapters) {
  try {
    parse(input);
  } catch (error) {
    if (error instanceof VideoChaptersError) return error.issues;
    throw error;
  }
  throw new Error("expected the parser to throw");
}

const withChapter = (chapter: object) => ({ ...valid, chapters: [chapter] });

describe("parseVideoChapters", () => {
  it("returns a valid file unchanged, chapters in file order", () => {
    expect(parseVideoChapters(valid)).toEqual(valid);
    expect(VIDEO_CHAPTERS_SUFFIX).toBe(".chapters.json");
  });

  it("accepts an empty chapter list", () => {
    const empty = { ...valid, chapters: [] };
    expect(parseVideoChapters(empty)).toEqual(empty);
  });

  it("refuses a decreasing atMs, naming both chapters", () => {
    const chapters = [
      { title: "a", atMs: 10 },
      { title: "b", atMs: 9 },
    ];
    expect(issuesOf({ ...valid, chapters })).toEqual([
      "chapters.1.atMs: must not be below the previous chapter's atMs (10)",
    ]);
  });

  it("refuses a negative or fractional atMs", () => {
    expect(issuesOf(withChapter({ title: "a", atMs: -1 }))).toEqual([
      "chapters.0.atMs: must not be negative",
    ]);
    expect(issuesOf(withChapter({ title: "a", atMs: 1.5 }))).toEqual([
      "chapters.0.atMs: must be an integer",
    ]);
  });

  it("refuses a blank or multi-line title", () => {
    expect(issuesOf(withChapter({ title: " ", atMs: 0 }))).toEqual([
      "chapters.0.title: must not be blank",
    ]);
    expect(issuesOf(withChapter({ title: "a\nb", atMs: 0 }))).toEqual([
      "chapters.0.title: must be one line",
    ]);
  });

  it("refuses another schema version", () => {
    expect(issuesOf({ ...valid, schema: 2 })[0]).toMatch(/^schema: /);
  });

  it("refuses a video that is not a .webm file name", () => {
    for (const video of ["video-1.mp4", "../video-1.webm", "dir/video-1.webm", "Video.webm"]) {
      expect(issuesOf({ ...valid, video })).toEqual(["video: expected a file name <name>.webm"]);
    }
  });

  it("refuses unknown keys at the root and in a chapter", () => {
    expect(issuesOf({ ...valid, duration: 3 })[0]).toMatch(/^\(root\): .*"duration"/);
    expect(issuesOf(withChapter({ title: "a", atMs: 0, frame: 1 }))[0]).toMatch(
      /^chapters\.0: .*"frame"/,
    );
  });

  it("names the key path of a missing key and refuses a non-object", () => {
    expect(issuesOf({ schema: 1, video: "v.webm" })[0]).toMatch(/^chapters: /);
    expect(issuesOf([])[0]).toMatch(/^\(root\): /);
  });
});

describe("parseMediaState", () => {
  const video = { name: "video-1", startedAt: 1795349343009, chapters: valid.chapters };

  it("returns a running video, trace and perf trace, and an empty state", () => {
    const state = { video, trace: { name: "trace-1" }, perf: { name: "perf-1" } };
    expect(parseMediaState(state)).toEqual(state);
    expect(parseMediaState({ perf: { name: "load" } })).toEqual({ perf: { name: "load" } });
    expect(parseMediaState({})).toEqual({});
  });

  it("refuses decreasing chapters, a bad name, a fractional start and unknown keys", () => {
    const chapters = [
      { title: "a", atMs: 5 },
      { title: "b", atMs: 4 },
    ];
    expect(issuesOf({ video: { ...video, chapters } }, parseMediaState)).toEqual([
      "video.chapters.1.atMs: must not be below the previous chapter's atMs (5)",
    ]);
    expect(issuesOf({ trace: { name: "../x" } }, parseMediaState)).toEqual([
      "trace.name: expected a drive name ([a-z0-9-], up to 63)",
    ]);
    expect(issuesOf({ video: { ...video, startedAt: 1.5 } }, parseMediaState)).toEqual([
      "video.startedAt: must be an integer",
    ]);
    expect(issuesOf({ audio: {} }, parseMediaState)[0]).toMatch(/^\(root\): .*"audio"/);
  });

  it("refuses a perf entry with a bad name, without a name or with an unknown key", () => {
    expect(issuesOf({ perf: { name: "../x" } }, parseMediaState)).toEqual([
      "perf.name: expected a drive name ([a-z0-9-], up to 63)",
    ]);
    expect(issuesOf({ perf: {} }, parseMediaState)[0]).toMatch(/^perf\.name: /);
    expect(issuesOf({ perf: { name: "perf-1", path: "/tmp/x.json" } }, parseMediaState)[0]).toMatch(
      /^perf: .*"path"/,
    );
  });
});
