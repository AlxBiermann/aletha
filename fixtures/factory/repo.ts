// A scratch repository the factory may act on: a policy with auto-merge on, the automations file, a
// history of merged changes and a metrics snapshot next to it. Shared by the tests and the drivers of
// `aletha factory merge`, `watch` and `revert`.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { initScratchGit } from "../git/scratch.ts";

const DAY_MS = 86_400_000;
const GROUPS = ["aletha/guardrails", "aletha/evidence", "aletha/feature-map"];

/** Auto-merge on by an owner's override; `src/**` is what an agent may change. */
export const factoryPolicy = {
  schema: 1,
  board: { repo: "acme/shop" },
  branchPrefix: "agent/",
  wip: { maxInProgress: 3 },
  protectedPaths: [".aletha/policy.json", "tools/**"],
  codeOwner: "acme-lead",
  agentPaths: ["src/**"],
  autoMerge: {
    enabled: true,
    mode: "poll",
    method: "squash",
    override: { grantedBy: "acme-lead", grantedAt: "2026-01-01", reason: "Fixture." },
  },
};

export const factoryAutomations = {
  schema: 1,
  automations: {
    merge: { enabled: true },
    watch: { enabled: true },
    revert: { enabled: true },
  },
};

export interface FactoryRepo {
  readonly cwd: string;
  /** Git's environment, without the caller's repository variables. */
  readonly env: NodeJS.ProcessEnv;
  readonly now: Date;
  /** Merged changes, one an hour, the last two hours before `now`. Default 25. */
  readonly changes?: number;
  /** How many of the newest changes a later commit reverts. Default 0. */
  readonly reverted?: number;
  readonly policy?: object;
  readonly automations?: object;
}

/** `git` in `cwd` at the time `at`; its trimmed output. */
export function gitAtTime(
  args: readonly string[],
  { cwd, env, at }: { cwd: string; env: NodeJS.ProcessEnv; at: Date },
): string {
  const date = at.toISOString();
  const who = { NAME: "acme", EMAIL: "acme@example.invalid", DATE: date };
  const identity = Object.entries(who).flatMap(([key, value]) => [
    [`GIT_AUTHOR_${key}`, value],
    [`GIT_COMMITTER_${key}`, value],
  ]);
  const own = { ...env, ...Object.fromEntries(identity) };
  const options = { cwd, env: own, encoding: "utf8" as const, stdio: "pipe" as const };
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], options).trim();
}

/** Writes `files` and commits everything; the commit's id. */
export function commitFiles(
  message: readonly string[],
  files: Readonly<Record<string, string>>,
  place: { cwd: string; env: NodeJS.ProcessEnv; at: Date },
): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(place.cwd, path)), { recursive: true });
    writeFileSync(join(place.cwd, path), text);
  }
  gitAtTime(["add", "-A"], place);
  gitAtTime(["commit", "-q", ...message.flatMap((part) => ["-m", part])], place);
  return gitAtTime(["rev-parse", "HEAD"], place);
}

/** One commit on `main` for `git fast-import`; the text of a file, or null to delete it. */
function importCommit(
  mark: number,
  at: Date,
  message: string,
  files: Readonly<Record<string, string | null>>,
): string {
  const data = (text: string) => `data ${String(Buffer.byteLength(text))}\n${text}\n`;
  const who = `acme <acme@example.invalid> ${String(Math.floor(at.getTime() / 1000))} +0000`;
  const changes = Object.entries(files).map(([path, text]) =>
    text === null ? `D ${path}\n` : `M 100644 inline ${path}\n${data(text)}`,
  );
  const from = mark === 1 ? "" : `from :${String(mark - 1)}\n`;
  const head = `commit refs/heads/main\nmark :${String(mark)}\nauthor ${who}\ncommitter ${who}\n`;
  return `${head}${data(message)}${from}${changes.join("")}\n`;
}

