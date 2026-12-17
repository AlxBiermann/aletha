import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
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

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BUNDLE = ".aletha/evidence/1/evidence.json";
const PAGE = ".aletha/.cache/evidence/1/evidence-1.html";
const DIR = ".aletha/.cache/drive/demo";
const MIB = 1024 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]);
const ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array<number>(18).fill(0)]);
const CHAPTERS = {
  schema: 1,
  video: "walk.webm",
  chapters: [
    { title: "open the page", atMs: 0 },
    { title: "submit the form", atMs: 1200 },
  ],
};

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
  const dir = mkdtempSync(join(tmpdir(), "aletha-page-"));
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

/** Writes the bundle of issue 1: one run per id with the given artifacts (`null`: none). */
function seed(repo: string, runs: Record<string, EvidenceArtifact[] | null>): void {
  const entries = Object.entries(runs).map(([id, artifacts]): EvidenceRun => {
    const transcript = put(repo, `.aletha/evidence/1/${id}.txt`, "");
    return {
      id,
      claim: `claim <b>${id}</b>`,
      command: "node media/demo.mjs",
      expectExit: 0,
      exitCode: 0,
      transcript,
      sourceHash: "a".repeat(64),
      ...(artifacts === null ? {} : { artifacts }),
    };
  });
  put(repo, BUNDLE, serializeEvidenceBundle(1, entries));
}

const shot = (name: string): EvidenceArtifact => ({ kind: "screenshot", path: `${DIR}/${name}` });
const video = (name: string): EvidenceArtifact => ({ kind: "video", path: `${DIR}/${name}` });
const trace = (name: string): EvidenceArtifact => ({ kind: "trace", path: `${DIR}/${name}` });

/** A repo whose P1 registered a screenshot, a video with chapters and a trace; P2 none. */
function mediaRepo(): string {
  const repo = tempRepo();
  put(repo, `${DIR}/home.png`, PNG);
  put(repo, `${DIR}/walk.webm`, WEBM);
  put(repo, `${DIR}/walk.chapters.json`, JSON.stringify(CHAPTERS));
  put(repo, `${DIR}/flow.zip`, ZIP);
  seed(repo, { P1: [shot("home.png"), video("walk.webm"), trace("flow.zip")], P2: null });
  return repo;
}

function page(repo: string, ...args: string[]) {
  const result = runCli(["evidence", "page", ...args], { cwd: repo, env: ENV });
  return { code: result.status, out: result.stdout + result.stderr };
}

/** Runs `evidence page` over a page left by an earlier build; asserts exit 1, one line, no page. */
function expectRefusal(repo: string): string {
  put(repo, PAGE, "earlier page");
  const { code, out } = page(repo);
  expect(code).toBe(1);
  expect(out).toMatch(/^evidence page: [^\n]+; [^\n]+\n$/);
  expect(existsSync(join(repo, PAGE))).toBe(false);
  return out;
}

describe("evidence page: building", () => {
  it("writes the page of the registered media and prints its path; the same input, the same bytes", () => {
    const repo = mediaRepo();
    expect(page(repo)).toEqual({ code: 0, out: `page: ${PAGE}\n` });
    const html = readFileSync(join(repo, PAGE), "utf8");
    expect(html).toContain(`<img src="data:image/png;base64,${PNG.toString("base64")}"`);
    expect(html).toContain(`src="data:video/webm;base64,${WEBM.toString("base64")}"`);
    expect(html).toContain(`download="P1-flow.zip"`);
    expect(html).toContain("<code>~0:00</code> open the page</li><li><code>~0:01</code> submit");
    expect(html).toContain("claim &lt;b&gt;P1&lt;/b&gt;");
    expect(html).toContain("Runs without media: P2;");
    expect(html).not.toContain("<script");
    expect(page(repo).code).toBe(0);
    expect(readFileSync(join(repo, PAGE), "utf8")).toBe(html);
  });

  it("prints page: none and removes an earlier page when no run registered artifacts", () => {
    const repo = tempRepo();
    seed(repo, { P1: null, P2: [] });
    put(repo, PAGE, "earlier page");
    expect(page(repo)).toEqual({ code: 0, out: "page: none (no run registered artifacts)\n" });
    expect(existsSync(join(repo, PAGE))).toBe(false);
  });

  it("takes no argument", () => {
    const { code, out } = page(mediaRepo(), "P1");
    expect(code).toBe(1);
    expect(out).toContain("too many arguments for 'page'");
  });
});

