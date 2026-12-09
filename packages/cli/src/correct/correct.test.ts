import { spawnSync } from "node:child_process";
import {
  chmodSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  CorrectionError,
  EVIDENCE_ROOT,
  WORKAROUND_TAGS,
  newCorrections,
  parseCorrectionQueue,
} from "@aletha/core";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../testing/index.ts";
import { collectFromHistory } from "./correct.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const QUEUE = ".aletha/corrections.jsonl";
const [HACK, WORKAROUND, XXX, FIXME] = WORKAROUND_TAGS;

/**
 * The problems the gate row `corrections` (`aletha correct check`, #593) finds in the queue text
 * `queue`: one message per issue, none when the queue passes.
 */
function queueProblems(queue: string): string[] {
  try {
    parseCorrectionQueue(queue);
    return [];
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    return error.issues.map(({ line, message }) => `${String(line)}: ${message}`);
  }
}

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir (symlinks resolved, so git's `--show-toplevel` equals it). */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-correct-")));
  temps.push(dir);
  return dir;
}

/**
 * Environment for git and the CLI: no inherited `GIT_*` (a calling hook's GIT_DIR would point git
 * at this repo), no GitHub Actions variables, no user or system git config, a fixed identity, and
 * no repository discovery above the temp dirs.
 */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && key !== "GITHUB_ACTIONS" && key !== "GITHUB_HEAD_REF",
    ),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: dirname(realpathSync(tmpdir())),
  // Absolute and without local folders: the caller's ALETHA_HOME never decides the queue.
  ALETHA_HOME: join(tmpdir(), "aletha-correct-no-home"),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

/** Runs git in `cwd`, committer and author date `date` when given; returns trimmed stdout. */
function git(cwd: string, args: readonly string[], date?: string): string {
  const env =
    date === undefined ? ENV : { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/**
 * Repos built once per file by key, with what their builder returned: a test gets a private
 * clone (`fromTemplate`) instead of running the builder's git commands again.
 */
const templates = new Map<string, { dir: string; value: unknown }>();
afterAll(() => {
  for (const { dir } of templates.values()) rmSync(dir, { recursive: true, force: true });
});

/**
 * Copies the template `key` into the empty dir `dir` and returns its builder's value; on first
 * use `build(template)` makes the template in a fresh dir.
 */
function fromTemplate<T>(key: string, dir: string, build: (template: string) => T): T {
  let template = templates.get(key);
  if (template === undefined) {
    const made = realpathSync(mkdtempSync(join(tmpdir(), "aletha-correct-template-")));
    template = { dir: made, value: build(made) };
    templates.set(key, template);
  }
  cpSync(template.dir, dir, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    preserveTimestamps: true,
  });
  // The copy's files have new inodes: one refresh, or git takes every tracked file as changed.
  if (existsSync(join(dir, ".git", "index"))) git(dir, ["update-index", "-q", "--refresh"]);
  return structuredClone(template.value) as T;
}

/** A temp git repo on `branch` with auto-maintenance off, built in `dir`. */
function initRepo(dir: string, branch = "main"): void {
  fromTemplate(`repo:${branch}`, dir, (template) => {
    git(template, ["init", "-q", "-b", branch]);
    git(template, ["config", "gc.auto", "0"]);
    git(template, ["config", "maintenance.auto", "false"]);
  });
}

/** A temp git repo on `branch` with auto-maintenance off. */
function tempRepo(branch = "main"): string {
  const dir = tempDir();
  initRepo(dir, branch);
  return dir;
}

/** A temp repo cloned from the template `key`, which `build(dir)` makes in a fresh repo. */
function templateRepo<T>(key: string, build: (dir: string) => T): { dir: string; value: T } {
  const dir = tempDir();
  const value = fromTemplate(key, dir, (template) => {
    initRepo(template);
    return build(template);
  });
  return { dir, value };
}

/** Writes `files` (path → content) in `dir`, commits them all at `date`, returns the SHA. */
function commit(dir: string, message: string, date: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", message], date);
  return git(dir, ["rev-parse", "HEAD"]);
}

/** Reverts `sha` with git's own message at `date`, returns the revert's SHA. */
function revert(dir: string, sha: string, date: string): string {
  git(dir, ["revert", "--no-edit", sha], date);
  return git(dir, ["rev-parse", "HEAD"]);
}

function aletha(cwd: string, ...args: string[]) {
  const result = runCli(["correct", ...args], { cwd, env: ENV });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const read = (path: string) => readFileSync(path, "utf8");
const lines = (text: string) => text.split("\n").filter((line) => line !== "");
const entries = (path: string) =>
  lines(read(path)).map(
    (line) =>
      JSON.parse(line) as { date: string; class: string; source: string; note: string; rule: null },
  );

function entry(cls: string, source: string, rule: string | null = null): string {
  return JSON.stringify({ date: "2026-11-01", class: cls, source, note: "n", rule });
}

/** Today in the local time zone, as `correct add` writes it. */
function localToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Runs `correct add`; returns its result and the date it must have written: today as sampled
 * before or after the run, so a run across local midnight passes too.
 */
function add(cwd: string, ...args: string[]) {
  const before = localToday();
  const result = aletha(cwd, "add", ...args);
  const after = localToday();
  return { result, date: result.stdout.includes(`(${after})`) ? after : before };
}

const SOURCE = "https://github.com/AlxBiermann/aletha/issues/1";

describe("aletha correct add", () => {
  it("P1: appends a line the gate accepts, after the existing ones, with today's date and rule null", () => {
    const dir = tempDir();
    const existing = entry("missing-evidence", "https://github.com/o/r/pull/1");
    // No final newline: add must not glue its line onto the last one.
    writeFileSync(join(dir, "queue.jsonl"), existing);
    const args = ["--file", "queue.jsonl", "--class", "probe-class", "--source", SOURCE];
    const { result, date } = add(dir, ...args, "--note", "probe");
    expect(result).toEqual({
      code: 0,
      stdout: `correct add: appended probe-class (${date}) to queue.jsonl\n`,
      stderr: "",
    });
    const added = JSON.stringify({
      date,
      class: "probe-class",
      source: SOURCE,
      note: "probe",
      rule: null,
    });
    const queue = read(join(dir, "queue.jsonl"));
    expect(queue).toBe(`${existing}\n${added}\n`);
    expect(queueProblems(queue)).toEqual([]);
  });

  it("P1: creates a missing queue and its directory", () => {
    const dir = tempDir();
    const result = aletha(dir, "add", "--file", "a/b/q.jsonl", "--class", "x", "--source", "s");
    expect(result.code).toBe(1); // --note is required
    expect(existsSync(join(dir, "a"))).toBe(false);
    const ok = aletha(
      dir,
      "add",
      "--file",
      "a/b/q.jsonl",
      "--class",
      "x",
      "--source",
      "s",
      "--note",
      "n",
    );
    expect(ok.code).toBe(0);
    const queue = read(join(dir, "a/b/q.jsonl"));
    expect(lines(queue)).toHaveLength(1);
    expect(queueProblems(queue)).toEqual([]);
  });

  it("P1: without --file writes .aletha/corrections.jsonl at the repo root, also from a subdirectory", () => {
    const repo = tempRepo();
    mkdirSync(join(repo, "src/deep"), { recursive: true });
    const { result, date } = add(
      join(repo, "src/deep"),
      "--class",
      "x",
      "--source",
      "s",
      "--note",
      "n",
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`correct add: appended x (${date}) to ${QUEUE}\n`);
    expect(entries(join(repo, QUEUE))).toEqual([
      { date, class: "x", source: "s", note: "n", rule: null },
    ]);
  });

  it("P1: accepts the reserved classes unclassified and dismissed", () => {
    const dir = tempDir();
    for (const cls of ["unclassified", "dismissed"]) {
      const args = ["--file", "q.jsonl", "--class", cls, "--source", `${SOURCE}#${cls}`];
      const { result, date } = add(dir, ...args, "--note", "n");
      expect(result.stdout).toBe(`correct add: appended ${cls} (${date}) to q.jsonl\n`);
    }
    const queue = read(join(dir, "q.jsonl"));
    expect(entries(join(dir, "q.jsonl")).map((e) => e.class)).toEqual([
      "unclassified",
      "dismissed",
    ]);
    expect(queueProblems(queue)).toEqual([]);
  });

  it("P1: writes through a symlinked queue to its target, keeping the target's mode, no temp file left", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "real.jsonl"), `${entry("flaky-test", SOURCE)}\n`);
    chmodSync(join(dir, "real.jsonl"), 0o640);
    symlinkSync("real.jsonl", join(dir, "q.jsonl"));
    const { result } = add(
      dir,
      "--file",
      "q.jsonl",
      "--class",
      "x",
      "--source",
      "s",
      "--note",
      "n",
    );
    expect(result.code).toBe(0);
    expect(lstatSync(join(dir, "q.jsonl")).isSymbolicLink()).toBe(true);
    expect(lines(read(join(dir, "real.jsonl")))).toHaveLength(2);
    expect(statSync(join(dir, "real.jsonl")).mode & 0o777).toBe(0o640);
    expect(readdirSync(dir).sort()).toEqual(["q.jsonl", "real.jsonl"]);
  });

  it("P1: refuses an identical entry: exit 1, names the existing line, the queue stays byte for byte", () => {
    const dir = tempDir();
    const queue = join(dir, "q.jsonl");
    writeFileSync(queue, `${entry("flaky-test", SOURCE)}\n`);
    const args = ["--file", "q.jsonl", "--class", "x", "--source", "s", "--note", "n"];
    const first = add(dir, ...args);
    expect(first.result.code).toBe(0);
    // CRLF line ends: the validators read the line as the same one, so `add` must too.
    writeFileSync(queue, read(queue).replaceAll("\n", "\r\n"));
    const before = readFileSync(queue);
    const second = aletha(dir, "add", ...args);
    // Local midnight between the runs: the second entry has another date, so it is appended.
    if (localToday() !== first.date) {
      expect(second.code).toBe(0);
      return;
    }
    expect(second).toEqual({
      code: 1,
      stdout: "",
      stderr: "correct add: line 2 of q.jsonl is already this entry; nothing written\n",
    });
    expect(readFileSync(queue).equals(before)).toBe(true);
    expect(readdirSync(dir)).toEqual(["q.jsonl"]);
    const check = aletha(dir, "check", "--file", "q.jsonl");
    expect(check).toEqual({ code: 0, stdout: "corrections ok: 2 line(s)\n", stderr: "" });
  });
});

