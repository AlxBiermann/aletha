## Summary

The ticket asked for video and trace recording on the `trellis drive web` session from #159, so
V-5 can attach a video with chapters and a trace to a PR. `trellis drive web video start`,
`video chapter <title>` and `video stop` now record the page into a WebM video with a title card
per chapter and write a small chapter file next to it with each chapter's title and offset;
`trace start` and `trace stop` save one Playwright trace zip that `playwright show-trace` opens.
Everything lands in the git-ignored `.trellis/.cache/drive/<session>/` folder; nothing of it is
committed.

## Changes

- New `trellis drive web video start [--name <n>]`, `video chapter <title>` and `video stop`:
  `video stop` prints `artifact: video <path>`, `chapters: <path>` and one `chapter: <title>`
  line per chapter, with paths relative to the repo.
- The chapter file `<name>.chapters.json` holds the schema version, the video's file name and the
  chapters in order with `atMs` (milliseconds since `video start`, never decreasing). Its schema
  `parseVideoChapters` lives in `@trellis/core`, ready for V-5 to read.
- New `trellis drive web trace start [--name <n>]` and `trace stop`: one zip with the trace,
  screenshots and DOM snapshots, printed as `artifact: trace <path>`.
- Mistakes end with one `drive web:` line naming the command to run first: a chapter or stop
  without a running video, a second start, a trace stop without a trace, a blank or multi-line
  chapter title, or a recording the browser no longer has.
- `open` and `close` throw away an unfinished recording and say so, so a session that closed or
  timed out while recording never breaks the next `open`.
- The `drive-web` driver and feature map now drive and check video, chapters and trace against a
  real headless Chromium.

## After merge

none

## Risks and deviations

- Decided before start and written into the ticket: `trace start` takes `--name` like
  `video start`, and the chapter file is an object with `schema` and `video` around the chapter
  list, like the repo's other contract files.
- Chapter offsets come from the clock of the machine running Trellis, measured just before the
  title card is requested; they are close to, not exactly, the position in the video. Each
  `video chapter` call waits about 2 seconds while Playwright shows the card.
- Playwright itself accepts a chapter or a stop without a recording and silently drops a
  recording when the session closes, so Trellis keeps its own small state file
  (`<out>/media-state.json`) per session. Every call of a session must use the same `--out`.
- Sizes: a 7-second video of the fixture page is about 100 KB (VP9 in WebM, 800x450), its trace
  about 10 KB, its chapter file under 1 KB. They stay in the git-ignored output folder; evidence
  transcripts are text only and show no ports, PIDs, temp paths, durations or byte sizes.
- `gate-exec` gets slower by the extra video and trace steps of the `drive-web` driver, which two
  proofs run (each drive takes about 18 s locally instead of about 7 s).

## Untested until merge

- none
