import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const BIN = join(resolve(import.meta.dirname, "../../../.."), "packages/cli/src/bin.ts");
const QUEUE = ".aletha/corrections.jsonl";
const PR = "https://github.com/acme/widgets/pull";

const temps: string[] = [];
/** FIFOs made by `fifo`; a reader still waiting for a writer after its test is released. */
const fifos: string[] = [];
afterEach(() => {
  for (const path of fifos.splice(0)) {
    try {
      closeSync(openSync(path, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // no reader waiting (ENXIO)
    }
  }
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-propose-")));
  temps.push(dir);
  return dir;
}

/** No inherited `GIT_*`, no user or system git config, a fixed identity, no discovery above tmp. */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: dirname(realpathSync(tmpdir())),
  // Absolute and without local folders: the caller's ALETHA_HOME never decides the queue.
  ALETHA_HOME: join(tmpdir(), "aletha-correct-no-home"),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
  GIT_AUTHOR_DATE: "2026-11-01T10:00:00Z",
  GIT_COMMITTER_DATE: "2026-11-01T10:00:00Z",
};

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function aletha(cwd: string, ...args: string[]) {
  return alethaWith({}, cwd, ...args);
}

/** `aletha correct <args>` with `extra` on top of `ENV` (a `TMPDIR` for the copies, tokens). */
function alethaWith(extra: NodeJS.ProcessEnv, cwd: string, ...args: string[]) {
  const result = runCli(["correct", ...args], { cwd, env: { ...ENV, ...extra } });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const line = (cls: string, source: string, rule: string | null = null) =>
  JSON.stringify({ date: "2026-11-01", class: cls, source, note: "n", rule });

/** Writes `files` under `dir`, commits them, returns the commit's SHA. */
function commit(dir: string, message: string, files: Record<string, string>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/**
 * A repo whose queue holds `missing-evidence` from pull requests 3 and 6: `base` (the failing
 * commit), a side branch commit `side` that `main` does not contain, and `head` on `main`.
 */
function repo() {
  const dir = tempDir();
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  const queue = [line("missing-evidence", `${PR}/3`), line("missing-evidence", `${PR}/6`)];
  const base = commit(dir, "base", {
    [QUEUE]: `${queue.join("\n")}\n`,
    "checks/evidence.mjs": "process.exit(0);\n",
  });
  git(dir, "checkout", "-q", "-b", "side");
  const side = commit(dir, "side", { "side.txt": "x\n" });
  git(dir, "checkout", "-q", "main");
  const head = commit(dir, "head", { "app.js": "export {};\n" });
  return { dir, base, side, head };
}

/** A proposal for `missing-evidence` failing at `commit`, with `overrides`. */
function proposal(commit: string, overrides: Record<string, unknown> = {}) {
  return {
    schema: 1,
    class: "missing-evidence",
    level: "test",
    sources: [`${PR}/3`, `${PR}/6`],
    failsAt: { commit, source: `${PR}/3` },
    check: { command: "node checks/evidence.mjs", files: ["checks/evidence.mjs"], setup: null },
    rule: "gate:evidence",
    ...overrides,
  };
}

/** Writes `content` as a proposal file outside the repo; returns its absolute path. */
function proposalFile(content: unknown): string {
  const path = join(tempDir(), "proposal.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

const FIX =
  "fix: correct the proposal or the queue; the rules are in docs/architecture/correction-loop.md";

/** The refusal `propose` prints for the proposal at `path` with `problems`. */
const refusal = (path: string, problems: readonly string[]) =>
  [
    `correct propose: ${path}: missing-evidence refused; check not run`,
    ...problems.map((p) => `  ${p}`),
    FIX,
    "",
  ].join("\n");

describe("aletha correct propose", () => {
  it("--no-run validates a proposal, names its occurrences, and copies, runs and writes nothing", () => {
    const { dir, base, head } = repo();
    const outside = tempDir();
    const marker = join(outside, "ran");
    const command = `touch ${marker}`;
    const file = proposalFile(proposal(base, { check: { ...proposal(base).check, command } }));
    const copies = tempDir();
    const transcripts = join(outside, "transcripts");
    expect(alethaWith({ TMPDIR: copies }, dir, "propose", file, "--no-run")).toEqual({
      code: 0,
      stdout: [
        `correct propose: missing-evidence: 2 occurrences (acme/widgets#3, acme/widgets#6); cites ${base}, an ancestor of HEAD`,
        "check not run (--no-run)",
        "",
      ].join("\n"),
      stderr: "",
    });
    const args = ["propose", file, "--no-run", "--transcripts", transcripts];
    expect(alethaWith({ TMPDIR: copies }, dir, ...args)).toEqual({
      code: 1,
      stdout: "",
      stderr: "correct propose: --transcripts needs a run; drop --no-run or --transcripts\n",
    });
    expect([existsSync(marker), existsSync(transcripts), readdirSync(copies)]).toEqual([
      false,
      false,
      [],
    ]);
    expect(git(dir, "status", "--porcelain", "--ignored")).toBe("");
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
  });

  it("refuses a commit that is unknown, a tag, not an ancestor of HEAD, or HEAD itself", () => {
    const { dir, base, side, head } = repo();
    git(dir, "tag", "-a", "-m", "the failing commit", "failing", base);
    const tag = git(dir, "rev-parse", "failing");
    const cases: [string, string][] = [
      ["f".repeat(40), `${"f".repeat(40)} is not a commit of this repository`],
      [tag, `${tag} is not a commit but an object pointing to commit ${base}; cite that`],
      [side, `${side} is not a strict ancestor of HEAD`],
      [head, `${head} is HEAD itself, not a strict ancestor of HEAD`],
    ];
    for (const [commit, problem] of cases) {
      const file = proposalFile(proposal(commit));
      expect(aletha(dir, "propose", file)).toEqual({
        code: 1,
        stdout: "",
        stderr: refusal(file, [`failsAt.commit: ${problem}`]),
      });
    }
  });

  it("refuses check files that are absolute, leave the repository, or are no regular file", () => {
    const { dir, base } = repo();
    const outside = tempDir();
    writeFileSync(join(outside, "x.mjs"), "\n");
    symlinkSync(outside, join(dir, "linked"));
    symlinkSync(join(dir, "checks/evidence.mjs"), join(dir, "alias.mjs"));
    symlinkSync(".git", join(dir, "gl"));
    symlinkSync("checks", join(dir, "inner"));
    const files = [
      join(dir, "checks/evidence.mjs"),
      "../x.mjs",
      "checks/../../x.mjs",
      "linked/x.mjs",
      ".git/config",
      ".GIT/config",
      "sub/.git/config",
      "gl/config",
      "inner/evidence.mjs",
      "checks",
      "alias.mjs",
      "missing.mjs",
      "checks/evidence.mjs",
      "./checks//evidence.mjs",
    ];
    const file = proposalFile(proposal(base, { check: { command: "true", files, setup: null } }));
    const through = "is reached through a symlink or in another case than on disk";
    expect(aletha(dir, "propose", file)).toEqual({
      code: 1,
      stdout: "",
      stderr: refusal(file, [
        `check.files.0: ${files[0] ?? ""} is absolute; name it relative to the repository root`,
        "check.files.1: ../x.mjs leaves the repository",
        "check.files.2: checks/../../x.mjs leaves the repository",
        "check.files.3: linked/x.mjs leaves the repository",
        "check.files.4: .git/config is inside a .git directory, not the working tree",
        "check.files.5: .GIT/config is inside a .git directory, not the working tree",
        "check.files.6: sub/.git/config is inside a .git directory, not the working tree",
        `check.files.7: gl/config ${through} (.git/config)`,
        `check.files.8: inner/evidence.mjs ${through} (checks/evidence.mjs)`,
        "check.files.9: checks is not a regular file in the working tree",
        "check.files.10: alias.mjs is not a regular file in the working tree",
        "check.files.11: missing.mjs is not a regular file in the working tree",
        "check.files.13: ./checks//evidence.mjs names the file of check.files.12",
      ]),
    });
  });

  it("refuses a check file in another case than on disk, whatever the file system", () => {
    const { dir, base } = repo();
    const files = ["Checks/evidence.mjs"];
    const file = proposalFile(proposal(base, { check: { command: "true", files, setup: null } }));
    const { code, stderr } = aletha(dir, "propose", file);
    // Case-sensitive (Linux): no such file; case-insensitive (macOS): found in another case.
    expect([code, stderr.split("\n")[1]]).toEqual([
      1,
      expect.stringMatching(
        /^ {2}check\.files\.0: Checks\/evidence\.mjs (is not a regular file in the working tree|is reached through a symlink or in another case than on disk \(checks\/evidence\.mjs\))$/,
      ),
    ]);
  });

  it("names every queue problem at once: unqueued source, foreign rule, one occurrence", () => {
    const { dir, base } = repo();
    writeFileSync(
      join(dir, "q.jsonl"),
      [
        line("missing-evidence", `${PR}/3#discussion_r1`, "hook:x"),
        line("missing-evidence", `${PR}/3#pullrequestreview-2`),
        "",
      ].join("\n"),
    );
    const sources = [`${PR}/3#discussion_r1`, `${PR}/3#pullrequestreview-2`, `${PR}/9`];
    const file = proposalFile(
      proposal(base, { sources, failsAt: { commit: base, source: `${PR}/8` } }),
    );
    expect(aletha(dir, "propose", file, "--file", "q.jsonl")).toEqual({
      code: 1,
      stdout: "",
      stderr: refusal(file, [
        `sources.2: ${PR}/9 is the source of no queue entry`,
        `class: missing-evidence is enforced already: the entry from ${PR}/3#discussion_r1 has rule "hook:x", not null or the proposal's "gate:evidence"`,
        "sources: 1 occurrence (acme/widgets#3) of missing-evidence in the queue; a proposal needs at least 2 distinct occurrences (sources of one issue, pull request, review record or commit count once)",
        `failsAt.source: ${PR}/8 is not one of sources`,
      ]),
    });
  });

  it("refuses a missing, non-JSON or invalid proposal and an invalid queue, before git", () => {
    const outside = tempDir();
    expect(aletha(outside, "propose", "nope.json")).toEqual({
      code: 1,
      stdout: "",
      stderr: "correct propose: cannot read nope.json: no such file\n",
    });
    writeFileSync(join(outside, "bad.json"), "{");
    const bad = aletha(outside, "propose", "bad.json");
    expect([
      bad.code,
      bad.stderr.startsWith("correct propose: bad.json is not valid JSON ("),
    ]).toEqual([1, true]);
    writeFileSync(
      join(outside, "doc.json"),
      JSON.stringify(proposal("a".repeat(40), { level: "doc", class: "dismissed" })),
    );
    expect(aletha(outside, "propose", "doc.json")).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        "correct propose: doc.json is invalid; check not run",
        "  class: is a queue state (unclassified, dismissed), not the class of a mistake",
        "  level: must be one of architecture, type, lint, ci, test (no doc: prose cannot fail at a commit)",
        "fix: correct each named key; the format is in docs/architecture/correction-loop.md",
        "",
      ].join("\n"),
    });
    writeFileSync(join(outside, "ok.json"), JSON.stringify(proposal("a".repeat(40))));
    expect(aletha(outside, "propose", "ok.json").stderr).toBe(
      "correct propose: not inside a git repository; run it in the repository whose history the proposal cites\n",
    );
    const { dir, base } = repo();
    writeFileSync(join(dir, QUEUE), `${line("Bad Class", "s")}\n`);
    expect(aletha(dir, "propose", proposalFile(proposal(base))).stderr).toBe(
      [
        `correct propose: ${QUEUE} is invalid; check not run`,
        `  ${QUEUE}:1: class: must be kebab-case (a-z, 0-9, -)`,
        "fix: correct each named line; the line format is in the `correct` skill",
        "",
      ].join("\n"),
    );
  });

  it("agrees with report on every class: listed exactly when a proposal citing all its sources counts 2+", () => {
    const { dir, base } = repo();
    const sha = "c".repeat(40);
    const queue = [
      line("one-review", `${PR}/5#discussion_r1`),
      line("one-review", `${PR}/5#discussion_r2`),
      line("two-prs", `${PR}/6#discussion_r1`),
      line("two-prs", `${PR}/7`),
      line("one-commit", `https://github.com/acme/widgets/commit/${sha}`),
      line("one-commit", `https://github.com/acme/widgets/blob/${sha}/a.js#L3`),
      line("three", "https://github.com/acme/widgets/issues/1"),
      line("three", `${sha}:.aletha/evidence/2/review.json#finding-1`),
      line("three", `${sha}:.aletha/evidence/2/review.json#finding-4`),
      line("three", "s-3"),
      line("single", `${PR}/8`),
    ];
    writeFileSync(join(dir, "q.jsonl"), `${queue.join("\n")}\n`);
    const reported = new Map(
      aletha(dir, "report", "--file", "q.jsonl")
        .stdout.trim()
        .split("\n")
        .map((row) => row.split(" ") as [string, string]),
    );
    expect(Object.fromEntries(reported)).toEqual({ three: "3", "two-prs": "2" });
    for (const cls of ["one-review", "two-prs", "one-commit", "three", "single"]) {
      const sources = queue
        .map((text) => JSON.parse(text) as { class: string; source: string })
        .filter((entry) => entry.class === cls)
        .map((entry) => entry.source);
      const file = proposalFile(
        proposal(base, { class: cls, sources, failsAt: { commit: base, source: sources[0] } }),
      );
      const args = ["propose", file, "--file", "q.jsonl", "--no-run"];
      const { code, stdout, stderr } = aletha(dir, ...args);
      const count = /: (\d+) occurrences? /.exec(stdout + stderr)?.[1];
      expect([cls, code === 0, count]).toEqual([
        cls,
        reported.has(cls),
        reported.get(cls) ?? count,
      ]);
      if (!reported.has(cls)) expect(count).toBe("1");
    }
    expect(readFileSync(join(dir, "q.jsonl"), "utf8")).toBe(`${queue.join("\n")}\n`);
  });
});

/**
 * Makes a FIFO at `path` and reads it: resolves with what was written once every process that
 * opened it for writing has closed it, which a process does at its end, killed or not. A check
 * that opens it (`exec 3>x.fifo`) before it starts a process hands that process the write end,
 * so the read ends with the process: no event of this process tree announces that otherwise.
 * Call it before the check runs: a check's open of the FIFO waits for this reader. `readFile`
 * hands its blocking open to libuv's threadpool at once, so the reader is there even while the
 * test's own thread waits in `spawnSync` (the `--timeout` test). The test's timeout bounds the
 * wait.
 */
function fifo(path: string): Promise<string> {
  const made = spawnSync("mkfifo", [path], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`mkfifo ${path}: ${made.stderr}`);
  fifos.push(path);
  return readFile(path, "utf8");
}

/**
 * A repo whose queue holds `missing-evidence` from pull requests 3 and 6, with `app.txt` saying
 * `broken` at `base` and `fixed` at `head`; git ignores `node_modules/` and `*.log`.
 */
function runRepo() {
  const dir = tempDir();
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  const queue = [line("missing-evidence", `${PR}/3`), line("missing-evidence", `${PR}/6`)];
  const base = commit(dir, "base", {
    [QUEUE]: `${queue.join("\n")}\n`,
    ".gitignore": "node_modules/\n*.log\n",
    "app.txt": "broken\n",
  });
  const head = commit(dir, "head", { "app.txt": "fixed\n" });
  return { dir, base, head };
}

interface CheckSpec {
  readonly command: string;
  readonly files?: string[];
  readonly setup?: string | null;
}

/** Runs `propose` on a proposal failing at `base` with `check`; copies go to a temp dir of its own. */
function prove(dir: string, base: string, check: CheckSpec, ...args: string[]) {
  const copies = tempDir();
  const file = proposalFile(proposal(base, { check: { files: [], setup: null, ...check } }));
  const result = alethaWith({ TMPDIR: copies }, dir, "propose", file, ...args);
  return { ...result, file, copies, left: readdirSync(copies) };
}

const cites = (base: string) =>
  `correct propose: missing-evidence: 2 occurrences (acme/widgets#3, acme/widgets#6); cites ${base}, an ancestor of HEAD`;

/** What must not change in the repository: status with ignored files, refs, HEAD, worktrees. */
function repoState(dir: string): string[] {
  return [
    git(dir, "status", "--porcelain", "--ignored", "--untracked-files=all"),
    git(dir, "for-each-ref", "--format=%(refname) %(objectname)"),
    git(dir, "rev-parse", "HEAD"),
    git(dir, "worktree", "list", "--porcelain"),
  ];
}

const FIXED = "grep -q fixed app.txt";

describe("aletha correct propose runs the check", () => {
  it("accepts a check that fails at the cited commit and passes on the working tree, in copies", () => {
    const { dir, base } = runRepo();
    writeFileSync(join(dir, "secret.log"), "ignored\n");
    mkdirSync(join(dir, "node_modules/dep"), { recursive: true });
    writeFileSync(join(dir, "node_modules/dep/index.js"), "\n");
    const before = repoState(dir);
    // Neither copy holds .git, an ignored file, or node_modules; the working tree has `fixed`.
    const command = `test ! -e .git && test ! -e secret.log && test ! -e node_modules && ${FIXED}`;
    const result = prove(dir, base, { command });
    expect(result).toMatchObject({
      code: 0,
      stdout: [
        cites(base),
        `fails at ${base}: exit 1`,
        "passes on the working tree: exit 0",
        "correct propose: missing-evidence: valid",
        "",
      ].join("\n"),
      stderr: "",
      left: [],
    });
    expect(repoState(dir)).toEqual(before);
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("overlays the check files at the cited commit, nothing else; the working tree copy has uncommitted work", () => {
    const { dir, base } = runRepo();
    commit(dir, "broken again", { "app.txt": "broken\n" });
    writeFileSync(join(dir, "app.txt"), "fixed, not committed\n");
    writeFileSync(join(dir, "other.txt"), "untracked\n");
    mkdirSync(join(dir, "checks"));
    writeFileSync(join(dir, "checks/new.sh"), `ls -A | LC_ALL=C sort\n${FIXED}\n`);
    const transcripts = join(tempDir(), "t");
    const command = "sh checks/new.sh";
    const result = prove(
      dir,
      base,
      { command, files: ["checks/new.sh"] },
      "--transcripts",
      transcripts,
    );
    expect([result.code, result.left]).toEqual([0, []]);
    expect(readFileSync(join(transcripts, "fails-at.txt"), "utf8")).toBe(
      [`$ ${command}`, ".aletha", ".gitignore", "app.txt", "checks", "exit 1", ""].join("\n"),
    );
    expect(readFileSync(join(transcripts, "working-tree.txt"), "utf8")).toBe(
      [
        `$ ${command}`,
        ".aletha",
        ".gitignore",
        "app.txt",
        "checks",
        "other.txt",
        "exit 0",
        "",
      ].join("\n"),
    );
  });

  it("refuses a check that passes at the commit, fails on the working tree, cannot start, or whose setup fails", () => {
    const { dir, base } = runRepo();
    writeFileSync(join(dir, "run.sh"), "exit 1\n");
    chmodSync(join(dir, "run.sh"), 0o644);
    const cases: [CheckSpec, string, string[]][] = [
      [{ command: "true" }, `the check exits 0 at ${base}; it must fail at the cited failure`, []],
      [
        { command: "echo still broken; exit 3" },
        "the check exits 3 on the working tree; it must pass there",
        [`fails at ${base}: exit 3`],
      ],
      [
        { command: "no-such-command-in-path" },
        `the check cannot start at ${base}: exit 127 (command not found)`,
        [],
      ],
      [
        { command: "./run.sh", files: ["run.sh"] },
        `the check cannot start at ${base}: exit 126 (not executable)`,
        [],
      ],
      [{ command: "true", setup: "echo installing; exit 4" }, `setup exits 4 at ${base}`, []],
      [
        { command: FIXED, setup: "grep -q broken app.txt" },
        "setup exits 1 on the working tree",
        [`fails at ${base}: exit 1`],
      ],
      [{ command: "kill -9 $$" }, `the check was killed by SIGKILL at ${base}`, []],
      [
        // `; exit $?`: a last command alone would be exec'd, and the shell itself killed.
        { command: "sh -c 'kill -9 $$'; exit $?" },
        `the check was killed by SIGKILL (exit 137) at ${base}`,
        [],
      ],
    ];
    for (const [check, message, lines] of cases) {
      const { code, stdout, stderr, file, left } = prove(dir, base, check);
      expect([code, stdout, stderr.split("\n")[0], left]).toEqual([
        1,
        [cites(base), ...lines, ""].join("\n"),
        `correct propose: ${file}: missing-evidence refused: ${message}`,
        [],
      ]);
    }
  });

  it("shows the last 40 lines of a refused run with the copy's path as <copy>, and no temp path", () => {
    const { dir, base } = runRepo();
    const command =
      'i=1; while [ "$i" -le 45 ]; do echo "line $i"; i=$((i + 1)); done; pwd; cd ..; pwd';
    const { code, stderr, stdout, file, copies } = prove(dir, base, { command });
    const shown = Array.from({ length: 38 }, (_, i) => `  line ${String(i + 8)}`);
    expect([code, stderr]).toEqual([
      1,
      [
        `correct propose: ${file}: missing-evidence refused: the check exits 0 at ${base}; it must fail at the cited failure`,
        `output of the check at ${base} (last 40 of 47 lines), the copy's path shown as <copy>:`,
        ...shown,
        "  <copy>",
        "  <copy>/..",
        "fix: the check must find the mistake at the commit it cites: correct the check, name the files it needs in check.files, or cite a commit with the mistake; an occurrence the check cannot find may belong to another class",
        "",
      ].join("\n"),
    ]);
    expect(stdout + stderr).not.toContain(copies);
  });

  it("runs with a minimal environment: no tokens, no App, git or npm variables", () => {
    const { dir, base } = runRepo();
    const transcripts = join(tempDir(), "t");
    const env = {
      GH_TOKEN: "t1",
      GITHUB_TOKEN: "t2",
      ALETHA_APP_CONFIG: "/x",
      GIT_ASKPASS: "/x",
      npm_config__authToken: "t3",
      MY_VARIABLE: "1",
      LC_ALL: "C",
      XDG_CONFIG_HOME: "/x",
    };
    const copies = tempDir();
    const file = proposalFile(
      proposal(base, {
        check: { command: `env | cut -d= -f1 | LC_ALL=C sort; ${FIXED}`, files: [], setup: null },
      }),
    );
    const args = ["propose", file, "--transcripts", transcripts];
    expect(alethaWith({ ...env, TMPDIR: copies }, dir, ...args).code).toBe(0);
    const names = readFileSync(join(transcripts, "fails-at.txt"), "utf8").split("\n").slice(1, -2);
    const allowed =
      /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TZ|TERM|LANG|CI|PNPM_HOME|COREPACK_HOME|LC_\w+|XDG_[A-Z]+_HOME|NO_COLOR|FORCE_COLOR|PWD|OLDPWD|SHLVL|_)$/;
    expect(names.filter((name) => !allowed.test(name))).toEqual([]);
    expect(names).toEqual(
      expect.arrayContaining(["PATH", "TMPDIR", "LC_ALL", "XDG_CONFIG_HOME", "NO_COLOR"]),
    );
  });

  it("drops PATH entries inside the repository, also through a symlink, and keeps the others", () => {
    const { dir, base } = runRepo();
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    const link = join(tempDir(), "repo-bin");
    symlinkSync(join(dir, "node_modules/.bin"), link);
    const inRepo = join(dir, "node_modules/.bin");
    const PATH = [inRepo, link, process.env.PATH ?? ""].join(":");
    const command = `case ":$PATH:" in *":${inRepo}:"*|*":${link}:"*) exit 7;; esac; ${FIXED}`;
    const copies = tempDir();
    const file = proposalFile(proposal(base, { check: { command, files: [], setup: null } }));
    expect(alethaWith({ PATH, TMPDIR: copies }, dir, "propose", file)).toMatchObject({
      code: 0,
      stderr: "",
    });
  });

  it("kills a check and its children at --timeout, and refuses it as timed out", async () => {
    const { dir, base } = runRepo();
    const heldPath = join(tempDir(), "sleep.fifo");
    const held = fifo(heldPath);
    const command = `exec 3>${heldPath}; sleep 300 & wait`;
    const { code, stderr, file, left } = prove(dir, base, { command }, "--timeout", "1");
    expect([code, stderr.split("\n").slice(0, 2), left]).toEqual([
      1,
      [
        `correct propose: ${file}: missing-evidence refused: the check timed out after 1 s at ${base}`,
        `the check printed nothing at ${base}`,
      ],
      [],
    ]);
    await held;
  });

  it("refuses a --timeout that is not 1 to 86400 seconds and a --transcripts that is a file, before running", () => {
    const { dir, base } = runRepo();
    const marker = join(tempDir(), "ran");
    for (const value of ["0", "1.5", "86401", "ten"]) {
      const { code, stderr } = prove(dir, base, { command: `touch ${marker}` }, "--timeout", value);
      expect([code, stderr]).toEqual([
        1,
        `correct propose: --timeout ${value}: must be a whole number of seconds from 1 to 86400\n`,
      ]);
    }
    const notDir = join(tempDir(), "file");
    writeFileSync(notDir, "");
    const result = prove(dir, base, { command: `touch ${marker}` }, "--transcripts", notDir);
    expect([result.code, result.stderr, existsSync(marker)]).toEqual([
      1,
      `correct propose: --transcripts ${notDir}: not a directory\n`,
      false,
    ]);
  });

  it("--transcripts removes an earlier run's transcript of a side this run does not reach", () => {
    const { dir, base } = runRepo();
    const transcripts = tempDir();
    writeFileSync(join(transcripts, "working-tree.txt"), "an earlier run\n");
    const { code } = prove(dir, base, { command: "echo here; true" }, "--transcripts", transcripts);
    expect([code, readdirSync(transcripts)]).toEqual([1, ["fails-at.txt"]]);
    expect(readFileSync(join(transcripts, "fails-at.txt"), "utf8")).toBe(
      "$ echo here; true\nhere\nexit 0\n",
    );
  });

  it("refuses check files git ignores or that cannot be placed at the cited commit", () => {
    const dir = tempDir();
    const outside = tempDir();
    initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
    const queue = [line("missing-evidence", `${PR}/3`), line("missing-evidence", `${PR}/6`)];
    symlinkSync(outside, join(dir, "lib"));
    const base = commit(dir, "base", {
      [QUEUE]: `${queue.join("\n")}\n`,
      ".gitignore": "*.log\n",
      "tool/x": "\n",
      data: "\n",
    });
    for (const path of ["lib", "tool", "data"]) rmSync(join(dir, path), { recursive: true });
    commit(dir, "head", { "lib/check.sh": "\n", tool: "\n", "data/check.sh": "\n", "x.log": "\n" });
    const ignored = prove(dir, base, { command: "true", files: ["x.log"] });
    expect(ignored.stderr.split("\n")[1]).toBe(
      "  check.files.0: x.log is ignored by git; the pull request would not ship it",
    );
    const files = ["lib/check.sh", "tool", "data/check.sh"];
    const { code, stdout, stderr, file, left } = prove(dir, base, { command: "true", files });
    expect([code, stdout, stderr, left, readdirSync(outside)]).toEqual([
      1,
      `${cites(base)}\n`,
      [
        `correct propose: ${file}: missing-evidence refused; check not run`,
        "  check.files.0: lib/check.sh cannot be placed at the cited commit: lib is a symlink there",
        "  check.files.1: tool cannot be placed at the cited commit: it is a directory there",
        "  check.files.2: data/check.sh cannot be placed at the cited commit: data is a file there",
        `fix: give the file another path: at ${base} its path must not be a directory or pass through a symlink or a file`,
        "",
      ].join("\n"),
      [],
      [],
    ]);
  });

  it("on SIGTERM kills the running check's group, removes the copies and ends by the signal", async () => {
    const { dir, base } = runRepo();
    const before = repoState(dir);
    const copies = tempDir();
    const pidFile = join(tempDir(), "sleep.pid");
    const heldPath = join(tempDir(), "sleep.fifo");
    const [started, held] = [fifo(pidFile), fifo(heldPath)];
    const command = `exec 3>${heldPath}; sleep 300 & echo $! > ${pidFile}; wait`;
    const file = proposalFile(proposal(base, { check: { command, files: [], setup: null } }));
    const child = spawn(process.execPath, [BIN, "correct", "propose", file], {
      cwd: dir,
      env: { ...ENV, TMPDIR: copies },
      stdio: "ignore",
    });
    const exited = new Promise<NodeJS.Signals | null>((done) => {
      child.on("exit", (_code, signal) => {
        done(signal);
      });
    });
    await started;
    child.kill("SIGTERM");
    expect(await exited).toBe("SIGTERM");
    await held;
    expect([readdirSync(copies), repoState(dir)]).toEqual([[], before]);
  });

  it("a SIGTERM raised while the check is being spawned still kills its group and removes the copies", async () => {
    // The patched `spawn` raises SIGTERM the moment the check's shell exists (#215's window);
    // it must be in place before propose's modules load, hence the dynamic import. The shell gets
    // the FIFO's write end as its fd 3 at spawn, before any signal can reach it, so the sleep
    // holds it until it ends.
    const { dir, base } = runRepo();
    const copies = tempDir();
    const heldPath = join(tempDir(), "spawned.fifo");
    const held = fifo(heldPath);
    const driver = [
      'import childProcess from "node:child_process";',
      'import { closeSync, openSync } from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      "const spawn = childProcess.spawn;",
      'const holder = openSync(process.argv[3], "w");',
      "childProcess.spawn = (command, args, options) => {",
      "  const child = spawn(command, args, { ...options, stdio: [...options.stdio, holder] });",
      "  closeSync(holder);",
      '  process.kill(process.pid, "SIGTERM");',
      "  return child;",
      "};",
      "syncBuiltinESMExports();",
      "const { runPropose } = await import(process.argv[1]);",
      "await runPropose(process.argv[2], {});",
    ].join("\n");
    const file = proposalFile(
      proposal(base, { check: { command: "exec sleep 300", files: [], setup: null } }),
    );
    const entry = pathToFileURL(join(import.meta.dirname, "propose.ts")).href;
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", driver, entry, file, heldPath],
      { cwd: dir, env: { ...ENV, TMPDIR: copies }, stdio: "ignore" },
    );
    const exited = new Promise<NodeJS.Signals | null>((done) => {
      child.on("exit", (_code, signal) => {
        done(signal);
      });
    });
    expect(await exited).toBe("SIGTERM");
    await held;
    expect(readdirSync(copies)).toEqual([]);
  });

  it("stops a check that prints more than 64 MiB", () => {
    const { dir, base } = runRepo();
    const command = "head -c 70000000 /dev/zero | tr '\\0' a";
    const { code, stderr, file, left } = prove(dir, base, { command });
    expect([code, stderr.split("\n").slice(0, 2), left]).toEqual([
      1,
      [
        `correct propose: ${file}: missing-evidence refused: the check printed more than 64 MiB at ${base} and was stopped`,
        `output of the check at ${base} dropped: more than 64 MiB`,
      ],
      [],
    ]);
  });
});