describe("aletha correct collect: reverts", () => {
  /** base and change in 2020, their revert in 2020; change and its revert in 2026. */
  function revertRepo() {
    const { dir: repo, value } = templateRepo("reverts", (dir) => {
      commit(dir, "base", "2020-01-01T10:00:00Z", { "src/app.js": "a\n" });
      const old = commit(dir, "old change", "2020-01-02T10:00:00Z", { "src/app.js": "a\nb\n" });
      const oldRevert = revert(dir, old, "2020-01-03T10:00:00Z");
      const change = commit(dir, "feat: change", "2026-11-01T10:00:00Z", {
        "src/app.js": "a\nc\n",
      });
      const newRevert = revert(dir, change, "2026-11-02T10:00:00Z");
      return { oldRevert, newRevert };
    });
    return { repo, ...value };
  }

  it("P2: adds exactly one entry for the revert since the date, and none on a second run", () => {
    const { repo, oldRevert, newRevert } = revertRepo();
    const first = aletha(repo, "collect", "--since", "2026-01-01");
    expect(first).toEqual({
      code: 0,
      stdout: [
        `+ unclassified ${newRevert}`,
        `correct collect: 1 entry added to ${QUEUE} (1 revert, 0 workaround comment, 0 review finding), 0 already queued; main since 2026-01-01`,
        "",
      ].join("\n"),
      stderr: "",
    });
    const queue = read(join(repo, QUEUE));
    expect(entries(join(repo, QUEUE))).toEqual([
      {
        date: "2026-11-02",
        class: "unclassified",
        source: newRevert,
        note: 'revert: Revert "feat: change"',
        rule: null,
      },
    ]);
    expect(queue).not.toContain(oldRevert);
    expect(queueProblems(queue)).toEqual([]);

    const second = aletha(repo, "collect", "--since", "2026-01-01");
    expect(second.code).toBe(0);
    expect(second.stdout).toBe(
      `correct collect: 0 entries added to ${QUEUE} (0 revert, 0 workaround comment, 0 review finding), 1 already queued; main since 2026-01-01\n`,
    );
    expect(read(join(repo, QUEUE))).toBe(queue);
  });

  it("P2: skips a source already queued under any class: one from before unclassified, a dismissed one", () => {
    const { repo, newRevert } = revertRepo();
    const legacy = JSON.stringify({
      date: "2026-11-02",
      class: "revert",
      source: newRevert,
      note: 'Revert "feat: change"',
      rule: null,
    });
    const dismissed = JSON.stringify({
      date: "2026-11-02",
      class: "dismissed",
      source: newRevert,
      note: "A planned rollback of the change, not a mistake.",
      rule: null,
    });
    for (const line of [legacy, dismissed]) {
      writeFileSync(join(repo, "q.jsonl"), `${line}\n`);
      expect(aletha(repo, "collect", "--since", "2026-01-01", "--file", "q.jsonl").stdout).toBe(
        `correct collect: 0 entries added to q.jsonl (0 revert, 0 workaround comment, 0 review finding), 1 already queued; main since 2026-01-01\n`,
      );
      expect(read(join(repo, "q.jsonl"))).toBe(`${line}\n`);
    }
  });

  it("P2: recognises a revert by its subject alone and by its body alone", () => {
    const repo = tempRepo();
    commit(repo, "base", "2026-11-01T10:00:00Z", { "a.txt": "a\n" });
    const bySubject = commit(repo, 'Revert "feat: x (#12)" (#13)', "2026-11-02T10:00:00Z", {});
    const byBody = commit(
      repo,
      "undo the cache\n\nThis reverts commit 0123456789abcdef0123456789abcdef01234567.",
      "2026-11-03T10:00:00Z",
      {},
    );
    commit(repo, 'docs: how to Revert "x"', "2026-11-04T10:00:00Z", {});
    expect(aletha(repo, "collect", "--since", "2026-11-01").code).toBe(0);
    expect(entries(join(repo, QUEUE)).map((e) => [e.source, e.note])).toEqual([
      [bySubject, 'revert: Revert "feat: x (#12)" (#13)'],
      [byBody, "revert: undo the cache"],
    ]);
  });

  it("P2: the cut is each commit's own committer date", () => {
    const repo = tempRepo();
    commit(repo, "base", "2025-12-01T10:00:00Z", { "a.txt": "a\n" });
    // 2026-01-01 in UTC+14, i.e. 2025-12-31 in UTC: on the date.
    const early = commit(repo, 'Revert "a"', "2026-01-01T00:30:00+14:00", {});
    // 2025-12-31 in UTC−12, i.e. 2026-01-01 in UTC: before the date.
    commit(repo, 'Revert "b"', "2025-12-31T23:30:00-12:00", {});
    expect(aletha(repo, "collect", "--since", "2026-01-01").code).toBe(0);
    expect(entries(join(repo, QUEUE)).map((e) => [e.source, e.date])).toEqual([
      [early, "2026-01-01"],
    ]);
  });

  it("P2: collects past a child with an older committer date and from a date before 1973", () => {
    const repo = tempRepo();
    commit(repo, "base", "2020-01-01T10:00:00Z", { "a.txt": "a\n" });
    const reverted = commit(repo, 'Revert "x"', "2020-06-01T10:00:00Z", {});
    // Clock skew: the newest commit is dated before the revert and before --since.
    commit(repo, "skewed", "2019-01-01T10:00:00Z", { "a.txt": "b\n" });
    for (const [since, file] of [
      ["2020-01-01", "skew.jsonl"],
      ["1970-01-01", "all.jsonl"],
    ] as const) {
      expect(aletha(repo, "collect", "--since", since, "--file", file).code).toBe(0);
      expect(
        entries(join(repo, file)).map((e) => e.source),
        since,
      ).toEqual([reverted]);
    }
  });
});

