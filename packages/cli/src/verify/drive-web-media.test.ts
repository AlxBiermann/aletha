import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseVideoChapters } from "@trellis/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  actions,
  calls,
  cleanTemps,
  drive,
  expectOneLine,
  out,
  tempDir,
  workspace,
} from "./drive-web-harness.ts";
import type { Workspace } from "./drive-web-harness.ts";

afterEach(cleanTemps);

const STATE = "media-state.json";

/** Runs each step in order and expects exit 0 from all of them; returns their outputs. */
function steps(ws: Workspace, list: readonly (readonly string[])[]): string[] {
  return list.map((args) => {
    const result = drive(ws, args);
    expect(result.code, `${args.join(" ")}: ${result.out}`).toBe(0);
    return result.out;
  });
}

// Each test runs the CLI (and the fake Playwright) as several child processes; on a loaded machine
// that outlasts vitest's 5 s default, as in tools/evidence.test.mjs.
const SPAWNS = { timeout: 30_000 };

describe("drive web media", SPAWNS, () => {
  it("video stop writes the video and a chapter file with the chapters in order", () => {
    const ws = workspace();
    const printed = steps(ws, [
      ["video", "start"],
      ["video", "chapter", "Greeting"],
      ["video", "chapter", "Two words"],
      ["video", "stop"],
    ]);
    const dir = ".trellis/.cache/drive/trellis";
    expect(printed).toEqual([
      `recording: video ${dir}/video-1.webm\n`,
      "ok: video chapter Greeting\n",
      "ok: video chapter Two words\n",
      `artifact: video ${dir}/video-1.webm\nchapters: ${dir}/video-1.chapters.json\nchapter: Greeting\nchapter: Two words\n`,
    ]);
    const file = join(out(ws), "video-1.chapters.json");
    const chapters = parseVideoChapters(JSON.parse(readFileSync(file, "utf8")));
    expect(chapters.video).toBe("video-1.webm");
    expect(chapters.chapters.map((chapter) => chapter.title)).toEqual(["Greeting", "Two words"]);
    const offsets = chapters.chapters.map((chapter) => chapter.atMs);
    expect(offsets.every((atMs, i) => atMs >= 0 && atMs >= (offsets[i - 1] ?? 0))).toBe(true);
    expect(existsSync(join(out(ws), STATE))).toBe(false);
  });

  it("video and trace file names reach Playwright as absolute paths under the output directory", () => {
    const ws = workspace();
    steps(ws, [
      ["video", "start"],
      ["trace", "start"],
      ["trace", "stop"],
      ["video", "stop"],
    ]);
    expect(actions(ws)).toEqual(["video-start", "run-code", "run-code", "video-stop"]);
    const video = calls(ws)[0]?.args[3] ?? "";
    expect(isAbsolute(video) && video).toBe(join(out(ws), "video-1.webm"));
    const [start, stop] = calls(ws)
      .filter((call) => call.args[2] === "run-code")
      .map((call) => call.args[3] ?? "");
    expect(start).toContain("page.context().tracing.start({ screenshots: true, snapshots: true })");
    expect(stop).toContain(
      `page.context().tracing.stop({ path: ${JSON.stringify(join(out(ws), "trace-1.zip"))} })`,
    );
    expect(existsSync(join(out(ws), "trace-1.zip"))).toBe(true);
  });

  it("trace stop prints the zip relative to the top level; --name and counting name the files", () => {
    const ws = workspace();
    const printed = steps(ws, [
      ["trace", "start", "--name", "login"],
      ["trace", "stop"],
      ["trace", "start"],
      ["trace", "stop"],
      ["video", "start"],
      ["video", "stop"],
      ["video", "start", "--name", "demo"],
      ["video", "stop"],
      ["video", "start"],
    ]);
    const dir = ".trellis/.cache/drive/trellis";
    expect(printed[1]).toBe(`artifact: trace ${dir}/login.zip\n`);
    expect(printed[3]).toBe(`artifact: trace ${dir}/trace-1.zip\n`);
    expect(printed[7]).toMatch(new RegExp(`^artifact: video ${dir}/demo\\.webm\\n`));
    expect(printed[8]).toBe(`recording: video ${dir}/video-2.webm\n`);
  });

  it("open and close discard an unfinished recording, its partial file and the state", () => {
    const ws = workspace();
    for (const end of [["close"], ["open", "http://localhost:8080/"]]) {
      steps(ws, [
        ["video", "start"],
        ["trace", "start"],
      ]);
      writeFileSync(join(out(ws), "video-1.webm"), "partial");
      const result = drive(ws, end);
      expect(result.code).toBe(0);
      expect(result.out).toContain('drive web: discarded the unfinished video "video-1"\n');
      expect(result.out).toContain('drive web: discarded the unfinished trace "trace-1"\n');
      expect(existsSync(join(out(ws), STATE))).toBe(false);
      expect(existsSync(join(out(ws), "video-1.webm"))).toBe(false);
      rmSync(`${ws.log}.video`, { force: true });
    }
    expect(drive(ws, ["video", "start"]).code).toBe(0);
  });

  it("open and close remove an unreadable state file without a word", () => {
    const ws = workspace();
    steps(ws, [["trace", "start"]]);
    writeFileSync(join(out(ws), STATE), "{ half");
    expect(drive(ws, ["close"]).out).toBe("closed: session trellis was not open\n");
    expect(existsSync(join(out(ws), STATE))).toBe(false);
  });

  it("a state path that is no file refuses with open; open removes it only while it is empty", () => {
    const ws = workspace();
    mkdirSync(join(out(ws), STATE, "x"), { recursive: true });
    const refused = drive(ws, ["video", "start"]);
    expect(refused.code).toBe(1);
    expect(refused.out).toMatch(
      /^drive web: cannot read .*media-state\.json \(.*\); run `trellis drive web open <url> --session trellis` to start over\n$/,
    );
    const kept = drive(ws, ["open", "http://localhost:8080/"]);
    expect(kept.code).toBe(1);
    expect(kept.out).toMatch(
      /^drive web: cannot remove .*media-state\.json \(.*\); remove it by hand\n$/,
    );
    expect(existsSync(join(out(ws), STATE, "x"))).toBe(true);
    rmSync(join(out(ws), STATE, "x"), { recursive: true });
    expect(drive(ws, ["open", "http://localhost:8080/"]).code).toBe(0);
    expect(existsSync(join(out(ws), STATE))).toBe(false);
    expect(drive(ws, ["video", "start"]).code).toBe(0);
  });
});

