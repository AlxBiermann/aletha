import { describe, expect, it } from "vitest";
import type { EvidenceRun } from "./evidence.ts";
import type { ArtifactFileState, EvidenceArtifact } from "./evidence-artifacts.ts";
import {
  NO_PAGE,
  PAGE_CSP,
  chapterTime,
  checkedMedia,
  checkedPage,
  evidencePagePath,
  pageSizeRefusal,
  plannedPage,
  renderEvidencePage,
} from "./evidence-page.ts";
import type { CheckedMedia, PageInput, PageProbe, PlannedMedia } from "./evidence-page.ts";

const MIB = 1024 * 1024;
const DIR = ".aletha/.cache/drive/demo";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WEBM = [0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84];
const ZIP = [0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0];
const CHAPTERS = JSON.stringify({
  schema: 1,
  video: "walk.webm",
  chapters: [
    { title: "open the page", atMs: 0 },
    { title: "submit", atMs: 1200 },
  ],
});

function run(id: string, artifacts?: EvidenceArtifact[], claim = `claim of ${id}`): EvidenceRun {
  return {
    id,
    claim,
    command: "node media/demo.mjs",
    expectExit: 0,
    exitCode: 0,
    transcript: `.aletha/evidence/1/${id}.txt`,
    sourceHash: "a".repeat(64),
    ...(artifacts === undefined ? {} : { artifacts }),
  };
}

const png = (name: string): EvidenceArtifact => ({ kind: "screenshot", path: `${DIR}/${name}` });
const webm = (name: string): EvidenceArtifact => ({ kind: "video", path: `${DIR}/${name}` });

/** A probe over in-memory files: path → first bytes and size, or text for a chapter file. */
function probe(files: Record<string, { head?: number[] | null; bytes?: number; text?: string }>) {
  return {
    state: (path: string): ArtifactFileState => {
      const file = files[path];
      if (file === undefined) return { kind: "missing" };
      return { kind: "file", bytes: file.bytes ?? file.text?.length ?? 8 };
    },
    head: (path: string) => {
      const head = files[path]?.head;
      return head === null ? null : Uint8Array.from(head ?? []);
    },
    text: (path: string) => files[path]?.text ?? null,
  } satisfies PageProbe;
}

function refusal(media: PlannedMedia, p: PageProbe): string {
  const result = checkedMedia(media, p);
  if (!("refusal" in result)) throw new Error("expected a refusal");
  return result.refusal;
}

const HOSTILE = `<script>alert("x")</script> 'single' "double" </style> & <b>bold</b>`;

/** A page input with every text from the bundle and the chapter file set to hostile strings. */
function hostileInput(): PageInput {
  const path = `${DIR}/<img src=x onerror=alert(1)>"'.png`;
  return {
    issue: 7,
    commit: "abc1234",
    withoutMedia: ["P2"],
    runs: [
      {
        run: { ...run("P1", [], HOSTILE), command: `echo ${HOSTILE}` },
        media: [
          { kind: "screenshot", path, base64: "AAAA", chapters: [] },
          {
            kind: "video",
            path: `${DIR}/walk.webm`,
            base64: "GkXf",
            chapters: [
              { title: "javascript:alert(1)", atMs: 0 },
              { title: HOSTILE, atMs: 61_500 },
            ],
          },
          { kind: "trace", path: `${DIR}/"flow<'.zip`, base64: "UEsF", chapters: [] },
        ],
      },
    ],
  };
}