describe("aletha correct report", () => {
  it("P3: lists the class with two unenforced entries, not enforced, mixed, or single classes", () => {
    const dir = tempDir();
    const queue = [
      entry("a", "s1"),
      entry("b", "s2", "gate:lint"),
      entry("c", "s3"),
      entry("a", "s4"),
      entry("b", "s5", "gate:test"),
      entry("c", "s6", "gate:lint"),
      entry("d", "s7"),
    ];
    writeFileSync(join(dir, "q.jsonl"), `${queue.join("\n")}\n`);
    expect(aletha(dir, "report", "--file", "q.jsonl")).toEqual({
      code: 0,
      stdout: "a 2\n",
      stderr: "",
    });
  });

  it("P3: lists most entries first, then by name; prints nothing without such a class", () => {
    const dir = tempDir();
    const queue = ["z", "z", "z", "b", "b", "a", "a"].map((cls, i) => entry(cls, `s${String(i)}`));
    writeFileSync(join(dir, "q.jsonl"), `${queue.join("\n")}\n`);
    expect(aletha(dir, "report", "--file", "q.jsonl")).toEqual({
      code: 0,
      stdout: "z 3\na 2\nb 2\n",
      stderr: "",
    });
    writeFileSync(join(dir, "single.jsonl"), `${entry("a", "s")}\n`);
    expect(aletha(dir, "report", "--file", "single.jsonl")).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
    expect(aletha(dir, "report", "--file", "missing.jsonl")).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
  });

  it("P3: never lists unclassified or dismissed; counts the unclassified entries on a triage line", () => {
    const dir = tempDir();
    const reserved = ["unclassified", "unclassified", "unclassified", "dismissed", "dismissed"];
    const queue = [...reserved, "a", "a"].map((cls, i) => entry(cls, `s${String(i)}`));
    writeFileSync(join(dir, "q.jsonl"), `${queue.join("\n")}\n`);
    const guide = ".agents/skills/correct/references/triage.md";
    expect(aletha(dir, "report", "--file", "q.jsonl")).toEqual({
      code: 0,
      stdout: `a 2\ntriage: 3 entries are unclassified; give each a class or dismissed (${guide})\n`,
      stderr: "",
    });
    writeFileSync(join(dir, "one.jsonl"), `${entry("unclassified", "s")}\n`);
    expect(aletha(dir, "report", "--file", "one.jsonl").stdout).toBe(
      `triage: 1 entry is unclassified; give each a class or dismissed (${guide})\n`,
    );
    const dismissed = reserved.slice(3).map((cls, i) => entry(cls, `d${String(i)}`));
    writeFileSync(join(dir, "dismissed.jsonl"), `${dismissed.join("\n")}\n`);
    expect(aletha(dir, "report", "--file", "dismissed.jsonl").stdout).toBe("");
  });
});