describe("evidence page: refusals write no page and remove an earlier one", () => {
  it("refuses off a ticket branch", () => {
    const repo = tempRepo("feature");
    seed(repo, { P1: [shot("home.png")] });
    const { code, out } = page(repo);
    expect({ code, out }).toEqual({
      code: 1,
      out: "evidence page: not on a ticket branch (agent/<N>-…); start the ticket first: node tools/ticket.mjs start <N>\n",
    });
    expect(existsSync(join(repo, PAGE))).toBe(false);
  });

  it("refuses an invalid bundle", () => {
    const repo = mediaRepo();
    put(repo, PAGE, "earlier page");
    put(repo, BUNDLE, '{"schema":1}');
    const { code, out } = page(repo);
    expect(code).toBe(1);
    expect(out).toContain("evidence page: the evidence bundle is invalid:");
    expect(existsSync(join(repo, PAGE))).toBe(false);
  });

  it("refuses a missing file, naming run, path and the re-run", () => {
    const repo = mediaRepo();
    rmSync(join(repo, DIR, "flow.zip"));
    expect(expectRefusal(repo)).toBe(
      `evidence page: P1 trace ${DIR}/flow.zip does not exist; re-run the proof (node tools/evidence.mjs rerun), which must write the same path, then build the page again\n`,
    );
  });

  it("refuses a directory", () => {
    const repo = mediaRepo();
    rmSync(join(repo, DIR, "flow.zip"));
    mkdirSync(join(repo, DIR, "flow.zip"));
    expect(expectRefusal(repo)).toContain(`P1 trace ${DIR}/flow.zip is not a regular file`);
  });

  it("refuses a symbolic link", () => {
    const repo = mediaRepo();
    rmSync(join(repo, DIR, "home.png"));
    put(repo, `${DIR}/real.png`, PNG);
    symlinkSync("real.png", join(repo, DIR, "home.png"));
    expect(expectRefusal(repo)).toContain(`P1 screenshot ${DIR}/home.png is a symbolic link`);
  });

  it("refuses a path that leaves the repository through a symlinked directory", () => {
    const repo = tempRepo();
    mkdirSync(join(repo, DIR), { recursive: true });
    const outside = tempDir();
    writeFileSync(join(outside, "home.png"), PNG);
    symlinkSync(outside, join(repo, DIR, "linked"));
    seed(repo, { P1: [shot("linked/home.png")] });
    expect(expectRefusal(repo)).toContain(
      `P1 screenshot ${DIR}/linked/home.png resolves outside the repository`,
    );
  });

  it("refuses a stored path inside the evidence folder", () => {
    const repo = tempRepo();
    const path = put(repo, ".aletha/evidence/2/home.png", PNG);
    seed(repo, { P1: [{ kind: "screenshot", path }] });
    expect(expectRefusal(repo)).toBe(
      `evidence page: P1 screenshot ${path} resolves inside the evidence folder .aletha/evidence/, which holds only the record and its transcripts; let the proof write the file under .aletha/.cache/drive/ (the aletha drive web default) or another folder, then register it again (aletha evidence artifacts <P-id>)\n`,
    );
  });

  it("refuses a file over 25 MiB (sparse) with its size and the limit", () => {
    const repo = mediaRepo();
    truncateSync(join(repo, DIR, "walk.webm"), 25 * MIB + 1);
    expect(expectRefusal(repo)).toContain(
      `P1 video ${DIR}/walk.webm is 25.0 MiB (26214401 bytes), over the limit of 25 MiB (26214400 bytes) per file`,
    );
  });

  it("refuses files over 50 MiB together (sparse), before reading them", () => {
    const repo = tempRepo();
    for (const name of ["a.png", "b.png", "c.png"]) {
      put(repo, `${DIR}/${name}`, PNG);
      truncateSync(join(repo, DIR, name), 20 * MIB);
    }
    seed(repo, { P1: [shot("a.png"), shot("b.png")], P2: [shot("c.png")] });
    expect(expectRefusal(repo)).toContain(
      "the embedded files total 60.0 MiB (62914560 bytes), over the limit of 50 MiB (52428800 bytes) per page (raw bytes before base64;",
    );
  });

  it("refuses a file whose first bytes are not those of its kind", () => {
    const repo = mediaRepo();
    put(repo, `${DIR}/home.png`, WEBM);
    expect(expectRefusal(repo)).toContain(`P1 screenshot ${DIR}/home.png is not a PNG file`);
  });

  it("refuses a path registered twice", () => {
    const repo = mediaRepo();
    seed(repo, { P1: [shot("home.png")], P2: [shot("home.png")] });
    expect(expectRefusal(repo)).toContain(`P2 screenshot ${DIR}/home.png is registered by P1 too`);
  });

  it.each([
    ["missing", null, "does not exist"],
    ["invalid", '{"schema":1,"video":"walk.webm"}', "is invalid (chapters: "],
    ["foreign", JSON.stringify({ ...CHAPTERS, video: "other.webm" }), "names video other.webm"],
  ])("refuses a video whose chapter file is %s", (_, chapters, cause) => {
    const repo = mediaRepo();
    rmSync(join(repo, DIR, "walk.chapters.json"));
    if (chapters !== null) put(repo, `${DIR}/walk.chapters.json`, chapters);
    expect(expectRefusal(repo)).toContain(
      `P1 video ${DIR}/walk.webm: its chapter file ${DIR}/walk.chapters.json ${cause}`,
    );
  });
});