describe("drive web media refuses", SPAWNS, () => {
  const notRunning: [string, string[], string][] = [
    ["video chapter", ["video", "chapter", "Intro"], "no video is recording"],
    ["video stop", ["video", "stop"], "no video is recording"],
    ["trace stop", ["trace", "stop"], "no trace is recording"],
  ];
  for (const [what, args, cause] of notRunning) {
    it(`${what} without a start, naming the start, without calling Playwright`, () => {
      const ws = workspace();
      const result = drive(ws, args);
      expect(result.code).toBe(1);
      const start = `${args[0] ?? ""} start`;
      expectOneLine(
        result.out,
        `drive web: ${cause} in session "trellis"; run \`trellis drive web ${start} --session trellis\` first`,
      );
      expect(existsSync(ws.log)).toBe(false);
    });
  }

  for (const kind of ["video", "trace"]) {
    it(`a second ${kind} start, naming ${kind} stop`, () => {
      const ws = workspace();
      expect(drive(ws, [kind, "start", "--session", "s"]).code).toBe(0);
      const result = drive(ws, [kind, "start", "--session", "s", "--name", "other"]);
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: ${kind} "${kind}-1" is already recording in session "s"; run \`trellis drive web ${kind} stop --session s\` first`,
      );
      expect(calls(ws)).toHaveLength(1);
      expect(existsSync(join(out(ws, "s"), `other.${kind === "video" ? "webm" : "zip"}`))).toBe(
        false,
      );
    });
  }

  for (const title of [" ", "two\nlines"]) {
    it(`a chapter title ${JSON.stringify(title)}, without calling Playwright`, () => {
      const ws = workspace();
      steps(ws, [["video", "start"]]);
      const result = drive(ws, ["video", "chapter", title]);
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: video chapter takes a non-blank title on one line, got ${JSON.stringify(title)}`,
      );
      expect(actions(ws)).toEqual(["video-start"]);
    });
  }

  it("a video Playwright no longer has, dropping it so the next start works", () => {
    const ws = workspace();
    steps(ws, [["video", "start"]]);
    rmSync(`${ws.log}.video`); // The fake forgets the recording: `No videos were recorded.`
    const result = drive(ws, ["video", "stop"]);
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: video "video-1" is gone: session "trellis" was restarted since video start; run `trellis drive web video start --session trellis` again',
    );
    expect(existsSync(join(out(ws), STATE))).toBe(false);
    expect(drive(ws, ["video", "start"]).code).toBe(0);
  });

  it("a trace Playwright no longer has, dropping it", () => {
    const ws = workspace();
    steps(ws, [["trace", "start"]]);
    const gone = "### Error\nError: tracing.stop: Must start tracing before stopping\n";
    const result = drive(ws, ["trace", "stop"], {
      replies: { "run-code": { out: gone, code: 1 } },
    });
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: trace "trace-1" is gone: session "trellis" was restarted since trace start; run `trellis drive web trace start --session trellis` again',
    );
    expect(existsSync(join(out(ws), STATE))).toBe(false);
  });

  it("a session that closed while recording, naming open and dropping the recording", () => {
    const ws = workspace();
    steps(ws, [["video", "start"]]);
    const notOpen = "The browser 'trellis' is not open, please run open first\n";
    const result = drive(ws, ["video", "chapter", "Intro"], {
      replies: { "video-chapter": { out: notOpen, code: 1 } },
    });
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: session "trellis" is not open; run `trellis drive web open <url> --session trellis`',
    );
    expect(existsSync(join(out(ws), STATE))).toBe(false);
  });

  it("a video Playwright reported but did not write, and an unreadable state file", () => {
    const ws = workspace();
    steps(ws, [["video", "start"]]);
    const missing = drive(ws, ["video", "stop"], { env: { FAKE_PW_NO_FILE: "1" } });
    expect(missing.code).toBe(1);
    expectOneLine(
      missing.out,
      "drive web: Playwright reported .trellis/.cache/drive/trellis/video-1.webm but wrote no file",
    );
    writeFileSync(join(out(ws), STATE), '{"video":{"name":"../x"}}');
    const unreadable = drive(ws, ["video", "start"]);
    expect(unreadable.code).toBe(1);
    expect(unreadable.out).toMatch(
      /^drive web: cannot read .*media-state\.json \(video\.name: .*\); run `trellis drive web open <url> --session trellis` to start over\n$/,
    );
  });

  it("a start Playwright refuses because it already records, naming close", () => {
    const replies = {
      "video-start": {
        out: "### Error\nError: Video recording has already been started.\n",
        code: 1,
      },
      "run-code": {
        out: "### Error\nError: tracing.start: Tracing has been already started\n",
        code: 1,
      },
    };
    for (const kind of ["video", "trace"]) {
      const ws = workspace();
      const result = drive(ws, [kind, "start"], { replies });
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: session "trellis" already records a ${kind} that Trellis has no state for (another --out, or its state file was removed); run \`trellis drive web close --session trellis\` and open the session again`,
      );
      expect(existsSync(join(out(ws), STATE))).toBe(false);
    }
  });

  it("suggested commands carry a chosen --out, quoted when it needs it", () => {
    const ws = workspace();
    const plain = tempDir();
    expect(drive(ws, ["video", "stop", "--out", plain]).out).toContain(
      `run \`trellis drive web video start --session trellis --out ${plain}\` first`,
    );
    const spaced = join(tempDir(), "it's here");
    expect(drive(ws, ["trace", "stop", "--out", spaced]).out).toContain(
      `run \`trellis drive web trace start --session trellis --out '${spaced.replace("'", "'\\''")}'\` first`,
    );
  });

  // chmod does not stop root, so the read-only output directory proves nothing there.
  it.skipIf(process.getuid?.() === 0)("a state file that cannot be written, naming close", () => {
    const ws = workspace();
    steps(ws, [["video", "start"]]);
    chmodSync(out(ws), 0o555);
    try {
      const result = drive(ws, ["video", "chapter", "Intro"]);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(
        /^drive web: cannot write .*media-state\.json \(.*\); run `trellis drive web close --session trellis` to discard the recording\n$/,
      );
    } finally {
      chmodSync(out(ws), 0o755);
    }
  });

  it("a chapter file that cannot be written, naming the video", () => {
    const ws = workspace();
    steps(ws, [["video", "start"]]);
    mkdirSync(join(out(ws), "video-1.chapters.json", "x"), { recursive: true });
    const stop = drive(ws, ["video", "stop"]);
    expect(stop.code).toBe(1);
    expectOneLine(
      stop.out.replace(/ \(EISDIR[^)]*\)/, " (EISDIR)"),
      "drive web: cannot write .trellis/.cache/drive/trellis/video-1.chapters.json (EISDIR); the video is at .trellis/.cache/drive/trellis/video-1.webm, its chapters are lost",
    );
  });
});