describe("aletha correct collect: workaround comments", () => {
  /**
   * base (2020) holds a tagged line; the 2026 commit removes it and adds four tagged comment lines
   * (one trailing code) and a line that only mentions a tag; then a reverted unrelated change.
   */
  function commentRepo() {
    const { dir: repo, value } = templateRepo("comments", (dir) => {
      commit(dir, "base", "2020-01-01T10:00:00Z", {
        "src/app.js": `const a = 1;\n// ${FIXME}: old\n`,
        "docs/read me.md": "# Title\n",
      });
      const added = commit(dir, "feat: add workarounds", "2026-11-01T10:00:00Z", {
        "src/app.js": [
          "const a = 1;",
          `  run(); // ${HACK}: retry twice`,
          `/* ${WORKAROUND} for the old parser */`,
          `const label = "${XXX} is a mentioned word";`,
          "",
        ].join("\n"),
        "docs/read me.md": `# Title\n<!-- ${XXX}: rewrite -->\n`,
        "run.sh": `#!/bin/sh\n# ${FIXME} quote the path\n`,
      });
      const other = commit(dir, "feat: other", "2026-11-02T10:00:00Z", { "other.txt": "x\n" });
      const reverted = revert(dir, other, "2026-11-03T10:00:00Z");
      return { added, reverted };
    });
    return { repo, ...value };
  }

  it("P4: adds one entry per added tagged comment line, sources <sha>:<path>:<line>, and none on a second run", () => {
    const { repo, added, reverted } = commentRepo();
    const first = aletha(repo, "collect", "--since", "2026-01-01");
    expect(first.code).toBe(0);
    expect(first.stdout).toContain(
      `5 entries added to ${QUEUE} (1 revert, 4 workaround comment, 0 review finding), 0 already queued`,
    );
    // diff-tree orders files by path, lines by number; the removed and the mentioning line are absent.
    expect(entries(join(repo, QUEUE)).map((e) => [e.class, e.source, e.note])).toEqual([
      [
        "unclassified",
        `${added}:docs/read me.md:2`,
        `workaround comment: ${XXX} comment added in docs/read me.md:2: rewrite`,
      ],
      [
        "unclassified",
        `${added}:run.sh:2`,
        `workaround comment: ${FIXME} comment added in run.sh:2: quote the path`,
      ],
      [
        "unclassified",
        `${added}:src/app.js:2`,
        `workaround comment: ${HACK} comment added in src/app.js:2: retry twice`,
      ],
      [
        "unclassified",
        `${added}:src/app.js:3`,
        `workaround comment: ${WORKAROUND} comment added in src/app.js:3: for the old parser`,
      ],
      ["unclassified", reverted, 'revert: Revert "feat: other"'],
    ]);
    const queue = read(join(repo, QUEUE));
    const second = aletha(repo, "collect", "--since", "2026-01-01");
    expect(second.stdout).toContain("0 entries added");
    expect(read(join(repo, QUEUE))).toBe(queue);
  });

  it("P4: with a GitHub origin the sources are commit and blob URLs", () => {
    const { repo, added, reverted } = commentRepo();
    git(repo, ["remote", "add", "origin", "git@github.com:acme/widgets.git"]);
    expect(aletha(repo, "collect", "--since", "2026-01-01", "--file", "gh.jsonl").code).toBe(0);
    const blob = `https://github.com/acme/widgets/blob/${added}`;
    expect(entries(join(repo, "gh.jsonl")).map((e) => e.source)).toEqual([
      `${blob}/docs/read%20me.md#L2`,
      `${blob}/run.sh#L2`,
      `${blob}/src/app.js#L2`,
      `${blob}/src/app.js#L3`,
      `https://github.com/acme/widgets/commit/${reverted}`,
    ]);
    expect(aletha(repo, "collect", "--since", "2026-01-01", "--file", "gh.jsonl").stdout).toContain(
      "0 entries added",
    );
  });

  it("P4: a committed queue and a moved file add nothing new", () => {
    const { repo } = commentRepo();
    expect(aletha(repo, "collect", "--since", "2026-01-01").stdout).toContain("5 entries added");
    expect(
      aletha(repo, "collect", "--since", "2026-01-01", "--file", "notes/q.jsonl").stdout,
    ).toContain("5 entries added");
    commit(repo, "chore: record corrections", "2026-11-04T10:00:00Z", {});
    git(repo, ["mv", "src/app.js", "src/main.js"]);
    commit(repo, "refactor: rename app", "2026-11-05T10:00:00Z", {});
    for (const file of [QUEUE, "notes/q.jsonl"]) {
      const before = read(join(repo, file));
      const again = aletha(repo, "collect", "--since", "2026-01-01", "--file", file);
      expect(again.stdout, file).toContain("0 entries added");
      expect(read(join(repo, file)), file).toBe(before);
    }
  });

  it("P4: lines of the queue being collected are never scanned, other files' lines are", () => {
    const repo = tempRepo();
    commit(repo, "base", "2026-11-01T10:00:00Z", { "src/app.js": "a\n" });
    // A note that quotes a tagged marker, as a hand-written entry may.
    const note = `x(); // ${HACK}: y`;
    for (const file of [QUEUE, "notes/q.jsonl"]) {
      const args = ["--file", file, "--class", "a", "--source", file, "--note", note];
      expect(aletha(repo, "add", ...args).code).toBe(0);
    }
    const queued = commit(repo, "chore: record corrections", "2026-11-04T10:00:00Z", {});
    const collect = (cwd: string, file: string) =>
      aletha(cwd, "collect", "--since", "2026-01-01", "--file", file).stdout;
    // The default queue skips its own lines, not those of notes/q.jsonl.
    expect(collect(repo, QUEUE)).toContain("1 entry added");
    expect(entries(join(repo, QUEUE)).at(-1)?.source).toBe(`${queued}:notes/q.jsonl:1`);
    // --file from a subdirectory skips that queue's lines; the default queue's are always skipped.
    expect(collect(join(repo, "src"), "../notes/q.jsonl")).toContain("0 entries added");
  });
});

