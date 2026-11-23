import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const BIN = join(resolve(import.meta.dirname, "../../../.."), "packages/cli/src/bin.ts");
const QUEUE = ".trellis/corrections.jsonl";
const PR = "https://github.com/acme/widgets/pull";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trellis-propose-")));
  temps.push(dir);
  return dir;
}

/** No inherited `GIT_*`, no user or system git config, a fixed identity, no discovery above tmp. */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: dirname(realpathSync(tmpdir())),
  GIT_AUTHOR_NAME: "trellis-test",
  GIT_AUTHOR_EMAIL: "trellis-test@example.invalid",
  GIT_COMMITTER_NAME: "trellis-test",
  GIT_COMMITTER_EMAIL: "trellis-test@example.invalid",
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

function trellis(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, "correct", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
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
  git(dir, "init", "-q", "-b", "main");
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
  'fix: correct the proposal or the queue; the rules are in docs/architecture.md, "Correction loop"';

/** The refusal `propose` prints for the proposal at `path` with `problems`. */
const refusal = (path: string, problems: readonly string[]) =>
  [
    `correct propose: ${path}: missing-evidence refused; check not run`,
    ...problems.map((p) => `  ${p}`),
    FIX,
    "",
  ].join("\n");

describe("trellis correct propose", () => {
  it("accepts a valid proposal, names its occurrences, runs and writes nothing", () => {
    const { dir, base, head } = repo();
    const file = proposalFile(
      proposal(base, { check: { ...proposal(base).check, command: "false" } }),
    );
    expect(trellis(dir, "propose", file)).toEqual({
      code: 0,
      stdout: `correct propose: missing-evidence: 2 occurrences (acme/widgets#3, acme/widgets#6); fails at ${base}, an ancestor of HEAD; check not run yet\n`,
      stderr: "",
    });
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
      expect(trellis(dir, "propose", file)).toEqual({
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
    expect(trellis(dir, "propose", file)).toEqual({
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
    const { code, stderr } = trellis(dir, "propose", file);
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
    expect(trellis(dir, "propose", file, "--file", "q.jsonl")).toEqual({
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
    expect(trellis(outside, "propose", "nope.json")).toEqual({
      code: 1,
      stdout: "",
      stderr: "correct propose: cannot read nope.json: no such file\n",
    });
    writeFileSync(join(outside, "bad.json"), "{");
    const bad = trellis(outside, "propose", "bad.json");
    expect([
      bad.code,
      bad.stderr.startsWith("correct propose: bad.json is not valid JSON ("),
    ]).toEqual([1, true]);
    writeFileSync(
      join(outside, "doc.json"),
      JSON.stringify(proposal("a".repeat(40), { level: "doc", class: "dismissed" })),
    );
    expect(trellis(outside, "propose", "doc.json")).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        "correct propose: doc.json is invalid; check not run",
        "  class: is a queue state (unclassified, dismissed), not the class of a mistake",
        "  level: must be one of architecture, type, lint, ci, test (no doc: prose cannot fail at a commit)",
        'fix: correct each named key; the format is in docs/architecture.md, "Correction loop"',
        "",
      ].join("\n"),
    });
    writeFileSync(join(outside, "ok.json"), JSON.stringify(proposal("a".repeat(40))));
    expect(trellis(outside, "propose", "ok.json").stderr).toBe(
      "correct propose: not inside a git repository; run it in the repository whose history the proposal cites\n",
    );
    const { dir, base } = repo();
    writeFileSync(join(dir, QUEUE), `${line("Bad Class", "s")}\n`);
    expect(trellis(dir, "propose", proposalFile(proposal(base))).stderr).toBe(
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
      line("three", `${sha}:.trellis/evidence/2/review.json#finding-1`),
      line("three", `${sha}:.trellis/evidence/2/review.json#finding-4`),
      line("three", "s-3"),
      line("single", `${PR}/8`),
    ];
    writeFileSync(join(dir, "q.jsonl"), `${queue.join("\n")}\n`);
    const reported = new Map(
      trellis(dir, "report", "--file", "q.jsonl")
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
      const { code, stdout, stderr } = trellis(dir, "propose", file, "--file", "q.jsonl");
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
