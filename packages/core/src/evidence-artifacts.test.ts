import { describe, expect, it } from "vitest";
import type { EvidenceRun } from "./evidence.ts";
import {
  ARTIFACT_MAX_BYTES,
  chapterFileRefusal,
  fileRefusal,
  plannedArtifacts,
  printedArtifacts,
  videoChapters,
  videoChaptersPath,
} from "./evidence-artifacts.ts";
import type { EvidenceArtifact } from "./evidence-artifacts.ts";

const DIR = ".aletha/.cache/drive/demo";
const TRANSCRIPT = ".aletha/evidence/1/P1.txt";

// `core` has no Node builtins; the CLI injects `stripVTControlCharacters`. SGR colours suffice here.
const SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const printed = (text: string) => printedArtifacts(text, (t) => t.replace(SGR, ""));

function run(id: string, artifacts?: EvidenceArtifact[]): EvidenceRun {
  return {
    id,
    claim: "claim",
    command: "true",
    expectExit: 0,
    exitCode: 0,
    transcript: `.aletha/evidence/1/${id}.txt`,
    sourceHash: "a".repeat(64),
    ...(artifacts === undefined ? {} : { artifacts }),
  };
}

describe("printedArtifacts", () => {
  it("keeps exactly the artifact lines, in transcript order", () => {
    const text = [
      "opened: http://localhost (session demo)",
      `artifact: video ${DIR}/walk.webm`,
      `chapters: ${DIR}/walk.chapters.json`,
      "chapter: open the page",
      `artifact: screenshot ${DIR}/home.png`,
      `artifact: trace ${DIR}/flow.zip`,
      "",
    ].join("\n");
    expect(printed(text)).toEqual([
      { kind: "video", path: `${DIR}/walk.webm` },
      { kind: "screenshot", path: `${DIR}/home.png` },
      { kind: "trace", path: `${DIR}/flow.zip` },
    ]);
  });

  it("ignores look-alikes: indented, unknown kind, chapters line, prefix, no path, blank edges", () => {
    const text = [
      `  artifact: screenshot ${DIR}/indented.png`,
      `artifact: picture ${DIR}/unknown.png`,
      `chapters: ${DIR}/walk.chapters.json`,
      `recording: video ${DIR}/walk.webm`,
      `# artifact: screenshot ${DIR}/comment.png`,
      "artifact: screenshot",
      "artifact: screenshot ",
      `artifact:  screenshot ${DIR}/two-spaces.png`,
      `artifact: screenshot ${DIR}/trailing.png `,
      `Artifact: screenshot ${DIR}/capital.png`,
    ].join("\n");
    expect(printed(text)).toEqual([]);
  });

  it("reads ANSI-coloured and CRLF lines", () => {
    const text = `\u001b[32martifact: screenshot ${DIR}/green.png\u001b[0m\r\nartifact: trace ${DIR}/crlf.zip\r\n`;
    expect(printed(text)).toEqual([
      { kind: "screenshot", path: `${DIR}/green.png` },
      { kind: "trace", path: `${DIR}/crlf.zip` },
    ]);
  });

  it("keeps a path printed twice once, at its first line, whatever kind the repeat names", () => {
    const text = [
      `artifact: screenshot ${DIR}/home.png`,
      `artifact: trace ${DIR}/flow.zip`,
      `artifact: screenshot ${DIR}/home.png`,
      `artifact: video ./${DIR}/home.png`,
    ].join("\n");
    expect(printed(text)).toHaveLength(4);
    expect(plannedArtifacts("P1", TRANSCRIPT, printed(text), [run("P1")])).toEqual({
      artifacts: [
        { kind: "screenshot", path: `${DIR}/home.png` },
        { kind: "trace", path: `${DIR}/flow.zip` },
      ],
    });
  });

  it("keeps a path with inner spaces whole", () => {
    expect(printed("artifact: screenshot my shots/home page.png")).toEqual([
      { kind: "screenshot", path: "my shots/home page.png" },
    ]);
  });
});