describe("aletha correct collect: review record", () => {
  const RECORD = ".aletha/evidence/7/review.json";
  const review = (issue: number, findings: unknown[]) =>
    `${JSON.stringify(
      {
        schema: 1,
        issue,
        reviewer: "r",
        changedHash: "a".repeat(64),
        verdict: "approve",
        findings,
      },
      null,
      2,
    )}\n`;
  const major = {
    severity: "major",
    file: "src/a.ts",
    line: 4,
    summary: "The retry loop never ends.",
    resolution: "fixed",
  };
  const nit = { severity: "nit", file: "src/a.ts", line: null, summary: "typo" };
  const blocker = {
    severity: "blocker",
    file: "src/b.ts",
    line: null,
    summary: "Deletes the queue.\nRepro: run it twice.",
    resolution: "ticket:#9",
  };
  const unresolved = { severity: "major", file: "src/a.ts", line: 1, summary: "s" };
  const UNRESOLVED_PROBLEM =
    'findings.0.resolution: major finding has no resolution; it needs "fixed", "ticket:#<n>", or "wontfix: <reason>"';

  /** base (2020), then on 2026-11-22 a record with a major, a nit and a blocker, an unparsable one and a tagged transcript line. */
  function reviewRepo() {
    const { dir: repo, value: added } = templateRepo("review", (dir) => {
      commit(dir, "base", "2020-01-01T10:00:00Z", { "src/a.ts": "a\n" });
      return commit(dir, "feat: a (#7)", "2026-11-22T10:00:00Z", {
        [RECORD]: review(7, [major, nit, blocker]),
        ".aletha/evidence/8/review.json": review(8, [unresolved]),
        ".aletha/evidence/7/P1.txt": `x(); // ${HACK}: quoted in a transcript\n`,
      });
    });
    return { repo, added };
  }

  it("P3 review record: adds the blocker and major findings, skips an unparsable record naming it, nothing from evidence transcripts, and none on a second run", () => {
    const { repo, added } = reviewRepo();
    const skipped = `skipped .aletha/evidence/8/review.json at ${added.slice(0, 7)}: ${UNRESOLVED_PROBLEM}`;
    const first = aletha(repo, "collect", "--since", "2026-01-01");
    expect(first).toEqual({
      code: 0,
      stdout: [
        skipped,
        `+ unclassified ${added}:${RECORD}#finding-1`,
        `+ unclassified ${added}:${RECORD}#finding-3`,
        `correct collect: 2 entries added to ${QUEUE} (0 revert, 0 workaround comment, 2 review finding), 0 already queued; main since 2026-01-01`,
        "",
      ].join("\n"),
      stderr: "",
    });
    const queue = read(join(repo, QUEUE));
    expect(entries(join(repo, QUEUE))).toEqual([
      {
        date: "2026-11-22",
        class: "unclassified",
        source: `${added}:${RECORD}#finding-1`,
        note: "review finding: major, fixed on #7 at src/a.ts:4: The retry loop never ends.",
        rule: null,
      },
      {
        date: "2026-11-22",
        class: "unclassified",
        source: `${added}:${RECORD}#finding-3`,
        note: "review finding: blocker, ticket on #7 at src/b.ts: Deletes the queue. Repro: run it twice.",
        rule: null,
      },
    ]);
    expect(queueProblems(queue)).toEqual([]);
    const second = aletha(repo, "collect", "--since", "2026-01-01");
    expect(second.stdout).toBe(
      `${skipped}\ncorrect collect: 0 entries added to ${QUEUE} (0 revert, 0 workaround comment, 0 review finding), 2 already queued; main since 2026-01-01\n`,
    );
    expect(read(join(repo, QUEUE))).toBe(queue);
  });

  it("P3 review record: a record edited later is not read again, one added later is; --since cuts on the adding commit", () => {
    const { repo } = reviewRepo();
    expect(aletha(repo, "collect", "--since", "2026-01-01").code).toBe(0);
    commit(repo, "fix: review round 2", "2026-11-23T10:00:00Z", {
      [RECORD]: review(7, [{ ...major, summary: "Reworded." }, nit, blocker, major]),
      ".aletha/evidence/8/review.json": review(8, [{ ...unresolved, resolution: "fixed" }]),
    });
    const later = commit(repo, "feat: b (#9)", "2026-11-24T10:00:00Z", {
      ".aletha/evidence/9/review.json": review(9, [
        nit,
        { ...major, resolution: "wontfix: by design" },
      ]),
    });
    expect(aletha(repo, "collect", "--since", "2026-01-01").stdout).toContain(
      `+ unclassified ${later}:.aletha/evidence/9/review.json#finding-2\ncorrect collect: 1 entry added to ${QUEUE} (0 revert, 0 workaround comment, 1 review finding), 2 already queued;`,
    );
    expect(entries(join(repo, QUEUE)).at(-1)?.note).toBe(
      "review finding: major, wontfix on #9 at src/a.ts:4: The retry loop never ends.",
    );
    const since = aletha(repo, "collect", "--since", "2026-11-23", "--file", "later.jsonl");
    expect(since.stdout).toBe(
      [
        `+ unclassified ${later}:.aletha/evidence/9/review.json#finding-2`,
        `correct collect: 1 entry added to later.jsonl (0 revert, 0 workaround comment, 1 review finding), 0 already queued; main since 2026-11-23`,
        "",
      ].join("\n"),
    );
  });

  it("P3 review record: with a GitHub origin the sources are blob URLs of the record at the adding commit", () => {
    const { repo, added } = reviewRepo();
    git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    expect(aletha(repo, "collect", "--since", "2026-01-01", "--file", "gh.jsonl").code).toBe(0);
    const blob = `https://github.com/acme/widgets/blob/${added}/${RECORD}`;
    expect(entries(join(repo, "gh.jsonl")).map((e) => e.source)).toEqual([
      `${blob}#finding-1`,
      `${blob}#finding-3`,
    ]);
    expect(aletha(repo, "collect", "--since", "2026-01-01", "--file", "gh.jsonl").stdout).toContain(
      "0 entries added",
    );
  });
});

