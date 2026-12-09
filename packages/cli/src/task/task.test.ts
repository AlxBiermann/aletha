import { spawnSync } from "node:child_process";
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
import { runCli } from "../testing/index.ts";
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

/** Without inherited `GIT_*`, with a fixed identity, and with a temp `ALETHA_HOME`. */
function envWith(home: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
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
  git(tree, env, "init", "-q", "-b", "main");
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
      ["In progress", "is In progress; its status changes only by aletha task start and done"],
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
