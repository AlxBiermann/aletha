import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { GithubFailure } from "./client.ts";
import { planSnapshotFetch, writeSnapshotFile } from "./snapshot-fetch.ts";
import type { SnapshotFetchOptions } from "./snapshot-fetch.ts";

const CALLER = { command: "probe fetch", userAgent: "aletha-probe", access: "needs probe access" };
const OUT = ".aletha/.cache/probe.json";
const NOW = () => new Date("2026-11-20T10:11:12.345Z");
const TOKEN = { GITHUB_TOKEN: "probe-token" };
const OK: SnapshotFetchOptions = {
  repo: "acme/widgets",
  since: "2026-11-01",
  out: "snap.json",
  apiUrl: "https://api.github.com",
};
/** `OK` without `--repo`: the `origin` remote names the repository. */
const NO_REPO: SnapshotFetchOptions = { since: OK.since, out: "snap.json", apiUrl: OK.apiUrl };

const temps: string[] = [];
beforeEach(() => {
  // No git setting of the caller steers the commands: a hook's GIT_DIR, a repository above tmp.
  vi.stubEnv("GIT_DIR", undefined);
  vi.stubEnv("GIT_WORK_TREE", undefined);
  vi.stubEnv("GIT_CEILING_DIRECTORIES", dirname(realpathSync(tmpdir())));
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-snapshot-fetch-")));
  temps.push(dir);
  return dir;
}

/** The lines of the `GithubFailure` that `run` throws; fails the test when it throws none. */
function refusal(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof GithubFailure) return error.lines;
    throw error;
  }
  throw new Error("expected a GithubFailure");
}

const plan = (options: SnapshotFetchOptions, cwd: string, env: Record<string, string> = TOKEN) =>
  planSnapshotFetch(CALLER, OUT, options, { cwd, env, now: NOW });

describe("planSnapshotFetch", () => {
  it("checks --since, --repo, --api-url, the token, then --out, each refusal naming the caller", () => {
    const dir = tempDir();
    const bad = { since: "2026-02-30", repo: "nope", apiUrl: "ftp://example.com" };
    expect(refusal(() => plan({ ...bad }, dir, {}))).toEqual([
      'probe fetch: --since "2026-02-30" is not a real YYYY-MM-DD date',
    ]);
    expect(refusal(() => plan({ ...bad, since: "2026-11-21" }, dir, {}))).toEqual([
      "probe fetch: --since 2026-11-21 is after today (UTC)",
    ]);
    expect(refusal(() => plan({ ...bad, since: "2026-11-01" }, dir, {}))).toEqual([
      'probe fetch: --repo "nope" is not <owner>/<name>',
    ]);
    const repo = { since: "2026-11-01", repo: "acme/widgets" };
    expect(refusal(() => plan({ ...repo, apiUrl: bad.apiUrl }, dir, {}))).toEqual([
      "probe fetch: --api-url must be an https URL, not ftp:",
    ]);
    const noToken = refusal(() => plan({ ...repo, apiUrl: OK.apiUrl }, dir, {}));
    expect(noToken[0]).toMatch(/^probe fetch: no token: set GITHUB_TOKEN or GH_TOKEN/);
    expect(refusal(() => plan({ ...repo, apiUrl: OK.apiUrl }, dir))).toEqual([
      "probe fetch: --out <file> is required outside a git repository",
    ]);
  });

  it("takes --repo from a GitHub origin and --out at the repository root", () => {
    const dir = tempDir();
    initScratchGit({ cwd: dir, env: process.env, quiet: true });
    const origin = "git@github.com:acme/gadgets.git";
    execFileSync("git", ["remote", "add", "origin", origin], { cwd: dir });
    mkdirSync(join(dir, "sub"));
    expect(plan({ since: OK.since, apiUrl: OK.apiUrl }, join(dir, "sub"))).toEqual({
      owner: "acme",
      name: "gadgets",
      since: "2026-11-01",
      fetchedAt: "2026-11-20T10:11:12Z",
      base: "https://api.github.com",
      token: "probe-token",
      out: { path: join(dir, OUT), shown: OUT },
    });
    expect(plan(OK, join(dir, "sub")).out).toEqual({
      path: join(dir, "sub/snap.json"),
      shown: "snap.json",
    });
  });

  it("refuses without --repo outside a repository with a GitHub origin", () => {
    const dir = tempDir();
    expect(refusal(() => plan(NO_REPO, dir))).toEqual([
      "probe fetch: --repo <owner/name> is required: there is no origin remote on GitHub here",
    ]);
  });

  it("refuses with the caller's name when git cannot start", () => {
    const dir = tempDir();
    vi.stubEnv("PATH", join(dir, "no-bin"));
    const lines = refusal(() => plan(NO_REPO, dir));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^probe fetch: cannot run git: .*ENOENT/);
  });
});

describe("writeSnapshotFile", () => {
  it("writes the text, making the directory, and leaves no temp file", () => {
    const dir = tempDir();
    const out = { path: join(dir, "a/b/snap.json"), shown: "a/b/snap.json" };
    writeSnapshotFile(CALLER, out, "one\n");
    writeSnapshotFile(CALLER, out, "two\n");
    expect(readFileSync(out.path, "utf8")).toBe("two\n");
    expect(readdirSync(join(dir, "a/b"))).toEqual(["snap.json"]);
  });

  it("refuses a write it cannot finish, naming the file, and leaves no temp file", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "snap.json"));
    writeFileSync(join(dir, "snap.json/keep"), "x");
    const out = { path: join(dir, "snap.json"), shown: "snap.json" };
    const lines = refusal(() => {
      writeSnapshotFile(CALLER, out, "text\n");
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^probe fetch: cannot write snap\.json: /);
    expect(readdirSync(dir)).toEqual(["snap.json"]);
    expect(readdirSync(join(dir, "snap.json"))).toEqual(["keep"]);
  });
});
