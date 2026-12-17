import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configureScratchGit, initScratchGit, runCli } from "../testing/index.ts";

const BIN = join(resolve(import.meta.dirname, "../../../.."), "packages/cli/src/bin.ts");
const QUEUE = ".aletha/corrections.jsonl";
const REF = "refs/pull/7/head";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-propose-pull-")));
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
  // git's messages in English, whatever the machine's locale: the tests match their text.
  LC_ALL: "C",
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

/** `aletha correct propose <file> [args]` in `cwd`, its temp directories under `tmp`. */
function propose(cwd: string, tmp: string, file: string, ...args: string[]) {
  const result = runCli(["correct", "propose", file, ...args], {
    cwd,
    env: { ...ENV, TMPDIR: tmp },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * A directory holding a `git` that sends SIGTERM to its parent (`propose`) when its arguments
 * hold `word`, then runs the real git: the signal arrives while git runs, by event, not by time.
 */
function signallingGit(word: string): string {
  const which = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8", env: ENV });
  const dir = tempDir();
  const script = [
    "#!/bin/sh",
    `case " $* " in *" ${word} "*) kill -TERM "$PPID" ;; esac`,
    `exec '${which.stdout.trim()}' "$@"`,
    "",
  ].join("\n");
  writeFileSync(join(dir, "git"), script, { mode: 0o755 });
  return dir;
}

/** A review record finding of ticket `n`, in the `<sha>:` form `collect` writes without GitHub. */
const record = (n: number) =>
  `${"a".repeat(40)}:.aletha/evidence/${String(n)}/review.json#finding-1`;

const line = (source: string) =>
  JSON.stringify({ date: "2026-11-01", class: "missing-evidence", source, note: "n", rule: null });

/** Writes `files` under `dir` (null deletes), commits them, returns the commit's SHA. */
function commit(dir: string, message: string[], files: Record<string, string | null>): string {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) rmSync(join(dir, path));
    else {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", ...message.flatMap((m) => ["-m", m]));
  return git(dir, "rev-parse", "HEAD");
}

/**
 * The repository under test and the bundles of its pull requests, made in a clone so that the
 * repository never holds their objects. `main`: `base` (queue with review findings of tickets 5
 * and 6), then `head`, the squash `feat: thing (#7)` closing #5. Pull request 7 (also as 9): `bad`
 * adds `mistake.txt`, which the check finds, `fix` removes it. Bundles under `bundles/`.
 */
function repo() {
  const dir = tempDir();
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  const base = commit(dir, ["base"], {
    [QUEUE]: `${[line(record(5)), line(record(6))].join("\n")}\n`,
  });
  const clone = join(tempDir(), "clone");
  git(dir, "clone", "-q", dir, clone);
  configureScratchGit({ cwd: clone, env: ENV });
  git(clone, "checkout", "-q", "-b", "feature");
  const bad = commit(clone, ["mistake"], { "mistake.txt": "x\n" });
  const fix = commit(clone, ["review fix"], { "mistake.txt": null, "feature.txt": "y\n" });
  git(clone, "update-ref", REF, fix);
  git(clone, "update-ref", "refs/pull/9/head", fix);
  git(clone, "checkout", "-q", "-b", "other", base);
  const stray = commit(clone, ["stray"], { "stray.txt": "z\n" });
  const ahead = commit(clone, ["ahead"], { "ahead.txt": "a\n" });
  const unrelated = join(tempDir(), "unrelated");
  initScratchGit({ cwd: dir, env: ENV, target: unrelated, quiet: true, branch: "main" });
  const foreign = commit(unrelated, ["foreign"], { "f.txt": "f\n" });
  git(unrelated, "update-ref", REF, foreign);
  const out = join(dir, "bundles");
  mkdirSync(out);
  git(clone, "bundle", "create", "-q", join(out, "pr-7.bundle"), `main..${REF}`);
  git(clone, "bundle", "create", "-q", join(out, "pr-9.bundle"), "main..refs/pull/9/head");
  git(clone, "bundle", "create", "-q", join(out, "two.bundle"), REF, "refs/heads/other", "^main");
  git(clone, "bundle", "create", "-q", join(out, "feature.bundle"), "main..feature");
  git(clone, "bundle", "create", "-q", join(out, "lacking.bundle"), `${stray}..other`);
  git(unrelated, "bundle", "create", "-q", join(out, "unrelated.bundle"), REF);
  writeFileSync(join(out, "junk.bundle"), "not a bundle\n");
  const head = commit(dir, ["feat: thing (#7)", "Closes #5"], { "feature.txt": "y\n" });
  return { dir, base, bad, fix, stray, ahead, foreign, head };
}

/** A proposal for `missing-evidence` failing at `commit` of pull request 7, with `overrides`. */
function proposal(commit: string, pullRequest: Record<string, unknown> = {}, source = record(5)) {
  return {
    schema: 1,
    class: "missing-evidence",
    level: "test",
    sources: [record(5), record(6)],
    failsAt: {
      commit,
      source,
      pullRequest: { number: 7, bundle: "bundles/pr-7.bundle", ...pullRequest },
    },
    check: { command: "test ! -e mistake.txt", files: [], setup: null },
    rule: "gate:evidence",
  };
}

/** Writes `content` as a proposal file outside the repo; returns its absolute path. */
function proposalFile(content: unknown): string {
  const path = join(tempDir(), "proposal.json");
  writeFileSync(path, JSON.stringify(content));
  return path;
}

/** What `git` tells of the repository's objects, refs and files: it must not change. */
const state = (dir: string) =>
  ["count-objects -v", "for-each-ref", "status --porcelain --ignored"].map((args) =>
    git(dir, ...args.split(" ")),
  );

const refusal = (file: string, problems: readonly string[], fix: string) =>
  [
    `correct propose: ${file}: missing-evidence refused; check not run`,
    ...problems.map((p) => `  ${p}`),
    fix,
    "",
  ].join("\n");

const STATIC_FIX =
  "fix: correct the proposal or the queue; the rules are in docs/architecture/correction-loop.md";

const pullFix = (bundle: string, ref = REF) =>
  `fix: cite a commit of the pull request that HEAD does not contain, carried in a bundle made in a temporary bare repository (git fetch <repository URL> <default branch>:base ${ref}:${ref}, then git bundle create ${bundle} ${ref} ^base); the rules are in docs/architecture/correction-loop.md`;

describe("aletha correct propose, citing a pull request commit from a bundle", () => {
  it("proves the check at the branch commit the review saw, never touching the repository", () => {
    const { dir, bad, fix, head } = repo();
    const before = state(dir);
    const tmp = tempDir();
    const cites = [
      `correct propose: missing-evidence: 2 occurrences (#5, #6); cites ${bad}, a commit of pull request #7 merged as ${head}, from bundles/pr-7.bundle (head ${fix})`,
      `compare: git bundle list-heads bundles/pr-7.bundle ${REF}`,
      `compare: git ls-remote origin ${REF}`,
    ];
    expect(propose(dir, tmp, proposalFile(proposal(bad)))).toEqual({
      code: 0,
      stdout: [
        ...cites,
        `fails at ${bad}: exit 1`,
        "passes on the working tree: exit 0",
        "correct propose: missing-evidence: valid",
        "",
      ].join("\n"),
      stderr: "",
    });
    expect(propose(dir, tmp, proposalFile(proposal(bad)), "--no-run")).toEqual({
      code: 0,
      stdout: [...cites, "check not run (--no-run)", ""].join("\n"),
      stderr: "",
    });
    expect(state(dir)).toEqual(before);
    expect(spawnSync("git", ["cat-file", "-e", bad], { cwd: dir, env: ENV }).status).not.toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("refuses a bundle path by the rules of check.files, and a bundle over 1 MiB", () => {
    const { dir, bad } = repo();
    const outside = tempDir();
    writeFileSync(join(outside, "x.bundle"), readFileSync(join(dir, "bundles/pr-7.bundle")));
    symlinkSync(outside, join(dir, "linked"));
    symlinkSync(join(outside, "x.bundle"), join(dir, "alias.bundle"));
    writeFileSync(join(dir, ".gitignore"), "ignored.bundle\n");
    writeFileSync(join(dir, "ignored.bundle"), "");
    writeFileSync(join(dir, "big.bundle"), Buffer.alloc(1024 * 1024 + 1));
    const cases: [string, string][] = [
      [join(dir, "bundles/pr-7.bundle"), "is absolute; name it relative to the repository root"],
      ["../x.bundle", "leaves the repository"],
      ["linked/x.bundle", "leaves the repository"],
      [".git/x.bundle", "is inside a .git directory, not the working tree"],
      ["alias.bundle", "is not a regular file in the working tree"],
      ["missing.bundle", "is not a regular file in the working tree"],
      ["ignored.bundle", "is ignored by git; the pull request would not ship it"],
      [
        "big.bundle",
        "is 1048577 bytes, more than 1048576 (1 MiB); bundle only the pull request's commits",
      ],
    ];
    const tmp = tempDir();
    for (const [bundle, problem] of cases) {
      const file = proposalFile(proposal(bad, { bundle }));
      expect(propose(dir, tmp, file)).toEqual({
        code: 1,
        stdout: "",
        stderr: refusal(file, [`failsAt.pullRequest.bundle: ${bundle} ${problem}`], STATIC_FIX),
      });
    }
    // A line break would split the printed compare lines: refused before the file is looked at.
    writeFileSync(join(dir, "new\nline.bundle"), "");
    const broken = proposalFile(proposal(bad, { bundle: "new\nline.bundle" }));
    expect(propose(dir, tmp, broken).stderr).toBe(
      refusal(
        broken,
        [
          'failsAt.pullRequest.bundle: "new\\nline.bundle" holds a control character; give the bundle a plain name',
        ],
        STATIC_FIX,
      ),
    );
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("refuses a bundle that does not verify, has no ref of the pull request, or lacks the commit", () => {
    const { dir, bad, stray, ahead, foreign, base } = repo();
    const before = state(dir);
    const tmp = tempDir();
    const run = (commit: string, bundle: string) => {
      const file = proposalFile(proposal(commit, { bundle: `bundles/${bundle}` }));
      return { file, result: propose(dir, tmp, file) };
    };
    const at = (bundle: string) => `failsAt.pullRequest.bundle: bundles/${bundle}`;
    const cases: [string, string, string][] = [
      [
        bad,
        "feature.bundle",
        `${at("feature.bundle")} has no ${REF} (it holds refs/heads/feature)`,
      ],
      [
        stray,
        "two.bundle",
        `failsAt.commit: ${stray} is not ${REF} of the bundle or one of its ancestors`,
      ],
      [
        "f".repeat(40),
        "pr-7.bundle",
        `failsAt.commit: ${"f".repeat(40)} is not ${REF} of the bundle or one of its ancestors`,
      ],
      [
        base,
        "pr-7.bundle",
        `failsAt.commit: ${base} is an ancestor of HEAD; cite it without failsAt.pullRequest`,
      ],
      [foreign, "unrelated.bundle", `failsAt.commit: ${foreign} shares no history with HEAD`],
    ];
    for (const [commit, bundle, problem] of cases) {
      const { file, result } = run(commit, bundle);
      expect(result).toEqual({
        code: 1,
        stdout: "",
        stderr: refusal(file, [problem], pullFix(`bundles/${bundle}`)),
      });
    }
    for (const [bundle, message] of [
      ["junk.bundle", "does not look like a"],
      ["lacking.bundle", `lacks these prerequisite commits: ${stray}`],
    ] as const) {
      const { result } = run(ahead, bundle);
      expect([result.code, result.stderr.split("\n")[1]]).toEqual([
        1,
        expect.stringMatching(new RegExp(`^  ${at(bundle)} does not verify: .*${message}`)),
      ]);
      expect(result.stderr).not.toContain(tmp);
    }
    expect([state(dir), readdirSync(tmp)]).toEqual([before, []]);
  });

  it("refuses a pull request HEAD never merged and a squash closing another ticket", () => {
    const { dir, bad, head } = repo();
    const tmp = tempDir();
    const nine = proposalFile(proposal(bad, { number: 9, bundle: "bundles/pr-9.bundle" }));
    expect(propose(dir, tmp, nine)).toEqual({
      code: 1,
      stdout: "",
      stderr: refusal(
        nine,
        [
          "failsAt.pullRequest.number: no commit of HEAD's first-parent history has a subject ending in (#9), as the pull request's squash merge would",
        ],
        pullFix("bundles/pr-9.bundle", "refs/pull/9/head"),
      ),
    });
    const other = proposalFile(proposal(bad, {}, record(6)));
    expect(propose(dir, tmp, other)).toEqual({
      code: 1,
      stdout: "",
      stderr: refusal(
        other,
        [
          `failsAt.pullRequest.number: ${head}, the squash merge of #7, does not close #6, the ticket of failsAt.source (no line "Closes #6")`,
        ],
        pullFix("bundles/pr-7.bundle"),
      ),
    });
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("ends by a SIGTERM that arrives while git reads the bundle or the cited commit, also with no check run", () => {
    const { dir, bad } = repo();
    // A check file whose place at `bad` lies under the file mistake.txt: refused after `archive`.
    mkdirSync(join(dir, "mistake.txt"));
    writeFileSync(join(dir, "mistake.txt/x"), "c\n");
    const placed = { command: "true", files: ["mistake.txt/x"], setup: null };
    const tmp = tempDir();
    const cases = [
      ["unbundle", proposal(bad), ["--no-run"]],
      ["archive", { ...proposal(bad), check: placed }, []],
    ] as const;
    for (const [word, content, args] of cases) {
      const argv = [BIN, "correct", "propose", proposalFile(content), ...args];
      const path = `${signallingGit(word)}${delimiter}${ENV.PATH ?? ""}`;
      const result = spawnSync(process.execPath, argv, {
        cwd: dir,
        encoding: "utf8",
        env: { ...ENV, TMPDIR: tmp, PATH: path },
      });
      expect([word, result.signal, result.stdout, result.stderr, readdirSync(tmp)]).toEqual([
        word,
        "SIGTERM",
        expect.not.stringMatching(/check not run|refused/),
        "",
        [],
      ]);
    }
  });
});