describe("plannedArtifacts", () => {
  const plan = (entries: EvidenceArtifact[], runs: EvidenceRun[] = [run("P1")]) =>
    plannedArtifacts("P1", TRANSCRIPT, entries, runs);
  const refusal = (entries: EvidenceArtifact[], runs?: EvidenceRun[]) => {
    const result = plan(entries, runs);
    return "refusal" in result ? result.refusal : null;
  };

  it("normalises paths and drops a path that repeats after normalising", () => {
    expect(
      plan([
        { kind: "screenshot", path: `./${DIR}//home.png` },
        { kind: "screenshot", path: `${DIR}/./home.png` },
        { kind: "trace", path: `${DIR}/flow.zip` },
      ]),
    ).toEqual({
      artifacts: [
        { kind: "screenshot", path: `${DIR}/home.png` },
        { kind: "trace", path: `${DIR}/flow.zip` },
      ],
    });
  });

  it("refuses a transcript without artifact lines", () => {
    expect(refusal([])).toBe(
      `P1's transcript ${TRANSCRIPT} names no artifact (no line "artifact: screenshot|video|trace <path>"); capture a proof that prints them, as aletha drive web does, then register again`,
    );
  });

  it.each([
    ["/tmp/copy/home.png", "an absolute path"],
    ["C:/copy/home.png", "an absolute path"],
    ["~/home.png", "an absolute path"],
    [`${DIR}/../../../home.png`, "a path with a .. segment"],
    [`${DIR}\\home.png`, "not a repo-relative POSIX path"],
    [`${DIR}/\u0007home.png`, "not a repo-relative POSIX path"],
    [`${DIR}/ /home.png`, "not a repo-relative POSIX path"],
    ["./", "not a repo-relative POSIX path"],
  ])("refuses the path %j as %s", (path, cause) => {
    expect(refusal([{ kind: "screenshot", path }])).toMatch(
      new RegExp(`^P1 prints .*, ${cause}.*; .+$`),
    );
  });

  it.each([
    ["screenshot", `${DIR}/home.jpg`, ".png"],
    ["video", `${DIR}/walk.mp4`, ".webm"],
    ["trace", `${DIR}/flow.json`, ".zip"],
    ["screenshot", `${DIR}/.png`, ".png"],
  ] as const)("refuses %s %s, which does not end in %s", (kind, path, extension) => {
    expect(refusal([{ kind, path }])).toBe(
      `P1 prints ${kind} ${path}, which does not end in ${extension}; a screenshot is a .png, a video a .webm, a trace a .zip: print the file aletha drive web wrote`,
    );
  });

  it.each([
    ".aletha/evidence/1/home.png",
    "./.aletha//evidence/1/home.png",
    ".aletha/./evidence/home.png",
    ".Aletha/EVIDENCE/1/home.png",
  ])("refuses %j inside the evidence folder and plans one under .aletha/.cache/drive/", (path) => {
    expect(refusal([{ kind: "screenshot", path }])).toBe(
      `P1 prints ${path}, inside the evidence folder .aletha/evidence/, which holds only the record and its transcripts; let the proof write the file under .aletha/.cache/drive/ (the aletha drive web default) or another folder`,
    );
    const outside = [
      { kind: "screenshot", path: `${DIR}/home.png` },
      { kind: "screenshot", path: ".aletha/evidence-media/home.png" },
    ] as const;
    expect(plan([...outside])).toEqual({ artifacts: outside });
  });

  it("refuses a path that leaves a folder for the evidence folder by its .. segment first", () => {
    expect(refusal([{ kind: "screenshot", path: "x/../.aletha/evidence/1/a.png" }])).toMatch(
      /^P1 prints x\/\.\.\/\.aletha\/evidence\/1\/a\.png, a path with a \.\. segment; /,
    );
  });

  it.each([
    ["screenshot", "screenshot-1.png"],
    ["video", "video-12.webm"],
    ["trace", "trace-3.zip"],
  ] as const)("refuses the auto-numbered %s %s", (kind, name) => {
    expect(refusal([{ kind, path: `${DIR}/${name}` }])).toBe(
      `P1 prints ${kind} ${DIR}/${name}, an auto-numbered name whose number depends on what earlier drives left, so a clean CI re-run may write another name; give it a fixed name with --name (aletha drive web screenshot|video start|trace start --name <name>)`,
    );
  });

  it("accepts names that only look numbered", () => {
    const entries = [
      { kind: "screenshot", path: `${DIR}/screenshot-1a.png` },
      { kind: "video", path: `${DIR}/video-one.webm` },
      { kind: "trace", path: `${DIR}/my-trace-1.zip` },
    ] as const;
    expect(plan([...entries])).toEqual({ artifacts: entries });
  });

  it("refuses a path another run registered, but not one this run registered before", () => {
    const home = { kind: "screenshot", path: `${DIR}/home.png` } as const;
    expect(refusal([home], [run("P1"), run("P2", [home])])).toBe(
      `P1 prints ${DIR}/home.png, which P2 already registered; each run registers its own files: let this proof write the file under another --name`,
    );
    expect(plan([home], [run("P1", [home])])).toEqual({ artifacts: [home] });
  });
});

