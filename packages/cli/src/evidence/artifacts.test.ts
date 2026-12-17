import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { serializeEvidenceBundle } from "@aletha/core";
import type { EvidenceArtifact, EvidenceRun } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { readBundle } from "./bundle.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BUNDLE = ".aletha/evidence/1/evidence.json";
const DIR = ".aletha/.cache/drive/demo";
const CHAPTERS = { schema: 1, video: "walk.webm", chapters: [{ title: "open", atMs: 0 }] };

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo, and inside
// GitHub Actions GITHUB_HEAD_REF names this ticket's branch, not the temp repo's.
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && key !== "GITHUB_HEAD_REF" && key !== "GITHUB_ACTIONS",
    ),
  ),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-artifacts-"));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** A repo with this repo's policy (`branchPrefix` `agent/`) ignoring `.aletha/.cache/`, on `branch`. */
function tempRepo(branch = "agent/1-probe"): string {
  const dir = tempDir();
  mkdirSync(join(dir, ".aletha"));
  writeFileSync(
    join(dir, ".aletha/policy.json"),
    readFileSync(join(REPO_ROOT, ".aletha/policy.json")),
  );
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  appendFileSync(join(dir, ".git/info/exclude"), "/.aletha/.cache/\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
  return dir;
}

/** Writes `file` (repo-relative) in `repo`, creating its folder. */
function put(repo: string, file: string, content: string | Buffer = "x"): string {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), content);
  return file;
}

/** Writes the bundle of issue 1: one run per transcript text, with the given earlier artifacts. */
function seed(
  repo: string,
  transcripts: Record<string, string>,
  artifacts: Record<string, EvidenceArtifact[]> = {},
): string {
  const runs = Object.entries(transcripts).map(([id, text]): EvidenceRun => {
    const transcript = put(repo, `.aletha/evidence/1/${id}.txt`, text);
    const listed = artifacts[id];
    return {
      id,
      claim: `claim of ${id}`,
      command: "true",
      expectExit: 0,
      exitCode: 0,
      transcript,
      sourceHash: "a".repeat(64),
      ...(listed === undefined ? {} : { artifacts: listed }),
    };
  });
  return put(repo, BUNDLE, serializeEvidenceBundle(1, runs));
}

function artifacts(repo: string, ...args: string[]) {
  const result = runCli(["evidence", "artifacts", ...args], { cwd: repo, env: ENV });
  return { code: result.status, out: result.stdout + result.stderr };
}

/** Runs `evidence artifacts <id>`; asserts exit 1, one refusal line, and an unchanged bundle. */
function expectRefusal(repo: string, id: string): string {
  const before = readFileSync(join(repo, BUNDLE));
  const { code, out } = artifacts(repo, id);
  expect(code).toBe(1);
  expect(out).toMatch(/^evidence artifacts: [^\n]+; [^\n]+\n$/);
  expect(readFileSync(join(repo, BUNDLE)).equals(before)).toBe(true);
  return out;
}

const line = (kind: string, path: string) => `artifact: ${kind} ${path}`;

/** A repo whose run P1 printed `lines` (after a valid screenshot when `valid` is set). */
function printedRepo(lines: string[], valid = false): string {
  const repo = tempRepo();
  const first = valid ? [line("screenshot", put(repo, `${DIR}/home.png`))] : [];
  seed(repo, { P1: `${[...first, ...lines].join("\n")}\n` });
  return repo;
}

function readRuns(repo: string): EvidenceRun[] {
  return readBundle(repo, 1)?.runs ?? [];
}

