import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { createTask, readTasks } from "./store.ts";

/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const LOCAL_POLICY = readFileSync(
  join(REPO_ROOT, "fixtures/policy/cases/valid/tracker-local-without-board.json"),
  "utf8",
);

const READY = `# Export the report as CSV

## Goal

Users can export a report as CSV.

## Proof criteria

- [ ] **P1** The export writes one row per entry: \`npm test -- export\` exits 0.

## Scope

- \`src/export/**\` new

## Blocked by

none

## Playbook

feature
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-task-")));
  dirs.push(dir);
  return dir;
}

/**
 * Without inherited `GIT_*`, `GITHUB_ACTIONS` and `GITHUB_HEAD_REF` (in GitHub Actions the latter
 * names this repo's PR branch, which `aletha evidence` would take for the temp repo's), with a
 * fixed identity, and with a temp `ALETHA_HOME`.
 */
function envWith(home: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith("GIT_") && key !== "GITHUB_ACTIONS" && key !== "GITHUB_HEAD_REF",
      ),
    ),
    ALETHA_HOME: home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "aletha-test",
    GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
    GIT_COMMITTER_NAME: "aletha-test",
    GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
  };
}

function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

interface Repo {
  readonly tree: string;
  readonly env: NodeJS.ProcessEnv;
  /** A folder outside the repository for the task files to file. */
  readonly inbox: string;
  /** `.aletha/tasks` of the local folder. */
  readonly tasks: string;
}

/**
 * A repository without Aletha files (one commit on `main`) and its local folder under a temp
 * `ALETHA_HOME` with a local policy, built by hand where `aletha local path` names it. The task
 * files to file lie outside the repository, in `inbox`.
 */
function localRepo(): Repo {
  const env = envWith(join(temp(), "home"));
  const tree = join(temp(), "app");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/app.js"), "export {};\n");
  initScratchGit({ cwd: tree, env, quiet: true, branch: "main" });
  git(tree, env, "add", "-A");
  git(tree, env, "commit", "-q", "-m", "base");
  const named = runCli(["local", "path"], { cwd: tree, env }).stderr;
  const folder = /no local folder \((.+)\);/.exec(named)?.[1];
  if (folder === undefined) throw new Error(`aletha local path named no folder: ${named}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  writeFileSync(join(folder, ".aletha/policy.json"), LOCAL_POLICY);
  const inbox = temp();
  return { tree, env, inbox, tasks: join(folder, ".aletha/tasks") };
}

/** Writes `text` as `name` in the inbox and returns its path. */
function inboxFile(repo: Repo, name: string, text: string): string {
  const path = join(repo.inbox, name);
  writeFileSync(path, text);
  return path;
}

function task(repo: Repo, ...args: string[]) {
  return runCli(["task", ...args], { cwd: join(repo.tree, "src"), env: repo.env });
}

const record = (repo: Repo, id: number): Record<string, unknown> =>
  JSON.parse(readFileSync(join(repo.tasks, `${String(id)}.json`), "utf8")) as Record<
    string,
    unknown
  >;

const status = (repo: Repo) =>
  git(repo.tree, repo.env, "status", "--porcelain", "--untracked-files=all");

/** Files the requirement `#1` and the Ready task `#2` sliced from it. */
function fileTwo(repo: Repo): void {
  const requirement = inboxFile(
    repo,
    "req.md",
    "# Reports can be exported\n\nAs CSV, later PDF.\n",
  );
  expect(task(repo, "new", requirement)).toMatchObject({ status: 0, stdout: "#1\n" });
  const ready = inboxFile(repo, "ready.md", READY);
  const args = ["new", ready, "--status", "Ready", "--priority", "P1", "--size", "S"];
  expect(task(repo, ...args, "--parent", "1")).toMatchObject({ status: 0, stdout: "#2\n" });
}

