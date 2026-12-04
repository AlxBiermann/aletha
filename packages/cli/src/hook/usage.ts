import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  UsageFileError,
  evidenceUsagePath,
  issueFromBranch,
  parseUsageFile,
  sessionUsage,
  usageLine,
} from "@aletha/core";
import type { ModelUsage, UsageHarness } from "@aletha/core";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import { hookObject } from "./codecs.ts";
import type { Harness } from "./codecs.ts";

// At each stop of a session on a ticket branch, `aletha hook stop` appends the session's token
// usage to the ticket's usage file (#256, #635; docs/architecture/usage.md). Recording never
// changes the verdict: whatever goes wrong here records nothing and says so in one stderr line.

/** Where each harness's stop input names the session file. */
const SESSION_FILE_KEY: Readonly<Record<UsageHarness, string>> = {
  claude: "transcript_path",
  omp: "session_file",
};

/** The local usage file of `issue`, for a policy with `"usage": "local"`; git ignores the folder. */
export function localUsagePath(issue: number): string {
  return `.aletha/.cache/usage/${String(issue)}.jsonl`;
}

export interface RecordUsageOptions {
  readonly harness: Harness;
  /** The harness's stop-hook JSON as read from stdin. */
  readonly stdin: string;
  /** The git work tree's top level. */
  readonly root: string;
  /** Environment of git. */
  readonly env: NodeJS.ProcessEnv;
  /** The time of the line. Default: now. */
  readonly now?: Date;
}

/** What the stop input says about the session: its id and file, or null when it names neither. */
function sessionOf(harness: UsageHarness, stdin: string): { id: string; file: string } | null {
  const input = hookObject(stdin);
  const id = input.session_id;
  const file = input[SESSION_FILE_KEY[harness]];
  if (typeof id !== "string" || id === "" || typeof file !== "string" || file === "") return null;
  return { id, file };
}

/** The issue of the checked-out ticket branch and where its usage goes; null off a ticket branch. */
function target(root: string, env: NodeJS.ProcessEnv): { issue: number; path: string } | null {
  const read = readPolicyFile(join(root, DEFAULT_POLICY_PATH));
  if (!("policy" in read)) return null;
  const head = spawnSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  if (head.status !== 0) return null;
  const issue = issueFromBranch(head.stdout.trim(), read.policy.branchPrefix);
  if (issue === null) return null;
  const local = read.policy.usage === "local";
  return { issue, path: local ? localUsagePath(issue) : evidenceUsagePath(issue) };
}

/** The models of the session's last line in the usage file at `file`, or null when it has none. */
function lastModels(file: string, harness: UsageHarness, session: string): ModelUsage[] | null {
  if (!existsSync(file)) return null;
  const line = parseUsageFile(readFileSync(file, "utf8")).find(
    (entry) => entry.harness === harness && entry.session === session,
  );
  return line?.models ?? null;
}

function message(error: unknown): string {
  if (error instanceof UsageFileError) return error.issues.join("; ");
  return error instanceof Error ? error.message : String(error);
}

/**
 * Appends the session's usage to the usage file of the checked-out ticket: the bundle's
 * `usage.jsonl`, or with `"usage": "local"` in the policy `.aletha/.cache/usage/<N>.jsonl`. Claude
 * Code names its transcript in `transcript_path`, omp's extension its session file in
 * `session_file`; Cursor and Codex are not read. Nothing is written off a ticket branch, without
 * both the session id and its file, for a session that used no tokens, or when the session's
 * totals equal its last line. One append per stop: sessions that stop at the same time keep their
 * lines. Returns the stderr note: "" when it recorded or had nothing to record, else one line.
 */
export function recordUsage(options: RecordUsageOptions): string {
  const { harness, root } = options;
  if (harness !== "claude" && harness !== "omp") return "";
  const session = sessionOf(harness, options.stdin);
  if (session === null) return "";
  try {
    const goal = target(root, options.env);
    if (goal === null) return "";
    const models = sessionUsage(harness, readFileSync(session.file, "utf8"));
    if (models.length === 0) return "";
    const file = join(root, goal.path);
    const last = lastModels(file, harness, session.id);
    if (JSON.stringify(last) === JSON.stringify(models)) return "";
    const at = (options.now ?? new Date()).toISOString();
    const text = usageLine({ schema: 1, session: session.id, harness, at, models });
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, text);
    return "";
  } catch (error) {
    return `hook stop: token usage not recorded: ${message(error)}\n`;
  }
}