/** Creates the repository in `cwd`; the ids of its changes, oldest first, reverts not among them. */
export function createFactoryRepo(repo: FactoryRepo): string[] {
  const { cwd, env, now, changes = 25, reverted = 0 } = repo;
  const total = changes + reverted;
  const time = (index: number) => new Date(now.getTime() - (total - index + 2) * 3_600_000);
  initScratchGit({ cwd, env, quiet: true, branch: "main" });
  const marks = join(cwd, ".git/marks");
  const load = (stream: string): string[] => {
    const args = ["fast-import", "--quiet", `--import-marks-if-exists=${marks}`];
    const options = { cwd, env, input: stream, stdio: "pipe" as const };
    execFileSync("git", [...args, `--export-marks=${marks}`], options);
    return readFileSync(marks, "utf8")
      .trim()
      .split("\n")
      .sort(byMark)
      .map((line) => line.slice(-40));
  };
  const rules = {
    ".aletha/policy.json": JSON.stringify(repo.policy ?? factoryPolicy),
    ".aletha/automations.json": JSON.stringify(repo.automations ?? factoryAutomations),
    ".gitignore": "/.snapshot.json\n/.aletha-verify-pid\n/result.json\n",
  };
  const part = (number: number) => `src/part-${String(number)}.ts`;
  const history = Array.from({ length: changes }, (_, index) => {
    const number = index + 1;
    const files = { [part(number)]: `export const part = ${String(number)};\n` };
    const message = `Change ${String(number)} (#${String(number)})\n`;
    return importCommit(number + 1, time(index), message, files);
  });
  const commits = load([importCommit(1, time(-1), "base\n", rules), ...history].join("")).slice(1);
  const reverts = commits.slice(changes - reverted).map((commit, index) => {
    const number = changes - reverted + index + 1;
    const subject = `Revert "Change ${String(number)}" (#${String(500 + index)})`;
    const message = `${subject}\n\nThis reverts commit ${commit}.\n`;
    const files = { [part(number)]: null };
    return importCommit(changes + index + 2, time(changes + index), message, files);
  });
  if (reverts.length > 0) load(reverts.join(""));
  execFileSync("git", ["reset", "-q", "--hard", "main"], { cwd, env, stdio: "pipe" });
  return commits;
}

const markOf = (line: string) => Number(line.slice(1, line.indexOf(" ")));
const byMark = (a: string, b: string) => markOf(a) - markOf(b);

/** A run of the snapshot with the conclusions of its attempts. */
const run = (id: number, at: string, conclusions: readonly string[]) => ({
  id,
  workflow: ".github/workflows/ci.yml",
  event: "pull_request",
  headSha: id.toString(16).padStart(40, "0"),
  headBranch: "agent/x",
  createdAt: at,
  attempts: conclusions.map((conclusion, index) => ({
    attempt: index + 1,
    conclusion,
    startedAt: at,
    jobs: [],
  })),
});

/**
 * The snapshot of `metrics fetch` for that repository: `days` of it, 40 green CI runs, `flaky` of them
 * only on the second attempt, and the three gate checks plus `also` as required checks.
 */
export function writeFactorySnapshot(
  file: string,
  now: Date,
  options: {
    flaky?: number;
    also?: string[];
    unread?: string[];
    repo?: string;
    hoursOld?: number;
    days?: number;
  } = {},
): void {
  const {
    flaky = 0,
    also = [],
    unread = [],
    repo = "acme/shop",
    hoursOld = 4,
    days = 60,
  } = options;
  const day = (back: number) => new Date(now.getTime() - back * DAY_MS).toISOString();
  const at = `${day(3).slice(0, 10)}T09:00:00Z`;
  const runs = Array.from({ length: 40 }, (_, index) =>
    run(index + 1, at, index < flaky ? ["failure", "success"] : ["success"]),
  );
  const checks = [...GROUPS, ...also].map((context) => ({
    context,
    integrationId: null,
    source: "ruleset",
  }));
  const snapshot = {
    schema: 1,
    repo,
    since: day(days).slice(0, 10),
    fetchedAt: `${new Date(now.getTime() - hoursOld * 3_600_000).toISOString().slice(0, 19)}Z`,
    requiredChecks: { branch: "main", checks, unread },
    pulls: [],
    runs,
  };
  writeFileSync(file, JSON.stringify(snapshot));
}