describe("aletha correct collect: former evidence root", () => {
  // A stand-in for a root the evidence lived under before it moved (`.aletha/evidence/` after #449).
  const FORMER = ".former/evidence/";
  const BOTH = [EVIDENCE_ROOT, FORMER];
  const SINCE = "2026-11-01";

  // `collectFromHistory` runs in this process: no inherited `GIT_*` or user config may steer its git.
  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
    }
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Ticket `issue`'s review record with one major finding and a transcript quoting a tag, under `root`. */
  function recordUnder(root: string, issue: number): Record<string, string> {
    const finding = { severity: "major", file: "a.ts", line: 1, summary: "s", resolution: "fixed" };
    const review = {
      schema: 1,
      issue,
      reviewer: "omp task/reviewer",
      changedHash: "c".repeat(64),
      verdict: "approve",
      findings: [finding],
    };
    return {
      [`${root}${String(issue)}/review.json`]: `${JSON.stringify(review, null, 2)}\n`,
      [`${root}${String(issue)}/P1.txt`]: `$ true\nx(); // ${HACK}: quoted code\n`,
    };
  }

  /** Two tickets' records under the former root, a commit that moves the root, one ticket after. */
  function movedHistory() {
    const { dir, value } = templateRepo("moved", (template) => {
      commit(template, "root", "2026-11-02T09:00:00Z", { "a.txt": "a\n" });
      const one = commit(template, "feat: a (#1)", "2026-11-03T09:00:00Z", recordUnder(FORMER, 1));
      const two = commit(template, "feat: b (#2)", "2026-11-04T09:00:00Z", recordUnder(FORMER, 2));
      const queuedBefore = collectFromHistory(template, SINCE, {
        github: null,
        skipPaths: new Set(),
        roots: [FORMER],
      }).entries;
      rmSync(join(template, ".former"), { recursive: true });
      const moved = { ...recordUnder(EVIDENCE_ROOT, 1), ...recordUnder(EVIDENCE_ROOT, 2) };
      const move = commit(
        template,
        "chore: move the evidence root (#3)",
        "2026-11-05T09:00:00Z",
        moved,
      );
      const four = commit(
        template,
        "feat: d (#4)",
        "2026-11-06T09:00:00Z",
        recordUnder(EVIDENCE_ROOT, 4),
      );
      return { one, two, move, four, queuedBefore };
    });
    return { dir, ...value };
  }

  it("former evidence root: a move queues nothing, findings stay with the commits that added them", () => {
    const { dir, one, two, four, queuedBefore } = movedHistory();
    const scope = { github: null, skipPaths: new Set<string>(), roots: BOTH };
    const after = collectFromHistory(dir, SINCE, scope);
    const sources = [
      `${one}:${FORMER}1/review.json#finding-1`,
      `${two}:${FORMER}2/review.json#finding-1`,
      `${four}:${EVIDENCE_ROOT}4/review.json#finding-1`,
    ];
    expect([after.entries.map((e) => e.source), after.skipped]).toEqual([sources, []]);
    // Collected before the move, then after it: only the new ticket's finding is new.
    expect(queuedBefore.map((e) => e.source)).toEqual(sources.slice(0, 2));
    expect(newCorrections(queuedBefore, after.entries, BOTH).map((e) => e.source)).toEqual([
      sources[2],
    ]);
    // A queue whose sources were rewritten to the current root takes nothing again either.
    const rewritten = queuedBefore.map((e) => ({
      ...e,
      source: e.source.replace(FORMER, EVIDENCE_ROOT),
    }));
    expect(newCorrections(rewritten, after.entries, BOTH).map((e) => e.source)).toEqual([
      sources[2],
    ]);
  });

  it("former evidence root: with only the current root, the move takes the findings and the quoted tag is queued", () => {
    const { dir, one, two, move, four } = movedHistory();
    const only = collectFromHistory(dir, SINCE, {
      github: null,
      skipPaths: new Set(),
      roots: [EVIDENCE_ROOT],
    });
    expect(only.entries.map((e) => e.source)).toEqual([
      `${one}:${FORMER}1/P1.txt:2`,
      `${two}:${FORMER}2/P1.txt:2`,
      `${move}:${EVIDENCE_ROOT}1/review.json#finding-1`,
      `${move}:${EVIDENCE_ROOT}2/review.json#finding-1`,
      `${four}:${EVIDENCE_ROOT}4/review.json#finding-1`,
    ]);
  });
});

describe("aletha correct: rejected input", () => {
  const invalidQueue = `${entry("a", "s1")}\n${JSON.stringify({ date: "2026-11-01", class: "Bad Class", source: "s", note: "n", rule: null })}\n`;

  it("P5: every command refuses an invalid existing line, naming line and key, and writes nothing", () => {
    const repo = tempRepo();
    commit(repo, 'Revert "x"', "2026-11-01T10:00:00Z", { "a.txt": "a\n" });
    writeFileSync(join(repo, "q.jsonl"), invalidQueue);
    const named = "q.jsonl:2: class: must be kebab-case (a-z, 0-9, -)";
    for (const args of [
      ["add", "--class", "x", "--source", "s", "--note", "n"],
      ["collect", "--since", "2026-01-01"],
      ["report"],
    ]) {
      const result = aletha(repo, ...args, "--file", "q.jsonl");
      expect(result.code, args[0]).toBe(1);
      expect(result.stdout, args[0]).toBe("");
      expect(result.stderr, args[0]).toContain("correct: q.jsonl is invalid; nothing written\n");
      expect(result.stderr, args[0]).toContain(`  ${named}\n`);
      expect(read(join(repo, "q.jsonl"))).toBe(invalidQueue);
    }
  });

  it("P5: add refuses a non-kebab-case class and a blank note, naming the key", () => {
    const dir = tempDir();
    const bad = aletha(
      dir,
      "add",
      "--file",
      "q.jsonl",
      "--class",
      "Bad_Class",
      "--source",
      "s",
      "--note",
      "n",
    );
    expect(bad).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "correct add: invalid entry; nothing written\n  class: must be kebab-case (a-z, 0-9, -)\n",
    });
    const blank = aletha(
      dir,
      "add",
      "--file",
      "q.jsonl",
      "--class",
      "a",
      "--source",
      "s",
      "--note",
      "  ",
    );
    expect(blank.code).toBe(1);
    expect(blank.stderr).toContain("  note: must be a non-empty string\n");
    expect(existsSync(join(dir, "q.jsonl"))).toBe(false);
  });

  // Root ignores directory permissions, so the write would succeed there.
  it.skipIf(process.getuid?.() === 0)(
    "P5: a queue that cannot be written is refused without a stack trace",
    () => {
      const dir = tempDir();
      mkdirSync(join(dir, "locked"), { mode: 0o555 });
      const args = ["--file", "locked/q.jsonl", "--class", "a", "--source", "s", "--note", "n"];
      const result = aletha(dir, "add", ...args);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/^correct: cannot write locked\/q\.jsonl: EACCES\b.*\n$/);
      expect(existsSync(join(dir, "locked/q.jsonl"))).toBe(false);
    },
  );

  it("P5: collect refuses a malformed or impossible date", () => {
    const repo = tempRepo();
    commit(repo, 'Revert "x"', "2026-11-01T10:00:00Z", { "a.txt": "a\n" });
    for (const since of ["2026-02-30", "yesterday", "2026-1-1"]) {
      const result = aletha(repo, "collect", "--since", since);
      expect(result.code, since).toBe(1);
      expect(result.stderr, since).toBe(
        `correct collect: --since must be a YYYY-MM-DD date, got ${JSON.stringify(since)}\n`,
      );
    }
    expect(existsSync(join(repo, QUEUE))).toBe(false);
  });

  it("P5: collect refuses a directory outside a git repository and a repository without main", () => {
    const outside = aletha(tempDir(), "collect", "--since", "2026-01-01");
    expect(outside.code).toBe(1);
    expect(outside.stderr).toBe(
      "correct: not inside a git repository; collect reads the history of a repository's main branch\n",
    );
    const trunk = tempRepo("trunk");
    commit(trunk, 'Revert "x"', "2026-11-01T10:00:00Z", { "a.txt": "a\n" });
    const noMain = aletha(trunk, "collect", "--since", "2026-01-01");
    expect(noMain).toEqual({
      code: 1,
      stdout: "",
      stderr: "correct collect: no branch main in this repository\n",
    });
    expect(existsSync(join(trunk, QUEUE))).toBe(false);
  });
});