describe("fileRefusal", () => {
  const video = { kind: "video", path: `${DIR}/walk.webm` } as const;

  it("accepts a regular file up to 25 MiB", () => {
    expect(fileRefusal("P1", video, { kind: "file", bytes: ARTIFACT_MAX_BYTES })).toBeNull();
  });

  it.each([
    [{ kind: "missing" }, "which does not exist"],
    [{ kind: "symlink" }, "a symbolic link"],
    [{ kind: "other" }, "which is not a regular file"],
    [{ kind: "outside" }, "which resolves outside the repository"],
    [
      { kind: "evidence" },
      "which resolves through a symbolic link inside the evidence folder .aletha/evidence/",
    ],
    [{ kind: "file", bytes: ARTIFACT_MAX_BYTES + 1 }, "25.0 MiB, over the limit of 25 MiB"],
  ] as const)("refuses %j: %s", (state, cause) => {
    const text = fileRefusal("P1", video, state);
    expect(text).toContain(`P1 prints video ${DIR}/walk.webm, ${cause}`);
    expect(text).toMatch(/^[^\n]+; [^\n]+$/);
  });
});

describe("chapterFileRefusal", () => {
  const path = `${DIR}/walk.webm`;
  const file = `${DIR}/walk.chapters.json`;

  it("lets a regular file up to 25 MiB be read", () => {
    expect(chapterFileRefusal("P1", path, { kind: "file", bytes: 200 })).toBeNull();
  });

  it.each([
    [{ kind: "missing" }, `P1 prints video ${path} without its chapter file ${file}`],
    [{ kind: "symlink" }, `but its chapter file ${file} is a symbolic link`],
    [{ kind: "other" }, `but its chapter file ${file} is not a regular file`],
    [{ kind: "outside" }, `but its chapter file ${file} resolves outside the repository`],
    [
      { kind: "evidence" },
      `but its chapter file ${file} resolves through a symbolic link inside the evidence folder .aletha/evidence/`,
    ],
    [{ kind: "file", bytes: ARTIFACT_MAX_BYTES + 1 }, "is 25.0 MiB, over the limit of 25 MiB"],
  ] as const)("refuses %j", (state, cause) => {
    const text = chapterFileRefusal("P1", path, state);
    expect(text).toContain(cause);
    expect(text).toMatch(/^[^\n]+; record the video with aletha drive web video start\|stop/);
  });
});
describe("videoChapters", () => {
  const path = `${DIR}/walk.webm`;
  const file = `${DIR}/walk.chapters.json`;
  const chapters = (video: string) =>
    JSON.stringify({ schema: 1, video, chapters: [{ title: "open", atMs: 0 }] });

  it("finds the chapter file beside the video", () => {
    expect(videoChaptersPath(path)).toBe(file);
  });

  it("counts the chapters of a chapter file naming the video", () => {
    expect(videoChapters("P1", path, chapters("walk.webm"))).toEqual({ chapters: 1 });
  });

  it.each([
    [null, `without its chapter file ${file}`],
    ["{", `but its chapter file ${file} is invalid (invalid JSON (`],
    ['{"schema":2}', `but its chapter file ${file} is invalid (schema: `],
    [chapters("other.webm"), `but its chapter file ${file} names video other.webm`],
  ])("refuses the chapter file %j", (text, cause) => {
    const result = videoChapters("P1", path, text);
    expect(result).toHaveProperty("refusal");
    const refusal = "refusal" in result ? result.refusal : "";
    expect(refusal).toContain(cause);
    expect(refusal).toMatch(
      /; record the video with aletha drive web video start\|stop, which writes the chapter file beside it$/,
    );
    expect(refusal).not.toContain("\n");
  });
});