describe("evidence artifacts: registering", () => {
  it("records every printed file in transcript order, normalised, replacing an earlier list", () => {
    const repo = tempRepo();
    put(repo, `${DIR}/home.png`);
    put(repo, `${DIR}/walk.webm`);
    put(repo, `${DIR}/walk.chapters.json`, JSON.stringify(CHAPTERS));
    put(repo, `${DIR}/flow.zip`);
    const transcript = [
      line("screenshot", `./${DIR}//home.png`),
      "\u001b[2mchapters: ignored\u001b[0m",
      line("video", `${DIR}/walk.webm`),
      `${line("trace", `${DIR}/flow.zip`)}\r`,
      line("screenshot", `${DIR}/home.png`),
    ].join("\n");
    seed(repo, { P1: transcript, P2: "" }, { P1: [{ kind: "trace", path: `${DIR}/old.zip` }] });
    const p2 = readRuns(repo)[1];
    const { code, out } = artifacts(repo, "P1");
    expect({ code, out }).toEqual({
      code: 0,
      out: [
        `artifact: P1 screenshot ${DIR}/home.png`,
        `artifact: P1 video ${DIR}/walk.webm (1 chapter)`,
        `artifact: P1 trace ${DIR}/flow.zip`,
        "",
      ].join("\n"),
    });
    const [p1, after] = readRuns(repo);
    expect(p1?.artifacts).toEqual([
      { kind: "screenshot", path: `${DIR}/home.png` },
      { kind: "video", path: `${DIR}/walk.webm` },
      { kind: "trace", path: `${DIR}/flow.zip` },
    ]);
    expect(after).toEqual(p2);
  });
});

