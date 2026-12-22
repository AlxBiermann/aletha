import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const FEATURES = ".agents/skills/verify-demo/features";
const MAP = `${FEATURES}/greet.md`;
const RECORD = `${FEATURES}/greet.run.json`;

const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-stale-")));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, args: readonly string[], date = "2026-12-01T09:00:00Z"): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Writes `files` (null: deletes the file), commits all at `date` and returns the full SHA. */
function commit(dir: string, date: string, files: Record<string, string | null>): string {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(join(dir, path));
      continue;
    }
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", `change ${Object.keys(files).join(", ")}`], date);
  return git(dir, ["rev-parse", "HEAD"]);
}

interface MapFields {
  readonly covers?: string;
  readonly verified?: string;
  readonly status?: string;
  readonly gotcha?: string;
}

function mapText({ covers = "src/greet/**", ...fields }: MapFields = {}): string {
  const { verified = "2026-12-01", status = "verified", gotcha = "None." } = fields;
  return [
    "---",
    `covers:\n  - "${covers}"\nlast_verified: ${verified}\nstatus: ${status}`,
    "---",
    "\n# greet",
    "\n## Sub-features\n\nGreets.",
    "\n## How to get to it (user POV)\n\nOpen it.",
    "\n## Driving it with the CLI harness\n\nRun it.",
    `\n## Gotchas\n\n${gotcha}\n`,
  ].join("\n");
}

function repo(): string {
  const dir = tempDir();
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  return dir;
}

