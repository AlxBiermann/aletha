// Fixture proof of the `evidence` drive (`trellis evidence artifacts`): writes tiny synthetic media
// into .trellis/.cache/drive/demo/ of the working directory under fixed names and prints the lines
// `trellis drive web` prints for them. The bytes are inline so that nothing binary is committed:
// a 1×1 PNG (70 bytes), a WebM EBML header (12 bytes, not playable), an empty zip (22 bytes) and
// the video's chapter file. `--auto-numbered` writes and prints `screenshot-1.png` instead.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = ".trellis/.cache/drive/demo";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]);
const ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
const CHAPTERS = {
  schema: 1,
  video: "walk.webm",
  chapters: [
    { title: "open the page", atMs: 0 },
    { title: "submit the form", atMs: 1200 },
  ],
};

function write(name, bytes) {
  writeFileSync(join(OUT, name), bytes);
  return `${OUT}/${name}`;
}

mkdirSync(OUT, { recursive: true });
if (process.argv.includes("--auto-numbered")) {
  console.log(`artifact: screenshot ${write("screenshot-1.png", PNG)}`);
} else {
  console.log(`artifact: screenshot ${write("home.png", PNG)}`);
  console.log(`artifact: video ${write("walk.webm", WEBM)}`);
  console.log(`chapters: ${write("walk.chapters.json", `${JSON.stringify(CHAPTERS, null, 2)}\n`)}`);
  for (const { title } of CHAPTERS.chapters) console.log(`chapter: ${title}`);
  console.log(`artifact: trace ${write("flow.zip", ZIP)}`);
}