describe("renderEvidencePage", () => {
  const html = renderEvidencePage(hostileInput());
  const tags = html.match(/<[^>]*>/g) ?? [];

  it("shows claim, command, file names and chapter titles only escaped", () => {
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<img src=x");
    expect(html.match(/<\/style>/g)).toHaveLength(1);
    expect(html).toContain(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &#39;single&#39; &quot;double&quot; &lt;/style&gt; &amp; &lt;b&gt;bold&lt;/b&gt;",
    );
    expect(html).toContain(`<pre><code>echo &lt;script&gt;`);
    expect(html).toContain(`alt="P1 &lt;img src=x onerror=alert(1)&gt;&quot;&#39;.png"`);
    expect(html).toContain(`download="P1-&quot;flow&lt;&#39;.zip"`);
    expect(html).toContain("<li><code>~0:00</code> javascript:alert(1)</li>");
  });

  it("has no script, no event attribute and no attribute value other than data:", () => {
    for (const tag of tags) {
      // Escaped values hold no raw `"`, so what is left outside quotes are names and the tag name.
      const names = tag.replace(/"[^"]*"/g, '""');
      expect(names).not.toMatch(/\son[a-z]+\s*=/i);
      expect(names).toMatch(/^<\/?[a-z0-9!]+(?:\s[a-z-]+(?:="")?)*>$/i);
      expect(names).not.toMatch(/^<script/i);
    }
    for (const value of [...html.matchAll(/="([^"]*)"/g)].map((m) => m[1] ?? "")) {
      expect(value).not.toMatch(/^\s*javascript:/i);
    }
    const values = [...html.matchAll(/\s(?:src|href)="([^"]*)"/g)].map((m) => m[1]);
    expect(values).toHaveLength(4);
    for (const value of values) expect(value).toMatch(/^data:/);
    expect(html).not.toMatch(/https?:/);
  });

  it("carries the exact Content-Security-Policy and an inline favicon", () => {
    expect(PAGE_CSP).toBe(
      "default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'",
    );
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`);
    expect(html).toContain(`<link rel="icon" href="data:,">`);
  });

  it("embeds each kind with its MIME type and the trace hint with the downloaded name", () => {
    expect(html).toContain(`<img src="data:image/png;base64,AAAA"`);
    expect(html).toContain(
      `<video aria-label="Video walk.webm of P1" controls preload="metadata" src="data:video/webm;base64,GkXf">`,
    );
    expect(html).toContain(`<a href="data:application/zip;base64,UEsF"`);
    expect(html).toContain("<code>npx playwright show-trace P1-&quot;flow&lt;&#39;.zip</code>");
    expect(html).toContain("<h1>Evidence for #7</h1>");
    expect(html).toContain("<code>abc1234</code>");
    expect(html).toContain("Exit 0 (expected 0)");
  });

  it("names the runs without media in the header, and only when there are some", () => {
    expect(html).toContain("Runs without media: P2;");
    const none = renderEvidencePage({ ...hostileInput(), withoutMedia: [] });
    expect(none).not.toContain("Runs without media");
  });

  it("gives the same bytes for the same input", () => {
    expect(renderEvidencePage(hostileInput())).toBe(html);
  });
});

describe("chapterTime", () => {
  it("prints ~m:ss with seconds rounded down", () => {
    expect([0, 999, 1200, 59_999, 60_000, 61_500, 3_725_000].map(chapterTime)).toEqual([
      "~0:00",
      "~0:00",
      "~0:01",
      "~0:59",
      "~1:00",
      "~1:01",
      "~62:05",
    ]);
  });
});

describe("plannedPage", () => {
  it("orders runs by id number, keeps stored order and lists the runs without media", () => {
    const plan = plannedPage([
      run("P10", [png("b.png")]),
      run("P2", [webm("walk.webm"), png("a.png")]),
      run("P3"),
      run("P4", []),
    ]);
    expect(plan.media.map((m) => `${m.run.id} ${m.artifact.path}`)).toEqual([
      `P2 ${DIR}/walk.webm`,
      `P2 ${DIR}/a.png`,
      `P10 ${DIR}/b.png`,
    ]);
    expect(plan.withoutMedia).toEqual(["P3", "P4"]);
    expect(NO_PAGE).toBe("page: none (no run registered artifacts)");
    expect(evidencePagePath(12)).toBe(".aletha/.cache/evidence/12/evidence-12.html");
  });
});

describe("checkedPage", () => {
  const pageRefusal = (runs: EvidenceRun[], p: PageProbe = probe({})): string => {
    const result = checkedPage(plannedPage(runs).media, p);
    if (!("refusal" in result)) throw new Error("expected a refusal");
    return result.refusal;
  };
  const files = { [`${DIR}/a.png`]: { head: PNG } };

  it("refuses an extension that does not fit the kind", () => {
    expect(pageRefusal([run("P1", [{ kind: "video", path: `${DIR}/walk.png` }])])).toBe(
      `P1 video ${DIR}/walk.png does not end in .webm; a screenshot is a .png, a video a .webm, a trace a .zip: register the files the proof wrote again (aletha evidence artifacts P1)`,
    );
  });

  it("refuses a path registered by two runs, or listed twice in one", () => {
    expect(pageRefusal([run("P1", [png("a.png")]), run("P2", [png("a.png")])], probe(files))).toBe(
      `P2 screenshot ${DIR}/a.png is registered by P1 too; each run registers its own files: let one proof write it under another --name and register again`,
    );
    expect(pageRefusal([run("P1", [png("a.png"), png("a.png")])], probe(files))).toBe(
      `P1 screenshot ${DIR}/a.png is listed twice in P1; register the files the proof wrote again (aletha evidence artifacts P1)`,
    );
  });

  it("reports the first problem in run and stored order, whatever its kind", () => {
    const runs = [run("P1", [png("gone.png")]), run("P2", [{ kind: "trace", path: "x.png" }])];
    expect(pageRefusal(runs)).toMatch(
      new RegExp(`^P1 screenshot ${DIR}/gone\\.png does not exist`),
    );
  });

  it("checks the page limit after every file, and passes what fits", () => {
    const big = { head: PNG, bytes: 20 * MIB };
    const p = probe({ [`${DIR}/a.png`]: big, [`${DIR}/b.png`]: big, [`${DIR}/c.png`]: big });
    expect(pageRefusal([run("P1", [png("a.png"), png("b.png"), png("c.png")])], p)).toMatch(
      /^the embedded files total 60\.0 MiB/,
    );
    expect(checkedPage(plannedPage([run("P1", [png("a.png")])]).media, p)).toMatchObject({
      media: [{ bytes: 20 * MIB }],
    });
  });
});

describe("checkedMedia", () => {
  const shot = { run: run("P1"), artifact: png("home.png") };
  const video = { run: run("P1"), artifact: webm("walk.webm") };
  const chapters = `${DIR}/walk.chapters.json`;

  it("returns size and chapters of files that pass", () => {
    const p = probe({
      [`${DIR}/walk.webm`]: { head: WEBM, bytes: 100 },
      [chapters]: { text: CHAPTERS },
    });
    const result = checkedMedia(video, p);
    expect(result).toMatchObject({
      bytes: 100,
      chapters: [{ title: "open the page", atMs: 0 }, {}],
    });
    const zip = { run: run("P1"), artifact: { kind: "trace", path: `${DIR}/f.zip` } } as const;
    expect(checkedMedia(zip, probe({ [`${DIR}/f.zip`]: { head: ZIP } }))).toMatchObject({
      bytes: 8,
      chapters: [],
    });
  });

  it("refuses a missing file, naming the run, the path and the re-run", () => {
    expect(refusal(shot, probe({}))).toBe(
      `P1 screenshot ${DIR}/home.png does not exist; re-run the proof (node tools/evidence.mjs rerun), which must write the same path, then build the page again`,
    );
  });

  it("refuses a file over 25 MiB with its size and the limit", () => {
    const p = probe({ [`${DIR}/home.png`]: { head: PNG, bytes: 25 * MIB + 1 } });
    expect(refusal(shot, p)).toBe(
      `P1 screenshot ${DIR}/home.png is 25.0 MiB (26214401 bytes), over the limit of 25 MiB (26214400 bytes) per file; record a shorter video or a smaller screenshot, re-run the proof and register again`,
    );
    const exact = probe({ [`${DIR}/home.png`]: { head: PNG, bytes: 25 * MIB } });
    expect(checkedMedia(shot, exact)).toMatchObject({ bytes: 25 * MIB });
  });

  it("refuses a file whose first bytes are not those of its kind", () => {
    expect(refusal(shot, probe({ [`${DIR}/home.png`]: { head: WEBM } }))).toBe(
      `P1 screenshot ${DIR}/home.png is not a PNG file (signature 89 50 4E 47 0D 0A 1A 0A); re-run the proof (node tools/evidence.mjs rerun), which must write the same path, so that it writes the file aletha drive web wrote`,
    );
    expect(refusal(video, probe({ [`${DIR}/walk.webm`]: { head: [0x1a, 0x45] } }))).toContain(
      "is not a WebM file (EBML header 1A 45 DF A3)",
    );
  });

  it("refuses a video whose chapter file is missing, invalid or names another video", () => {
    const head = { [`${DIR}/walk.webm`]: { head: WEBM } };
    const fix =
      "record the video with aletha drive web video start|stop, which writes the chapter file beside it, and re-run the proof";
    expect(refusal(video, probe(head))).toBe(
      `P1 video ${DIR}/walk.webm: its chapter file ${chapters} does not exist; ${fix}`,
    );
    expect(refusal(video, probe({ ...head, [chapters]: { text: "{" } }))).toMatch(
      new RegExp(`^P1 video ${DIR}/walk\\.webm: its chapter file .+ is invalid \\(invalid JSON`),
    );
    const other = CHAPTERS.replace("walk.webm", "other.webm");
    expect(refusal(video, probe({ ...head, [chapters]: { text: other } }))).toBe(
      `P1 video ${DIR}/walk.webm: its chapter file ${chapters} names video other.webm; ${fix}`,
    );
  });

  it("gives a chapter file in any refused state the chapter fix", () => {
    const p = {
      ...probe({ [`${DIR}/walk.webm`]: { head: WEBM } }),
      state: (path: string): ArtifactFileState =>
        path === chapters ? { kind: "symlink" } : { kind: "file", bytes: 8 },
    };
    expect(refusal(video, p)).toBe(
      `P1 video ${DIR}/walk.webm: its chapter file ${chapters} is a symbolic link; record the video with aletha drive web video start|stop, which writes the chapter file beside it, and re-run the proof`,
    );
  });

  it("refuses a file whose first bytes cannot be read", () => {
    expect(refusal(shot, probe({ [`${DIR}/home.png`]: { head: null } }))).toBe(
      `P1 screenshot ${DIR}/home.png cannot be read; re-run the proof (node tools/evidence.mjs rerun), which must write the same path, so that it writes a readable file`,
    );
  });
});

describe("pageSizeRefusal", () => {
  const sized = (id: string, bytes: number): CheckedMedia => ({
    run: run(id),
    artifact: webm(`${id.toLowerCase()}.webm`),
    bytes,
    chapters: [],
  });

  it("allows 50 MiB of raw bytes and refuses more, with the total, the limit and the largest", () => {
    expect(pageSizeRefusal([sized("P1", 25 * MIB), sized("P2", 25 * MIB)])).toBeNull();
    const media = [sized("P1", 20 * MIB), sized("P2", 21 * MIB), sized("P3", 10 * MIB)];
    expect(pageSizeRefusal(media)).toBe(
      `the embedded files total 51.0 MiB (53477376 bytes), over the limit of 50 MiB (52428800 bytes) per page (raw bytes before base64; the largest is P2 video ${DIR}/p2.webm at 21.0 MiB (22020096 bytes)); register fewer or smaller files`,
    );
  });
});