describe("aletha correct collect --github", () => {
  const FIXTURE = join(REPO_ROOT, "fixtures/corrections/github");
  const SNAPSHOT = "snapshot.json";
  const POLICY = ".aletha/policy.json";
  const WIDGETS = "https://github.com/acme/widgets/pull";
  const SNAPSHOT_LINE =
    "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-23T12:00:00Z";

  /** Copies the fixture's snapshot and policy into `dir`. */
  function withFixture(dir: string): void {
    for (const path of [SNAPSHOT, POLICY]) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), read(join(FIXTURE, path)));
    }
  }

  /**
   * A repo with the fixture, a change and its revert on 2026-11-11 and origin `origin`. Neither
   * the snapshot nor the policy is committed: `collect` reads them from the working tree.
   */
  function fixtureRepo(origin = "git@github.com:acme/widgets.git") {
    const { dir: repo, value: reverted } = templateRepo(`fixture:${origin}`, (dir) => {
      commit(dir, "base", "2026-11-01T10:00:00Z", { "src/app.js": "a\n" });
      const change = commit(dir, "feat: change", "2026-11-11T10:00:00Z", { "src/app.js": "b\n" });
      const sha = revert(dir, change, "2026-11-11T11:00:00Z");
      git(dir, ["remote", "add", "origin", origin]);
      withFixture(dir);
      return sha;
    });
    return { repo, reverted };
  }

  const summary = (counts: string, added: number, queued: number, since = "2026-11-10") =>
    `correct collect: ${String(added)} entr${added === 1 ? "y" : "ies"} added to ${QUEUE} (${counts}), ${String(queued)} already queued; main since ${since}`;

  it("github: adds the closed agent PR, the human change request and the human thread start after the git signals, in one write, and nothing on a second run", () => {
    const { repo, reverted } = fixtureRepo();
    const first = aletha(repo, "collect", "--since", "2026-11-10", "--github", SNAPSHOT);
    const url = `https://github.com/acme/widgets/commit/${reverted}`;
    expect(first).toEqual({
      code: 0,
      stdout: [
        SNAPSHOT_LINE,
        `+ unclassified ${url}`,
        `+ unclassified ${WIDGETS}/7`,
        `+ unclassified ${WIDGETS}/8#pullrequestreview-3001`,
        `+ unclassified ${WIDGETS}/8#discussion_r4001`,
        summary(
          "1 revert, 0 workaround comment, 0 review finding, 1 closed agent PR, 1 changes requested, 1 review comment",
          4,
          0,
        ),
        "",
      ].join("\n"),
      stderr: "",
    });
    const queue = read(join(repo, QUEUE));
    expect(entries(join(repo, QUEUE))).toEqual([
      {
        date: "2026-11-11",
        class: "unclassified",
        source: url,
        note: 'revert: Revert "feat: change"',
        rule: null,
      },
      {
        date: "2026-11-12",
        class: "unclassified",
        source: `${WIDGETS}/7`,
        note: "closed agent PR: #7 (agent/7-retry-the-login) closed without merge",
        rule: null,
      },
      {
        date: "2026-11-19",
        class: "unclassified",
        source: `${WIDGETS}/8#pullrequestreview-3001`,
        note: "changes requested: on agent PR #8",
        rule: null,
      },
      {
        date: "2026-11-19",
        class: "unclassified",
        source: `${WIDGETS}/8#discussion_r4001`,
        note: "review comment: on agent PR #8 at src/app.ts:12",
        rule: null,
      },
    ]);
    expect(queueProblems(queue)).toEqual([]);
    expect(readdirSync(join(repo, ".aletha")).sort()).toEqual(["corrections.jsonl", "policy.json"]);

    const second = aletha(repo, "collect", "--since", "2026-11-10", "--github", SNAPSHOT);
    expect(second.code).toBe(0);
    expect(second.stdout).toBe(
      `${SNAPSHOT_LINE}\n${summary("0 revert, 0 workaround comment, 0 review finding, 0 closed agent PR, 0 changes requested, 0 review comment", 0, 4)}\n`,
    );
    expect(read(join(repo, QUEUE))).toBe(queue);
  });

  it("github: without --github the output is byte-identical to before, also with a snapshot and policy present", () => {
    const { repo, reverted } = fixtureRepo();
    const result = aletha(repo, "collect", "--since", "2026-11-10");
    expect(result).toEqual({
      code: 0,
      stdout: [
        `+ unclassified https://github.com/acme/widgets/commit/${reverted}`,
        "correct collect: 1 entry added to .aletha/corrections.jsonl (1 revert, 0 workaround comment, 0 review finding), 0 already queued; main since 2026-11-10",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("github: --since cuts each signal on its UTC date; a dismissed signal stays dismissed", () => {
    const { repo } = fixtureRepo();
    const dismissed = JSON.stringify({
      date: "2026-11-19",
      class: "dismissed",
      source: `${WIDGETS}/8#discussion_r4001`,
      note: "review comment: on agent PR #8 at src/app.ts:12",
      rule: null,
    });
    writeFileSync(join(repo, QUEUE), `${dismissed}\n`);
    const result = aletha(repo, "collect", "--since", "2026-11-13", "--github", SNAPSHOT);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        SNAPSHOT_LINE,
        `+ unclassified ${WIDGETS}/8#pullrequestreview-3001`,
        summary(
          "0 revert, 0 workaround comment, 0 review finding, 0 closed agent PR, 1 changes requested, 0 review comment",
          1,
          1,
          "2026-11-13",
        ),
        "",
      ].join("\n"),
    );
    expect(lines(read(join(repo, QUEUE)))[0]).toBe(dismissed);
  });

  it("github: compares the origin case-insensitively and takes a snapshot without a GitHub origin", () => {
    const upper = fixtureRepo("https://github.com/ACME/Widgets.git").repo;
    const shouting = aletha(upper, "collect", "--since", "2026-11-10", "--github", SNAPSHOT);
    expect(shouting.code).toBe(0);
    expect(lines(shouting.stdout)[0]).toBe(SNAPSHOT_LINE);
    const local = fixtureRepo("/srv/git/widgets.git").repo;
    const result = aletha(local, "collect", "--since", "2026-11-10", "--github", SNAPSHOT);
    expect(result.code).toBe(0);
    expect(lines(result.stdout)[0]).toBe(`${SNAPSHOT_LINE}; not compared: no GitHub origin remote`);
    expect(entries(join(local, QUEUE)).map((e) => e.source)).toContain(`${WIDGETS}/7`);
  });

  /**
   * A repo whose `main` has no commit yet (so any read of its history would refuse with `no branch
   * main`) holding the fixture and a one-line queue; `change` edits it first.
   */
  function refusingRepo(change: (dir: string) => void, origin = "git@github.com:acme/widgets.git") {
    const { dir: repo } = templateRepo(`refusing:${origin}`, (dir) => {
      git(dir, ["remote", "add", "origin", origin]);
      withFixture(dir);
      writeFileSync(join(dir, QUEUE), `${entry("flaky-test", SOURCE)}\n`);
    });
    change(repo);
    return repo;
  }

  /** Runs `collect --github` in `repo`: exit 1, nothing on stdout, the queue unchanged. */
  function refused(repo: string, ...args: string[]): string {
    const result = aletha(repo, "collect", "--since", "2026-11-10", "--github", ...args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(read(join(repo, QUEUE))).toBe(`${entry("flaky-test", SOURCE)}\n`);
    expect(result.stderr).not.toContain("no branch main");
    return result.stderr;
  }

  it("github refuses a snapshot that breaks the schema, naming each key path, and one that is missing or not JSON", () => {
    const repo = refusingRepo((dir) => {
      const snapshot = JSON.parse(read(join(dir, SNAPSHOT))) as {
        pulls: { reviews: Record<string, unknown>[]; threads: Record<string, unknown>[] }[];
      };
      const pull8 = snapshot.pulls[2];
      if (pull8 === undefined) throw new Error("fixture changed: no third pull");
      pull8.reviews[2] = { ...pull8.reviews[2], author: "monalisa" };
      pull8.threads[1] = { ...pull8.threads[1], body: "please rename" };
      writeFileSync(join(dir, "bad.json"), JSON.stringify(snapshot));
      writeFileSync(join(dir, "text.json"), "not json");
    });
    const invalid = refused(repo, "bad.json").split("\n");
    expect(invalid[0]).toBe(
      "correct collect: --github bad.json is not a valid snapshot; nothing written:",
    );
    expect(invalid.some((line) => line.startsWith("  pulls.2.reviews.2.author: "))).toBe(true);
    expect(invalid).toContain("  pulls.2.threads.1.body: unknown key");
    expect(invalid).toContain(
      "fix: write it again with `aletha correct fetch --since 2026-11-10 --out bad.json`",
    );
    expect(refused(repo, "missing.json")).toBe(
      [
        "correct collect: cannot read --github missing.json: no such file; nothing written",
        "fix: write it with `aletha correct fetch --since 2026-11-10 --out missing.json`",
        "",
      ].join("\n"),
    );
    expect(refused(repo, "text.json")).toMatch(
      /^correct collect: --github text\.json is not JSON: SyntaxError: .*; nothing written\nfix: write it again with `aletha correct fetch --since 2026-11-10 --out text\.json`\n$/,
    );
  });

  it("github refuses a snapshot of another repository than origin, naming both", () => {
    const repo = refusingRepo(() => undefined, "git@github.com:acme/gadgets.git");
    expect(refused(repo, SNAPSHOT)).toBe(
      [
        "correct collect: the snapshot is of acme/widgets, but the origin remote is acme/gadgets; nothing written",
        "fix: fetch one of this repository with `aletha correct fetch --since 2026-11-10`",
        "",
      ].join("\n"),
    );
  });

  it("github refuses a --since before the snapshot's since, naming both", () => {
    const repo = refusingRepo(() => undefined);
    const result = aletha(repo, "collect", "--since", "2026-10-31", "--github", SNAPSHOT);
    expect(result).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        "correct collect: --since 2026-10-31 is before the snapshot's since 2026-11-01; it holds no signals from before then; nothing written",
        "fix: collect --since 2026-11-01 or later, or fetch again with `aletha correct fetch --since 2026-10-31`",
        "",
      ].join("\n"),
    });
    expect(read(join(repo, QUEUE))).toBe(`${entry("flaky-test", SOURCE)}\n`);
  });

  it("github refuses a missing or invalid policy, naming the file and key", () => {
    const head =
      "correct collect: agent pull requests are those on branchPrefix of .aletha/policy.json, which cannot be used; nothing written:";
    const fix = "fix: write a valid policy, then check it from the repo root: aletha policy check";
    const missing = refusingRepo((dir) => {
      rmSync(join(dir, POLICY));
    });
    expect(refused(missing, SNAPSHOT)).toBe(`${head}\n  no such file\n${fix}\n`);
    const invalid = refusingRepo((dir) => {
      const policy = JSON.parse(read(join(dir, POLICY))) as Record<string, unknown>;
      writeFileSync(join(dir, POLICY), JSON.stringify({ ...policy, branchPrefix: "" }));
    });
    const problems = refused(invalid, SNAPSHOT).split("\n");
    expect(problems[0]).toBe(head);
    expect(problems.some((line) => line.startsWith("  branchPrefix: "))).toBe(true);
    expect(problems.at(-2)).toBe(fix);
  });
});