describe("aletha task store", () => {
  it("local task scratch tree stays clean", SLOW, () => {
    const repo = localRepo();
    const { tree, env } = repo;
    expect(git(tree, env, "config", "--local", "--get", "gc.auto").trim()).toBe("0");
    expect(git(tree, env, "config", "--local", "--get", "maintenance.auto").trim()).toBe("false");
    expect(git(tree, env, "branch", "--show-current").trim()).toBe("main");
    expect(status(repo)).toBe("");
    expect(existsSync(join(tree, ".aletha"))).toBe(false);
  });

  it(
    "store: new numbers tasks from 1, writes both files into the local folder and leaves the work tree clean",
    SLOW,
    () => {
      const repo = localRepo();
      fileTwo(repo);
      expect(readdirSync(repo.tasks).sort()).toEqual(["1.json", "1.md", "2.json", "2.md"]);
      expect(readFileSync(join(repo.tasks, "1.md"), "utf8")).toBe(
        "# Reports can be exported\n\nAs CSV, later PDF.\n",
      );
      expect(readFileSync(join(repo.tasks, "2.md"), "utf8")).toBe(READY);
      expect(record(repo, 1)).toMatchObject({
        schema: 1,
        id: 1,
        status: "Backlog",
        priority: null,
        size: null,
        parent: null,
        needsHuman: false,
        question: null,
        branch: null,
      });
      expect(record(repo, 2)).toMatchObject({
        id: 2,
        status: "Ready",
        priority: "P1",
        size: "S",
        parent: 1,
      });
      expect(Date.parse(String(record(repo, 2).createdAt))).not.toBeNaN();
      expect(existsSync(join(repo.tree, ".aletha"))).toBe(false);
      expect(status(repo)).toBe("");
    },
  );

  it("store: list, show and set read the tasks and change their fields", SLOW, () => {
    const repo = localRepo();
    fileTwo(repo);
    expect(task(repo, "list")).toMatchObject({
      status: 0,
      stdout:
        "#1  Backlog  -  -  Reports can be exported\n#2  Ready  P1  S  Export the report as CSV\n",
    });
    expect(task(repo, "list", "--status", "Ready").stdout).toBe(
      "#2  Ready  P1  S  Export the report as CSV\n",
    );
    expect(task(repo, "list", "--status", "Done").stdout).toBe("no Done tasks\n");
    const shown = task(repo, "show", "2");
    expect(shown.status).toBe(0);
    expect(shown.stdout.replace(/created \S+/, "created <time>")).toBe(
      `#2 Export the report as CSV\nstatus Ready, priority P1, size S, parent #1, created <time>\nfile: ${join(repo.tasks, "2.md")}\n\n${READY.slice(READY.indexOf("## Goal"))}`,
    );
    expect(task(repo, "set", "#1", "--priority", "P0", "--size", "M")).toMatchObject({
      status: 0,
      stdout: "#1  Backlog  P0  M  Reports can be exported\n",
    });
    writeFileSync(
      join(repo.tasks, "2.json"),
      JSON.stringify({
        ...record(repo, 2),
        status: "Backlog",
        needsHuman: true,
        question: "CSV or TSV?",
      }),
    );
    expect(task(repo, "list", "--status", "Backlog").stdout).toContain(
      "#2  Backlog  P1  S  Export the report as CSV  (waits for you)\n",
    );
    expect(task(repo, "show", "2").stdout).toContain(", waits for you: CSV or TSV?\n");
    expect(task(repo, "set", "2", "--status", "Ready").status).toBe(0);
    expect(record(repo, 2)).toMatchObject({ status: "Ready", needsHuman: false, question: null });
    expect(readdirSync(repo.tasks).sort()).toEqual(["1.json", "1.md", "2.json", "2.md"]);
    expect(status(repo)).toBe("");
  });

  it(
    "store: new refuses an open task with the same title and unknown fields, writing nothing",
    SLOW,
    () => {
      const repo = localRepo();
      fileTwo(repo);
      const again = inboxFile(repo, "again.md", "# Export the report as CSV\n");
      expect(task(repo, "new", again)).toMatchObject({
        status: 1,
        stderr: "task: #2 is open with the same title: Export the report as CSV\n",
      });
      expect(task(repo, "new", again, "--parent", "9").stderr).toBe("task: there is no task #9\n");
      expect(task(repo, "new", again, "--priority", "P5").stderr).toBe(
        'task: unknown priority "P5"; known: P0, P1, P2\n',
      );
      expect(task(repo, "new", again, "--size", "XXL").stderr).toBe(
        'task: unknown size "XXL"; known: XS, S, M, L, XL\n',
      );
      const untitled = inboxFile(repo, "untitled.md", "Export\n");
      expect(task(repo, "new", untitled).stderr).toBe(
        `task: ${untitled} has no title line "# <title>" as its first line\n`,
      );
      expect(readdirSync(repo.tasks).sort()).toEqual(["1.json", "1.md", "2.json", "2.md"]);
    },
  );

  it("store: In progress and Done are never set by hand", SLOW, () => {
    const repo = localRepo();
    fileTwo(repo);
    expect(task(repo, "set", "2", "--status", "In progress")).toMatchObject({
      status: 1,
      stderr: "task: In progress is never set by hand; aletha task start <N> sets it\n",
    });
    expect(task(repo, "set", "2", "--status", "Done").stderr).toBe(
      "task: Done is never set by hand; aletha task done sets it\n",
    );
    expect(task(repo, "new", inboxFile(repo, "x.md", "# X\n"), "--status", "Done").status).toBe(1);
    expect(task(repo, "set", "2").stderr).toBe("task: set needs --status, --priority or --size\n");
    expect(record(repo, 2)).toMatchObject({ status: "Ready" });
  });

  it("store: the status of a task that is In progress or Done is not set by hand", SLOW, () => {
    const repo = localRepo();
    fileTwo(repo);
    for (const [status, by] of [
      ["In progress", "is In progress; use aletha task block or aletha task done"],
      ["Done", "is Done; its status is not set by hand"],
    ] as const) {
      const started = { ...record(repo, 2), status, branch: "work/2-export" };
      writeFileSync(join(repo.tasks, "2.json"), JSON.stringify(started));
      for (const target of ["Backlog", "Ready"]) {
        expect(task(repo, "set", "2", "--status", target)).toMatchObject({
          status: 1,
          stderr: `task: #2 ${by}\n`,
        });
      }
      expect(record(repo, 2)).toEqual(started);
    }
    expect(task(repo, "set", "2", "--priority", "P0").status).toBe(0);
    expect(record(repo, 2)).toMatchObject({ status: "Done", priority: "P0" });
  });

  it(
    "store: a run that read the folder before another filed its task takes the next number",
    SLOW,
    () => {
      const repo = localRepo();
      const stale = readTasks(repo.tasks);
      fileTwo(repo);
      const late = {
        schema: 1 as const,
        status: "Backlog" as const,
        priority: null,
        size: null,
        parent: null,
        needsHuman: false,
        question: null,
        branch: null,
        createdAt: new Date().toISOString(),
      };
      const filed = { title: "Late", body: "", record: late };
      expect(createTask(repo.tasks, stale, filed)).toBe(3);
      expect(task(repo, "show", "3").stdout).toMatch(/^#3 Late\n/);
    },
  );

  // Root ignores file modes, so the file would stay readable there.
  it.skipIf(process.getuid?.() === 0)(
    "store: a task file that cannot be read is named, not a crash",
    SLOW,
    () => {
      const repo = localRepo();
      fileTwo(repo);
      chmodSync(join(repo.tasks, "1.md"), 0o000);
      const result = task(repo, "list");
      chmodSync(join(repo.tasks, "1.md"), 0o644);
      expect(result).toMatchObject({ status: 1, stdout: "" });
      expect(result.stderr).toMatch(/^task: .*\/1\.md: cannot be read: EACCES/);
    },
  );

  it(
    "store: every command refuses a stray entry, a record that does not parse and a half-written task",
    SLOW,
    () => {
      const repo = localRepo();
      fileTwo(repo);
      const file = inboxFile(repo, "x.md", "# X\n");
      const commands = [["list"], ["show", "1"], ["set", "1", "--size", "L"], ["new", file]];
      const refusedBy = (line: string) => {
        for (const args of commands) {
          expect(task(repo, ...args), args.join(" ")).toMatchObject({
            status: 1,
            stderr: `${line}\n`,
          });
        }
      };
      writeFileSync(join(repo.tasks, "notes.txt"), "");
      refusedBy(`task: ${join(repo.tasks, "notes.txt")}: not a task file (<N>.md or <N>.json)`);
      rmSync(join(repo.tasks, "notes.txt"));
      writeFileSync(join(repo.tasks, "2.json"), JSON.stringify({ ...record(repo, 2), id: 7 }));
      refusedBy(`task: ${join(repo.tasks, "2.json")}: id: must be 2, the number of its file`);
      rmSync(join(repo.tasks, "2.json"));
      refusedBy(`task: ${join(repo.tasks, "2.md")}: has no record 2.json`);
      rmSync(join(repo.tasks, "2.md"));
      writeFileSync(join(repo.tasks, "3.json"), JSON.stringify({ ...record(repo, 1), id: 3 }));
      refusedBy(`task: ${join(repo.tasks, "3.json")}: has no body 3.md`);
      expect(readdirSync(repo.tasks).sort()).toEqual(["1.json", "1.md", "3.json"]);
      expect(record(repo, 1)).toMatchObject({ size: null });
    },
  );

  it("refuses a repository whose tracker is not local, and a folder outside git", SLOW, () => {
    const repo = localRepo();
    mkdirSync(join(repo.tree, ".aletha"));
    const board = { owner: "example", number: 1, repo: "example/app" };
    const tracker = { adapter: "github-project" };
    const policy = { ...(JSON.parse(LOCAL_POLICY) as object), tracker, board };
    writeFileSync(join(repo.tree, ".aletha/policy.json"), JSON.stringify(policy));
    expect(task(repo, "list")).toMatchObject({
      status: 1,
      stderr:
        "task: this repository's tracker is github-project; aletha task works on the local tracker\n",
    });
    writeFileSync(join(repo.tree, ".aletha/policy.json"), "{");
    expect(task(repo, "list").stderr).toMatch(
      /^task: cannot read the policy .*\.aletha\/policy\.json: /,
    );
    const outside = temp();
    expect(runCli(["task", "list"], { cwd: outside, env: repo.env })).toMatchObject({
      status: 1,
      stderr: `task: not in a git work tree: ${outside}\n`,
    });
  });
});

describe("aletha task: not ready", () => {
  it(
    "not ready: a Ready task whose body lacks proof criteria is refused and no file is written",
    SLOW,
    () => {
      const repo = localRepo();
      const body = READY.replace(/## Proof criteria\n\n.*\n/, "");
      const path = inboxFile(repo, "noproof.md", body);
      expect(task(repo, "new", path, "--status", "Ready")).toMatchObject({
        status: 1,
        stderr: `task: ${path} is not ready: section "## Proof criteria" is missing\n`,
      });
      expect(existsSync(repo.tasks)).toBe(false);
      expect(task(repo, "new", path)).toMatchObject({ status: 0, stdout: "#1\n" });
      expect(task(repo, "set", "1", "--status", "Ready")).toMatchObject({
        status: 1,
        stderr: 'task: #1 is not ready: section "## Proof criteria" is missing\n',
      });
      expect(record(repo, 1)).toMatchObject({ status: "Backlog" });
    },
  );

  it("not ready: each broken rule is named with its line in the task file", SLOW, () => {
    const repo = localRepo();
    const path = inboxFile(
      repo,
      "broken.md",
      READY.replace("- [ ] **P1**", "- [ ] P1").replace("feature", "refactor"),
    );
    expect(task(repo, "new", path, "--status", "Ready")).toMatchObject({
      status: 1,
      stderr: [
        `task: ${path} is not ready: line 9: "## Proof criteria" line "- [ ] P1 The export writes one row per entry: \`npm test -- export\` exits 0." does not match "- [ ] **P<n>** <behavior>"`,
        `task: ${path} is not ready: line 21: "## Playbook" must be one of feature, bugfix, chore; got "refactor"`,
        "",
      ].join("\n"),
    });
    expect(existsSync(repo.tasks)).toBe(false);
  });
});

const PREFIX = (JSON.parse(LOCAL_POLICY) as { branchPrefix: string }).branchPrefix;
const BRANCH = `${PREFIX}2-export-the-report-as-csv`;

/** The local folder of `repo`. */
const folderOf = (repo: Repo): string => join(repo.tasks, "../..");

const head = (repo: Repo): string =>
  git(repo.tree, repo.env, "rev-parse", "--abbrev-ref", "HEAD").trim();

/** What a refused `start` must leave as it was: task files, criteria, branches, HEAD, `.git/config`. */
function snapshot(repo: Repo): string {
  const tasks = readdirSync(repo.tasks)
    .sort()
    .map((name) => `${name}\n${readFileSync(join(repo.tasks, name), "utf8")}`);
  const evidence = join(folderOf(repo), ".aletha/evidence");
  return [
    ...tasks,
    existsSync(evidence) ? readdirSync(evidence, { recursive: true }).join(",") : "no evidence",
    git(repo.tree, repo.env, "branch", "--list"),
    readFileSync(join(repo.tree, ".git/config"), "utf8"),
    status(repo),
  ].join("\n---\n");
}

describe("aletha task next and start", () => {
  it(
    "start: opens the branch from the policy's base, freezes the criteria, marks the task In progress, and a second start resumes it",
    SLOW,
    () => {
      const repo = localRepo();
      fileTwo(repo);
      const config = readFileSync(join(repo.tree, ".git/config"), "utf8");
      const base = git(repo.tree, repo.env, "rev-parse", "main").trim();
      expect(task(repo, "next")).toMatchObject({
        status: 0,
        stdout: "start: #2 Export the report as CSV\n",
      });
      const started = task(repo, "start", "2");
      const file = join(folderOf(repo), ".aletha/evidence/2/criteria.json");
      expect(started.stdout).toMatch(
        new RegExp(`^criteria frozen now: [0-9a-f]{12} \\(${file}\\)\n`),
      );
      expect(started).toMatchObject({
        status: 0,
        stdout: expect.stringMatching(`started: #2 on ${BRANCH}\n$`) as unknown,
      });
      expect(head(repo)).toBe(BRANCH);
      expect(git(repo.tree, repo.env, "rev-parse", "HEAD").trim()).toBe(base);
      const criteria =
        "- [ ] **P1** The export writes one row per entry: `npm test -- export` exits 0.";
      const frozen = readFileSync(file, "utf8");
      expect(JSON.parse(frozen)).toEqual({
        schema: 1,
        issue: 2,
        hash: createHash("sha256").update(criteria, "utf8").digest("hex"),
        criteria,
        frozenAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown,
        changes: [],
      });
      expect(record(repo, 2)).toMatchObject({ status: "In progress", branch: BRANCH });
      expect(task(repo, "next").stdout).toBe(`continue: #2 Export the report as CSV (${BRANCH})\n`);

      // Resumed from another branch with reworded criteria: the frozen ones stay.
      git(repo.tree, repo.env, "switch", "-q", "main");
      const body = join(repo.tasks, "2.md");
      writeFileSync(
        body,
        readFileSync(body, "utf8").replace("one row per entry", "one row per item"),
      );
      expect(task(repo, "start", "2")).toMatchObject({
        status: 0,
        stdout: expect.stringMatching(`\\(${file}\\)\nresumed: #2 on ${BRANCH}\n$`) as unknown,
      });
      expect(head(repo)).toBe(BRANCH);
      expect(readFileSync(file, "utf8")).toBe(frozen);
      expect(readFileSync(join(repo.tree, ".git/config"), "utf8")).toBe(config);
      expect(existsSync(join(repo.tree, ".aletha"))).toBe(false);
      expect(status(repo)).toBe("");
    },
  );

  it(
    "start: aletha evidence run on the new branch records a proof without further setup",
    SLOW,
    () => {
      const repo = localRepo();
      fileTwo(repo);
      expect(task(repo, "start", "2").status).toBe(0);
      writeFileSync(join(repo.tree, "src/export.js"), "export const rows = 1;\n");
      git(repo.tree, repo.env, "add", "-A");
      git(repo.tree, repo.env, "commit", "-q", "-m", "export");
      const run = runCli(["evidence", "run", "P1", "the export works", "--", "true"], {
        cwd: repo.tree,
        env: repo.env,
      });
      expect(run).toMatchObject({ status: 0 });
      const bundle = JSON.parse(
        readFileSync(join(folderOf(repo), ".aletha/evidence/2/evidence.json"), "utf8"),
      ) as { issue: number; runs: { id: string }[] };
      expect(bundle).toMatchObject({ issue: 2, runs: [{ id: "P1" }] });
      expect(status(repo)).toBe("");
    },
  );

  it(
    "start refuses an unknown task, a Backlog task, a body the lint refuses and an open blocker, changing nothing",
    SLOW,
    () => {
      const repo = localRepo();
      fileTwo(repo);
      const blocked = inboxFile(
        repo,
        "blocked.md",
        READY.replace("Export the report", "Import the report").replace("\nnone\n", "\n#2\n"),
      );
      expect(task(repo, "new", blocked, "--status", "Ready").stdout).toBe("#3\n");
      const before = snapshot(repo);
      expect(task(repo, "start", "9")).toMatchObject({
        status: 1,
        stderr: "task: there is no task #9\n",
      });
      expect(task(repo, "start", "1")).toMatchObject({
        status: 1,
        stderr: "task: #1 cannot be started: it is Backlog; set it Ready first\n",
      });
      expect(task(repo, "start", "3")).toMatchObject({
        status: 1,
        stderr: "task: #3 is blocked by #2 (Ready); each must be Done first\n",
      });
      const body = join(repo.tasks, "2.md");
      const text = readFileSync(body, "utf8");
      writeFileSync(body, text.replace("feature", "refactor"));
      expect(task(repo, "start", "2")).toMatchObject({
        status: 1,
        stderr:
          'task: #2 is not ready: line 21: "## Playbook" must be one of feature, bugfix, chore; got "refactor"\n',
      });
      writeFileSync(body, text);
      expect(snapshot(repo)).toBe(before);
      expect(head(repo)).toBe("main");
    },
  );

  it(
    "start refuses a full WIP limit, a dirty work tree, a missing base and an existing branch, changing nothing",
    SLOW,
    () => {
      const repo = localRepo();
      fileTwo(repo);
      const other = inboxFile(
        repo,
        "other.md",
        READY.replace("Export the report", "Import the report"),
      );
      expect(task(repo, "new", other, "--status", "Ready").stdout).toBe("#3\n");

      git(repo.tree, repo.env, "branch", BRANCH);
      let before = snapshot(repo);
      expect(task(repo, "start", "2")).toMatchObject({
        status: 1,
        stderr: `task: the branch ${BRANCH} exists already; delete it (git branch -D ${BRANCH}) or keep its work elsewhere first\n`,
      });
      expect(snapshot(repo)).toBe(before);
      git(repo.tree, repo.env, "branch", "-D", BRANCH);

      const policyFile = join(folderOf(repo), ".aletha/policy.json");
      writeFileSync(policyFile, LOCAL_POLICY.replace('"refs/heads/main"', '"refs/heads/trunk"'));
      before = snapshot(repo);
      expect(task(repo, "start", "2")).toMatchObject({
        status: 1,
        stderr: `task: the base refs/heads/trunk cannot be found; create it, or name another ref as base in ${policyFile}\n`,
      });
      expect(snapshot(repo)).toBe(before);
      writeFileSync(policyFile, LOCAL_POLICY);

      writeFileSync(join(repo.tree, "notes.txt"), "draft\n");
      before = snapshot(repo);
      expect(task(repo, "start", "2")).toMatchObject({
        status: 1,
        stderr:
          "task: the work tree has uncommitted changes (notes.txt); commit or stash them first\n",
      });
      expect(snapshot(repo)).toBe(before);
      rmSync(join(repo.tree, "notes.txt"));
      writeFileSync(join(repo.tree, "src/app.js"), "export const changed = 1;\n");
      expect(task(repo, "start", "2")).toMatchObject({
        status: 1,
        stderr:
          "task: the work tree has uncommitted changes (src/app.js); commit or stash them first\n",
      });
      git(repo.tree, repo.env, "checkout", "--", "src/app.js");

      const criteria = join(folderOf(repo), ".aletha/evidence/2/criteria.json");
      mkdirSync(join(criteria, ".."), { recursive: true });
      writeFileSync(criteria, "{");
      expect(task(repo, "start", "2")).toMatchObject({ status: 1 });
      expect(task(repo, "start", "2").stderr).toMatch(new RegExp(`^task: ${criteria}: .*JSON`));
      writeFileSync(criteria, JSON.stringify({ schema: 1, issue: 3 }));
      expect(task(repo, "start", "2").stderr).toMatch(
        new RegExp(`^task: ${criteria}: issue: must be 2\n`),
      );
      const otherCriteria = "- [ ] **P1** Something else: `true` exits 0.";
      const hash = createHash("sha256").update(otherCriteria, "utf8").digest("hex");
      const stale = {
        schema: 1,
        issue: 2,
        hash,
        criteria: otherCriteria,
        frozenAt: "2026-12-01",
        changes: [],
      };
      writeFileSync(criteria, JSON.stringify(stale));
      expect(task(repo, "start", "2")).toMatchObject({
        status: 1,
        stderr: `task: ${criteria} holds other criteria than #2 (frozen 2026-12-01, ${hash.slice(0, 12)}); delete it to freeze the current ones\n`,
      });
      expect(head(repo)).toBe("main");
      rmSync(criteria);

      expect(task(repo, "start", "2").status).toBe(0);
      git(repo.tree, repo.env, "switch", "-q", "main");
      before = snapshot(repo);
      expect(task(repo, "start", "3")).toMatchObject({
        status: 1,
        stderr: "task: the WIP limit (wip.maxInProgress 1) is reached by #2; finish one first\n",
      });
      expect(snapshot(repo)).toBe(before);
      expect(head(repo)).toBe("main");
    },
  );
});

function gate(repo: Repo, checks: object[]): void {
  writeFileSync(join(folderOf(repo), ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));
}

function started(): Repo {
  const repo = localRepo();
  fileTwo(repo);
  expect(task(repo, "start", "2").status).toBe(0);
  writeFileSync(join(repo.tree, "src/export.js"), "export const rows = 1;\n");
  git(repo.tree, repo.env, "add", "-A");
  git(repo.tree, repo.env, "commit", "-q", "-m", "export");
  gate(repo, [{ id: "source", run: "test -f src/app.js" }]);
  return repo;
}

function capture(repo: Repo, command: string, id = "P1"): void {
  const args = ["evidence", "run", id, "check the report", "--", command];
  expect(runCli(args, { cwd: repo.tree, env: repo.env })).toMatchObject({ status: 0 });
}

function refused(repo: Repo, ...args: string[]): string {
  const result = task(repo, "done", ...args);
  expect(result.status).toBe(1);
  expect(record(repo, 2)).toMatchObject({ status: "In progress" });
  expect(record(repo, 1)).toMatchObject({ status: "Backlog" });
  return result.output;
}

describe("aletha task done", () => {
  it(
    "verifies the same local commit twice, running every proof and both phases each time",
    SLOW,
    () => {
      const repo = started();
      const log = join(repo.inbox, "log");
      repo.env.REPORT_LOG = log;
      capture(repo, 'grep -q rows src/export.js && echo P1 >> "$REPORT_LOG"');
      capture(repo, 'echo P8 >> "$REPORT_LOG"', "P8");
      gate(repo, [
        { id: "lint", phase: "static", run: 'echo lint >> "$REPORT_LOG"', files: ["elsewhere/**"] },
        { id: "test", phase: "exec", run: 'echo test >> "$REPORT_LOG"' },
      ]);
      const refs = git(repo.tree, repo.env, "show-ref");
      const verified = `verified: #2 on ${BRANCH}: 2 proof(s), gate green\nnext: the branch is local and unmerged; push it the way your team does\noptional: aletha task pr publishes the branch and proof output on GitHub\n`;
      for (const attempt of [1, 2]) {
        const result = task(repo, "done");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(verified);
        expect(readFileSync(log, "utf8")).toBe("P1\nP8\n" + "P1\nP8\nlint\ntest\n".repeat(attempt));
        expect(record(repo, 2)).toMatchObject({ status: "Done", branch: BRANCH });
        expect(head(repo)).toBe(BRANCH);
        expect(git(repo.tree, repo.env, "show-ref")).toBe(refs);
        expect(status(repo)).toBe("");
      }
      gate(repo, [{ id: "later", run: "exit 1" }]);
      expect(task(repo, "done").status).toBe(1);
      expect(record(repo, 2)).toMatchObject({ status: "Done" });
    },
  );

  it("done refuses other branches, detached HEAD and an unstarted task", SLOW, () => {
    const repo = started();
    git(repo.tree, repo.env, "switch", "-q", "main");
    expect(refused(repo)).toContain("aletha task start <N>");
    git(repo.tree, repo.env, "switch", "-q", "--detach");
    expect(refused(repo)).toContain("aletha task start <N>");
    for (const id of ["1", "2", "99"]) {
      git(repo.tree, repo.env, "switch", "-q", "-c", `${PREFIX}${id}-other`);
      expect(refused(repo)).toContain(`aletha task start ${id}`);
    }
  });

  it(
    "done refuses dirty files before criteria, then missing and edited frozen records",
    SLOW,
    () => {
      const repo = started();
      const file = join(folderOf(repo), ".aletha/evidence/2/criteria.json");
      const frozen = JSON.parse(readFileSync(file, "utf8")) as object;
      rmSync(file);
      writeFileSync(join(repo.tree, "notes"), "draft");
      writeFileSync(join(repo.tree, "src/app.js"), "changed");
      expect(refused(repo)).toMatch(/notes.*src\/app.js.*commit|src\/app.js.*notes.*commit/);
      git(repo.tree, repo.env, "add", "-A");
      git(repo.tree, repo.env, "commit", "-q", "-m", "notes");
      expect(refused(repo)).toContain(`missing ${file}`);
      writeFileSync(file, JSON.stringify({ ...frozen, criteria: "tampered" }));
      expect(refused(repo, "--criteria-changed", "new wording")).toContain(
        "frozen record was edited",
      );
    },
  );

  it("done refuses every missing proof by id before running even a stored proof", SLOW, () => {
    const repo = started();
    writeFileSync(
      join(repo.tasks, "2.md"),
      READY.replace("## Scope", "- [x] **P7** Empty input.\n- [ ] **P8** Totals.\n\n## Scope"),
    );
    const out = refused(repo, "--criteria-changed", "include empty reports and totals");
    for (const id of ["P1", "P7", "P8"]) expect(out).toContain(`aletha evidence run ${id}`);
    capture(repo, 'test ! -f "$ALETHA_HOME/stop"');
    writeFileSync(join(folderOf(repo), "../stop"), "");
    const partial = refused(repo);
    expect(partial).toContain("aletha evidence run P7");
    expect(partial).toContain("aletha evidence run P8");
    expect(partial).not.toContain("P1");
  });

  it("done refuses a failed re-run, including an extra proof, before the gate", SLOW, () => {
    const repo = started();
    capture(repo, "test -f src/export.js");
    capture(repo, 'test ! -f "$ALETHA_HOME/fail"', "P9");
    writeFileSync(join(folderOf(repo), "../fail"), "");
    gate(repo, [{ id: "unexpected", run: "exit 1" }]);
    const output = refused(repo);
    expect(output).toContain("proof re-run failed: P9");
    expect(output).not.toContain("gate: RED");
    rmSync(join(folderOf(repo), "../fail"));
    gate(repo, [{ id: "evidence", use: "aletha/evidence" }]);
    expect(task(repo, "done").status).toBe(0);
    const bundle = JSON.parse(
      readFileSync(join(folderOf(repo), ".aletha/evidence/2/evidence.json"), "utf8"),
    ) as unknown;
    expect(bundle).toMatchObject({
      runs: [
        { id: "P1", exitCode: 0 },
        { id: "P9", exitCode: 0 },
      ],
    });
  });

  it("done refuses the proof that dirties the tree before a later proof can hide it", SLOW, () => {
    const repo = started();
    capture(repo, 'if test -f "$ALETHA_HOME/write"; then echo dirty >> src/app.js; fi');
    capture(repo, "test -f src/app.js", "P2");
    writeFileSync(join(folderOf(repo), "../write"), "");
    const output = refused(repo);
    expect(output).toContain("P1 changed the work tree (src/app.js); inspect the changes");
    expect(output).not.toContain("P2");
    expect(status(repo)).toContain("src/app.js");
  });

  it(
    "done refuses a red gate with the report, including unfiltered static and exec rows",
    SLOW,
    () => {
      const repo = started();
      capture(repo, "test -f src/export.js");
      gate(repo, [
        { id: "format", phase: "static", files: ["docs/**"], run: "echo bad-format; exit 1" },
        { id: "integration", phase: "exec", run: "echo bad-test; exit 1" },
      ]);
      const output = refused(repo);
      expect(output).toContain("bad-format");
      expect(output).toContain("bad-test");
      expect(output).toContain("gate: RED (format, integration)");
      rmSync(join(folderOf(repo), ".aletha/gate.json"));
      expect(refused(repo)).toContain("gate.json");
    },
  );

  it(
    "criteria changed: requires both hashes and a reason, records once, ignores ticks",
    SLOW,
    () => {
      const repo = started();
      capture(repo, "test -f src/export.js");
      const file = join(folderOf(repo), ".aletha/evidence/2/criteria.json");
      const before = readFileSync(file, "utf8");
      const frozen = JSON.parse(before) as { hash: string; criteria: string };
      const body = join(repo.tasks, "2.md");
      const changed = READY.replace("per entry", "per item");
      writeFileSync(body, changed);
      const criteria = frozen.criteria.replace("per entry", "per item");
      const hash = createHash("sha256").update(criteria).digest("hex");
      const out = refused(repo);
      for (const text of [frozen.hash, hash, "--criteria-changed"]) expect(out).toContain(text);
      expect(refused(repo, "--criteria-changed", " ")).toContain("--criteria-changed");
      writeFileSync(body, changed.replace("**P1**", "P1"));
      expect(refused(repo, "--criteria-changed", "wrong syntax")).toContain("does not match");
      expect(readFileSync(file, "utf8")).toBe(before);
      writeFileSync(body, changed);
      const reason = "use the item terminology";
      expect(task(repo, "done", "--criteria-changed", reason).status).toBe(0);
      const recorded = readFileSync(file, "utf8");
      expect(JSON.parse(recorded)).toEqual({
        ...frozen,
        criteria,
        hash,
        originalHash: frozen.hash,
        verified: expect.any(Object) as unknown,
        changes: [{ at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown, hash, reason }],
      });
      writeFileSync(body, changed.replace("[ ]", "[X]"));
      expect(task(repo, "done").status).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(recorded);
    },
  );

  it("closes the parent only when the last sibling is Done", SLOW, () => {
    const repo = started();
    const other = inboxFile(repo, "pdf.md", READY.replaceAll("CSV", "PDF"));
    expect(task(repo, "new", other, "--status", "Ready", "--parent", "1").stdout).toBe("#3\n");
    capture(repo, "test -f src/export.js");
    expect(task(repo, "done").status).toBe(0);
    expect(record(repo, 1)).toMatchObject({ status: "Backlog" });
    expect(task(repo, "start", "3").status).toBe(0);
    capture(repo, "test -f src/app.js");
    expect(task(repo, "done").status).toBe(0);
    expect(record(repo, 1)).toMatchObject({ status: "Done" });
    expect(record(repo, 3)).toMatchObject({ status: "Done" });
  });
});

describe("aletha task in a work tree that keeps its Aletha files", () => {
  it(
    "done ignores its own local tracker writes on repeat, not changes to source files",
    SLOW,
    () => {
      const repo = localRepo();
      mkdirSync(join(repo.tree, ".aletha"));
      writeFileSync(join(repo.tree, ".aletha/policy.json"), LOCAL_POLICY);
      writeFileSync(
        join(repo.tree, ".aletha/gate.json"),
        JSON.stringify({ schema: 1, checks: [{ id: "app", run: "test -f src/app.js" }] }),
      );
      git(repo.tree, repo.env, "add", "-A");
      git(repo.tree, repo.env, "commit", "-q", "-m", "policy");
      const tracked = { ...repo, tasks: join(repo.tree, ".aletha/tasks") };
      fileTwo(tracked);
      expect(task(tracked, "start", "2").status).toBe(0);
      capture(tracked, "test -f src/app.js");
      writeFileSync(join(tracked.tasks, "2.md"), READY.replace("per entry", "per item"));
      writeFileSync(join(repo.tree, "src/app.js"), "export const app = 1;");
      expect(refused(tracked)).toContain("src/app.js");
      git(repo.tree, repo.env, "commit", "-q", "-am", "change app");
      expect(task(tracked, "done", "--criteria-changed", "call entries items").status).toBe(0);
      expect(task(tracked, "done").status).toBe(0);
      expect(record(tracked, 2)).toMatchObject({ status: "Done" });
    },
  );

  it(
    "start: the task store and the frozen criteria in the work tree do not count as changes",
    SLOW,
    () => {
      const repo = localRepo();
      mkdirSync(join(repo.tree, ".aletha"));
      writeFileSync(join(repo.tree, ".aletha/policy.json"), LOCAL_POLICY);
      git(repo.tree, repo.env, "add", "-A");
      git(repo.tree, repo.env, "commit", "-q", "-m", "policy");
      const ready = inboxFile(repo, "ready.md", READY);
      expect(task(repo, "new", ready, "--status", "Ready").stdout).toBe("#1\n");
      const branch = `${PREFIX}1-export-the-report-as-csv`;
      expect(task(repo, "start", "1").stdout).toMatch(`started: #1 on ${branch}\n`);
      expect(existsSync(join(repo.tree, ".aletha/evidence/1/criteria.json"))).toBe(true);
      git(repo.tree, repo.env, "switch", "-q", "main");
      expect(task(repo, "start", "1")).toMatchObject({
        status: 0,
        stdout: expect.stringMatching(`resumed: #1 on ${branch}\n$`) as unknown,
      });
      writeFileSync(join(repo.tree, "notes.txt"), "draft\n");
      expect(task(repo, "start", "1").stderr).toBe(
        "task: the work tree has uncommitted changes (notes.txt); commit or stash them first\n",
      );
    },
  );
});