function stale(cwd: string, ...args: string[]) {
  const result = runCli(["map", "stale", ...args], { cwd, env: ENV });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

interface Document {
  readonly schema: number;
  readonly at: { sha: string; date: string };
  readonly stale: {
    file: string;
    verified: { sha: string };
    days: number;
    commits: { sha: string }[];
    files: string[];
  }[];
  readonly gone: { file: string; covers: string[] }[];
  readonly unverified: { file: string; status: string }[];
  readonly fresh: string[];
}

/** The JSON of a run that must succeed. */
function judged(cwd: string, ...args: string[]): Document {
  const { code, out, err } = stale(cwd, "--format", "json", ...args);
  expect([code, err]).toEqual([0, ""]);
  return JSON.parse(out) as Document;
}

/** `[file, verifying commit, commits, files]` of each stale map. */
const summary = ({ stale: maps }: Document) =>
  maps.map(({ file, verified, commits, files }) => [
    file,
    verified.sha,
    commits.map(({ sha }) => sha),
    files,
  ]);

const DAY = "2026-12-01";

describe("aletha map stale", () => {
  it("names a covered file changed after the verifying commit, also on the same day, and no earlier change", () => {
    const dir = repo();
    commit(dir, `${DAY}T08:00:00Z`, { "src/greet/a.js": "0\n", "src/greet/b.js": "0\n" });
    commit(dir, `${DAY}T09:00:00Z`, { "src/greet/a.js": "1\n" });
    const verified = commit(dir, `${DAY}T10:00:00Z`, {
      [MAP]: mapText(),
      "src/greet/b.js": "with the map\n",
    });
    expect(judged(dir)).toMatchObject({ schema: 1, stale: [], fresh: [MAP] });
    commit(dir, `${DAY}T11:00:00Z`, { "src/other.js": "1\n" });
    expect(judged(dir).stale).toEqual([]);
    const first = commit(dir, `${DAY}T12:00:00Z`, { "src/greet/a.js": "2\n" });
    expect(summary(judged(dir))).toEqual([[MAP, verified, [first], ["src/greet/a.js"]]]);
    const second = commit(dir, "2026-12-04T00:00:00Z", {
      "src/greet/b.js": null,
      "src/greet/c.js": "new\n",
    });
    const files = ["src/greet/a.js", "src/greet/b.js", "src/greet/c.js"];
    expect(summary(judged(dir))).toEqual([[MAP, verified, [first, second], files]]);
    expect(stale(dir)).toEqual({
      code: 0,
      err: "",
      out: [
        `map stale: 1 of 1 verified map stale at ${second.slice(0, 12)} 2026-12-04`,
        `${MAP}: 3 covered files changed in 2 commits in the 3 days since ${verified.slice(0, 12)} ${DAY}`,
        `  ${first.slice(0, 12)} ${DAY} change src/greet/a.js`,
        `  ${second.slice(0, 12)} 2026-12-04 change src/greet/b.js, src/greet/c.js`,
        ...files.map((file) => `    ${file}`),
        "fix: drive each stale feature again, correct its map and set `last_verified`",
        "",
      ].join("\n"),
    });
    expect(judged(dir, "--ref", first).stale[0]?.commits).toHaveLength(1);
  });

  it("starts again at a changed `last_verified` or run record, not at another edit of the map", () => {
    const dir = repo();
    const root = commit(dir, `${DAY}T08:00:00Z`, { [MAP]: mapText(), "src/greet/a.js": "0\n" });
    const change = commit(dir, `${DAY}T09:00:00Z`, { "src/greet/a.js": "1\n" });
    commit(dir, `${DAY}T10:00:00Z`, { [MAP]: mapText({ gotcha: "A typo." }) });
    expect(summary(judged(dir))).toEqual([[MAP, root, [change], ["src/greet/a.js"]]]);
    commit(dir, `${DAY}T11:00:00Z`, { [RECORD]: "{}\n" });
    expect(judged(dir).stale).toEqual([]);
    commit(dir, "2026-12-02T09:00:00Z", { "src/greet/a.js": "2\n" });
    expect(judged(dir).stale).toHaveLength(1);
    commit(dir, "2026-12-02T10:00:00Z", { [MAP]: mapText({ verified: "2026-12-02" }) });
    expect(judged(dir)).toMatchObject({ stale: [], fresh: [MAP] });
  });

  it("is not verified by a date that comes back or goes back", () => {
    const dir = repo();
    const old = commit(dir, `${DAY}T07:00:00Z`, {
      [MAP]: mapText({ verified: "2026-11-30" }),
      "src/greet/a.js": "0\n",
    });
    const verified = commit(dir, `${DAY}T08:00:00Z`, { [MAP]: mapText() });
    expect(old).not.toBe(verified);
    const change = commit(dir, `${DAY}T09:00:00Z`, { "src/greet/a.js": "1\n" });
    const expected = [[MAP, verified, [change], ["src/greet/a.js"]]];
    commit(dir, `${DAY}T10:00:00Z`, { [MAP]: null });
    commit(dir, `${DAY}T11:00:00Z`, { [MAP]: mapText() });
    expect(summary(judged(dir))).toEqual(expected);
    commit(dir, `${DAY}T12:00:00Z`, { [MAP]: mapText().replace("last_verified", "last_verifed") });
    commit(dir, `${DAY}T13:00:00Z`, { [MAP]: mapText() });
    expect(summary(judged(dir))).toEqual(expected);
    commit(dir, `${DAY}T14:00:00Z`, { [MAP]: mapText({ verified: "2026-11-30" }) });
    expect(summary(judged(dir))).toEqual(expected);
  });

  it("does not count the map and its own record when `covers` match them", () => {
    const dir = repo();
    commit(dir, `${DAY}T08:00:00Z`, { [MAP]: mapText({ covers: "**/*" }), "a.js": "0\n" });
    commit(dir, `${DAY}T09:00:00Z`, { [MAP]: mapText({ covers: "**/*", gotcha: "New." }) });
    expect(judged(dir).fresh).toEqual([MAP]);
  });

  it("reads a root commit whose files `log.showRoot=false` hides", () => {
    const dir = repo();
    git(dir, ["config", "log.showRoot", "false"]);
    const root = commit(dir, `${DAY}T08:00:00Z`, { [MAP]: mapText(), "src/greet/a.js": "0\n" });
    commit(dir, `${DAY}T09:00:00Z`, { [MAP]: mapText({ gotcha: "Same date." }) });
    const change = commit(dir, `${DAY}T10:00:00Z`, { "src/greet/a.js": "1\n" });
    expect(summary(judged(dir))).toEqual([[MAP, root, [change], ["src/greet/a.js"]]]);
  });

  it("tells covers without a file and maps that claim nothing apart; most changed files first, then by name", () => {
    const dir = repo();
    const of = (name: string) => `${FEATURES}/${name}.md`;
    commit(dir, `${DAY}T08:00:00Z`, {
      [of("b-one")]: mapText({ covers: "src/one.js" }),
      [of("a-one")]: mapText({ covers: "src/one.js" }),
      [of("z-two")]: mapText({ covers: "src/*.js" }),
      [of("gone")]: mapText({ covers: "lib/**" }),
      [of("draft")]: mapText({ covers: "src/*.js", status: "draft" }),
      [of("marked")]: mapText({ covers: "src/*.js", status: "stale" }),
      [of("README")]: "no map\n",
      "src/one.js": "0\n",
      "src/two.js": "0\n",
      "lib/x.js": "0\n",
    });
    const files = { "src/one.js": "1\n", "src/two.js": "1\n", "lib/x.js": null };
    commit(dir, `${DAY}T09:00:00Z`, files);
    const found = judged(dir);
    expect(found.stale.map(({ file }) => file)).toEqual([of("z-two"), of("a-one"), of("b-one")]);
    expect(found.gone).toEqual([{ file: of("gone"), covers: ["lib/**"] }]);
    expect(found.unverified).toEqual([
      { file: of("draft"), status: "draft" },
      { file: of("marked"), status: "stale" },
    ]);
    const { code, out } = stale(dir);
    expect(code).toBe(0);
    expect(out).toMatch(/^map stale: 3 of 4 verified maps stale at /);
    expect(out).toContain(
      `${of("gone")}: its code is gone: no file matches its covers (lib/**)\n${of("draft")}: status draft, not judged\n`,
    );
  });

  it("reads the commit, never the working directory, and --root names the repository", () => {
    const dir = repo();
    commit(dir, `${DAY}T08:00:00Z`, { [MAP]: mapText(), "src/greet/a.js": "0\n" });
    writeFileSync(join(dir, MAP), "not a map\n");
    writeFileSync(join(dir, "src/greet/a.js"), "1\n");
    expect(judged(dir).fresh).toEqual([MAP]);
    expect(judged(tempDir(), "--root", dir).fresh).toEqual([MAP]);
  });

  it("refuses an invalid map, naming each finding, and judges nothing", () => {
    const dir = repo();
    commit(dir, `${DAY}T08:00:00Z`, {
      [MAP]: mapText({ status: "done" }),
      [`${FEATURES}/ok.md`]: mapText(),
      "src/greet/a.js": "0\n",
    });
    const { code, out, err } = stale(dir);
    expect([code, out]).toEqual([1, ""]);
    expect(err).toContain(`${MAP}:5 status: `);
    expect(err).toContain("map stale: 1 invalid map(s); nothing judged\n");
  });

  it("refuses an unknown ref, a shallow clone, a directory outside git and a --root that is none", () => {
    const dir = repo();
    commit(dir, `${DAY}T08:00:00Z`, { [MAP]: mapText(), "src/greet/a.js": "0\n" });
    commit(dir, `${DAY}T09:00:00Z`, { "src/greet/a.js": "1\n" });
    const clone = join(tempDir(), "clone");
    git(dir, ["clone", "-q", "--depth", "1", pathToFileURL(dir).href, clone]);
    const refusals: [string, string[], string][] = [
      [dir, ["--ref", "nope"], 'map stale: unknown ref "nope"'],
      [clone, [], "map stale: this repository is a shallow clone"],
      [tempDir(), [], "map stale: not inside a git repository"],
      [dir, ["--root", "missing"], "map stale: --root missing is not a directory"],
    ];
    for (const [cwd, args, line] of refusals) {
      const { code, out, err } = stale(cwd, ...args);
      expect([code, out]).toEqual([1, ""]);
      expect(err.startsWith(line), err).toBe(true);
    }
  });
});