describe("evidence artifacts: refusals leave evidence.json byte-identical", () => {
  it("refuses off a ticket branch", () => {
    const repo = tempRepo("feature");
    seed(repo, { P1: line("screenshot", put(repo, `${DIR}/home.png`)) });
    expect(expectRefusal(repo, "P1")).toContain("not on a ticket branch (agent/<N>-…)");
  });

  it("refuses an unknown id", () => {
    const repo = printedRepo([], true);
    expect(expectRefusal(repo, "P9")).toBe(
      `evidence artifacts: no run P9 in ${BUNDLE}; capture it first (node tools/evidence.mjs run P9 "<claim>" -- <command>, or aletha evidence run), then register its artifacts\n`,
    );
  });

  it("refuses a transcript without artifact lines", () => {
    const repo = printedRepo([`  ${line("screenshot", `${DIR}/home.png`)}`, "chapters: x"]);
    expect(expectRefusal(repo, "P1")).toContain(
      "P1's transcript .aletha/evidence/1/P1.txt names no artifact",
    );
  });

  it("refuses a missing file, after a valid one", () => {
    const repo = printedRepo([line("trace", `${DIR}/gone.zip`)], true);
    expect(expectRefusal(repo, "P1")).toContain(
      `P1 prints trace ${DIR}/gone.zip, which does not exist`,
    );
  });

  it("refuses a directory", () => {
    const repo = printedRepo([line("trace", `${DIR}/folder.zip`)]);
    mkdirSync(join(repo, DIR, "folder.zip"), { recursive: true });
    expect(expectRefusal(repo, "P1")).toContain("which is not a regular file");
  });

  it("refuses an absolute path, as a proof in a temp copy prints it", () => {
    const repo = tempRepo();
    put(repo, `${DIR}/home.png`);
    seed(repo, { P1: line("screenshot", join(repo, DIR, "home.png")) });
    expect(expectRefusal(repo, "P1")).toContain(
      ", an absolute path (a proof inside a with-copy.mjs",
    );
  });

  it("refuses a backslash path", () => {
    const repo = printedRepo([line("screenshot", ".aletha\\.cache\\home.png")]);
    expect(expectRefusal(repo, "P1")).toContain("not a repo-relative POSIX path");
  });

  it("refuses a .. segment", () => {
    const repo = printedRepo([line("screenshot", `${DIR}/../../../../outside.png`)]);
    expect(expectRefusal(repo, "P1")).toContain("a path with a .. segment");
  });

  it("refuses a path that leaves the repository through a symlinked directory", () => {
    const repo = printedRepo([line("screenshot", `${DIR}/linked/home.png`)]);
    const outside = tempDir();
    writeFileSync(join(outside, "home.png"), "x");
    mkdirSync(join(repo, DIR), { recursive: true });
    symlinkSync(outside, join(repo, DIR, "linked"));
    expect(expectRefusal(repo, "P1")).toContain("which resolves outside the repository");
  });

  // The file lies in another ticket's folder: the root holds only ticket folders, and the bundle
  // of issue 1 stays valid, so the artifact rule is what refuses.
  it.each([
    ["a symlinked folder", "media/ev", "../.aletha/evidence/2", "media/ev/home.png"],
    ["a symlinked .aletha", "al", ".aletha", "al/evidence/2/home.png"],
  ])(
    "refuses a path that reaches the evidence folder through %s",
    (_, link, target, printedPath) => {
      const repo = printedRepo([line("screenshot", printedPath)]);
      put(repo, ".aletha/evidence/2/home.png");
      mkdirSync(dirname(join(repo, link)), { recursive: true });
      symlinkSync(target, join(repo, link));
      expect(expectRefusal(repo, "P1")).toBe(
        `evidence artifacts: P1 prints screenshot ${printedPath}, which resolves through a symbolic link inside the evidence folder .aletha/evidence/, which holds only the record and its transcripts; let the proof write the file under .aletha/.cache/drive/ (the aletha drive web default) or another folder\n`,
      );
    },
  );

  it("refuses a symlink", () => {
    const repo = printedRepo([line("screenshot", `${DIR}/link.png`)], true);
    symlinkSync("home.png", join(repo, DIR, "link.png"));
    expect(expectRefusal(repo, "P1")).toContain(
      `P1 prints screenshot ${DIR}/link.png, a symbolic link`,
    );
  });

  it("refuses an auto-numbered name", () => {
    const repo = printedRepo([line("screenshot", `${DIR}/screenshot-1.png`)]);
    put(repo, `${DIR}/screenshot-1.png`);
    expect(expectRefusal(repo, "P1")).toContain("an auto-numbered name");
  });

  it("refuses a path another run registered", () => {
    const repo = tempRepo();
    const home = put(repo, `${DIR}/home.png`);
    seed(
      repo,
      { P1: line("screenshot", home), P2: "" },
      { P2: [{ kind: "screenshot", path: home }] },
    );
    expect(expectRefusal(repo, "P1")).toContain(`P1 prints ${home}, which P2 already registered`);
  });

  it("refuses an extension that does not fit the kind", () => {
    const repo = printedRepo([line("video", `${DIR}/walk.mp4`)]);
    put(repo, `${DIR}/walk.mp4`);
    expect(expectRefusal(repo, "P1")).toContain("which does not end in .webm");
  });

  it("refuses a file over 25 MiB (sparse)", () => {
    const repo = printedRepo([line("trace", `${DIR}/big.zip`)]);
    put(repo, `${DIR}/big.zip`, "");
    truncateSync(join(repo, DIR, "big.zip"), 25 * 1024 * 1024 + 1);
    expect(expectRefusal(repo, "P1")).toContain(
      `P1 prints trace ${DIR}/big.zip, 25.0 MiB, over the limit of 25 MiB per file`,
    );
  });

  it.each([
    ["missing", null, `without its chapter file ${DIR}/walk.chapters.json`],
    ["invalid", '{"schema":1,"video":"walk.webm"}', "is invalid (chapters: "],
    ["foreign", JSON.stringify({ ...CHAPTERS, video: "other.webm" }), "names video other.webm"],
  ])("refuses a video whose chapter file is %s", (_, chapters, cause) => {
    const repo = printedRepo([line("video", `${DIR}/walk.webm`)], true);
    put(repo, `${DIR}/walk.webm`);
    if (chapters !== null) put(repo, `${DIR}/walk.chapters.json`, chapters);
    expect(expectRefusal(repo, "P1")).toContain(cause);
  });

  it("refuses a chapter file that is a symlink out of the repository, without reading it", () => {
    const repo = printedRepo([line("video", `${DIR}/walk.webm`)]);
    put(repo, `${DIR}/walk.webm`);
    const outside = tempDir();
    writeFileSync(join(outside, "secret.json"), "not json: secret");
    symlinkSync(join(outside, "secret.json"), join(repo, DIR, "walk.chapters.json"));
    const out = expectRefusal(repo, "P1");
    expect(out).toContain(`its chapter file ${DIR}/walk.chapters.json is a symbolic link`);
    expect(out).not.toContain("secret");
  });
});
