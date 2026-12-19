// Fixed-date Git histories shared by the changes and summary CLI tests.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";

/** Data rows of fixture CSV whose fields need no quoting. */
const csvCells = (stdout: string) =>
  stdout
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => line.split(","));

/** No inherited Git variables, user or system config, or discovery above the temp dirs. */
function gitEnvironment(): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: dirname(realpathSync(tmpdir())),
    GIT_AUTHOR_NAME: "aletha-test",
    GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
    GIT_COMMITTER_NAME: "aletha-test",
    GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
  };
}

export function metricsHistory() {
  const temps: string[] = [];
  function cleanup() {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  }

  function tempDir(): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-metrics-")));
    temps.push(dir);
    return dir;
  }

  const ENV = gitEnvironment();

  function tempRepo(): string {
    const dir = tempDir();
    initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
    return dir;
  }

  function git(
    cwd: string,
    args: readonly string[],
    date = "2026-11-01T10:00:00Z",
    input?: string,
  ) {
    const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
      input,
      env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  }

  /** Writes `files` in `dir`, commits them all at `date`, returns the SHA. */
  function commit(dir: string, message: string, date: string, files: Record<string, string> = {}) {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", message], date);
    return git(dir, ["rev-parse", "HEAD"]);
  }

  return {
    ENV,
    advisory,
    bundle,
    cleanup,
    commit,
    csvCells,
    git,
    tempDir,
    tempRepo,
    usage,
    withUsage,
  };
}

/** The files of a bundle for `issue` with one run; `extra` adds files to its folder. */
function bundle(
  issue: number,
  run: Record<string, unknown> = {},
  extra: string[] = [],
  root = ".aletha/evidence/",
) {
  const dir = `${root}${String(issue)}/`;
  const json = {
    schema: 1,
    issue,
    runs: [
      {
        id: "P1",
        claim: "it works",
        command: "true",
        expectExit: 0,
        exitCode: 0,
        transcript: `${dir}P1.txt`,
        sourceHash: "b".repeat(64),
        ...run,
      },
    ],
  };
  return {
    [`${dir}evidence.json`]: `${JSON.stringify(json, null, 2)}\n`,
    [`${dir}P1.txt`]: "$ true\n",
    ...Object.fromEntries(extra.map((name) => [`${dir}${name}`, "x\n"])),
  };
}

/** Change the record as well as usage: usage alone is not a changed bundle. */
function withUsage(issue: number, text: string, claim: string, exitCode = 0) {
  return {
    ...bundle(issue, { claim, exitCode }),
    [`.aletha/evidence/${String(issue)}/usage.jsonl`]: text,
  };
}

function advisory(issue: number, id: number, input: number | null = 6, output = 1) {
  const callId = `12345678-9abc-4def-8123-${String(id).padStart(12, "0")}`;
  const dispatch = { schema: 2, callId, issue, at: "2026-11-01T08:00:00Z", provider: "local" };
  const measurement =
    input === null
      ? { measurement: "unknown" }
      : { measurement: "measured", model: "kev-1", input, output };
  return `${JSON.stringify({ ...dispatch, ...measurement })}\n`;
}

/** One usage file line: session `session`, one model with `input` tokens plus 110 more. */
function usage(session: string, input: number, cost: number | null, model = "opus") {
  return `${JSON.stringify({
    schema: 1,
    session,
    harness: "omp",
    at: "2026-11-01T08:00:00.000Z",
    models: [{ model, input, output: 10, cacheRead: 100, cacheWrite: 0, cost }],
  })}\n`;
}
