import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  UsageFileError,
  evidenceUsagePath,
  parseUsageFile,
  sessionUsage,
  usageLine,
} from "@aletha/core";
import type { UsageHarness } from "@aletha/core";
import { hookObject } from "./codecs.ts";
import type { Harness } from "./codecs.ts";

// At each stop of a session on a ticket branch, `aletha hook stop` appends the session's token
// usage to the ticket's usage file (#256, #635; docs/architecture/usage.md). Recording never
// changes the verdict: whatever goes wrong here records nothing and says so in one stderr line.

/**
 * The stop-input field that names a session file, and the format it is read in: Claude Code's
 * transcript (`transcript_path`) or omp's session file (`session_file`, which the extension
 * sends). Chosen by the field, not by `--harness`, so a launcher that forwards Claude Code's input
 * in omp's verdict format still records it.
 */
const SESSION_FILES: readonly (readonly [string, UsageHarness])[] = [
  ["transcript_path", "claude"],
  ["session_file", "omp"],
];

/** The local usage file of `issue`, for a policy with `"usage": "local"`; git ignores the folder. */
export function localUsagePath(issue: number): string {
  return `.aletha/.cache/usage/${String(issue)}.jsonl`;
}

/** The checked-out ticket and whether the policy keeps its usage local (`"usage": "local"`). */
export interface UsageTicket {
  readonly issue: number;
  readonly local: boolean;
}

export interface RecordUsageOptions {
  readonly harness: Harness;
  /** The harness's stop-hook JSON as read from stdin. */
  readonly stdin: string;
  /** Where the harness ran the hook: a relative session-file path is resolved against it. */
  readonly cwd: string;
  /** The folder the ticket's usage file is under: the state root (with `--local` the local folder). */
  readonly root: string;
  readonly ticket: UsageTicket;
  /** The time of the line. Default: now. */
  readonly now?: Date;
}

/** The session the stop input names: its id, its file and the file's format; null for none. */
function sessionOf(stdin: string): { id: string; file: string; format: UsageHarness } | null {
  const input = hookObject(stdin);
  const id = input.session_id;
  if (typeof id !== "string" || id === "") return null;
  for (const [key, format] of SESSION_FILES) {
    const file = input[key];
    if (typeof file === "string" && file !== "") return { id, file, format };
  }
  return null;
}

/** Compare only this session, but refuse to append to an invalid or foreign usage file. */
function previous(file: string, issue: number, format: UsageHarness, session: string) {
  if (!existsSync(file)) return { models: undefined, separator: "" };
  const text = readFileSync(file, "utf8");
  const line = parseUsageFile(text, issue).find(
    (entry) => entry.harness === format && entry.session === session,
  );
  return { models: line?.models, separator: text !== "" && !text.endsWith("\n") ? "\n" : "" };
}

function message(error: unknown): string {
  if (error instanceof UsageFileError) return error.issues.join("; ");
  return error instanceof Error ? error.message : String(error);
}

/**
 * Appends the session's usage to the usage file of `ticket`: the bundle's `usage.jsonl`, or with
 * a local policy `.aletha/.cache/usage/<N>.jsonl`. Claude Code and omp only (Cursor's and Codex's
 * transcripts are not read). Nothing is written without the session id and its file, for a session
 * that used no tokens, or when the session's totals equal its last line. One append per stop:
 * sessions that stop at the same time keep their lines. Returns the stderr note: "" when it
 * recorded or had nothing to record, else one line.
 */
export function recordUsage(options: RecordUsageOptions): string {
  const { root, ticket } = options;
  if (options.harness !== "claude" && options.harness !== "omp") return "";
  const session = sessionOf(options.stdin);
  if (session === null) return "";
  try {
    const text = readFileSync(resolve(options.cwd, session.file), "utf8");
    const models = sessionUsage(session.format, text);
    if (models.length === 0) return "";
    const path = ticket.local ? localUsagePath(ticket.issue) : evidenceUsagePath(ticket.issue);
    const file = join(root, path);
    const last = previous(file, ticket.issue, session.format, session.id);
    if (JSON.stringify(last.models) === JSON.stringify(models)) return "";
    const at = (options.now ?? new Date()).toISOString();
    const harness = session.format;
    mkdirSync(dirname(file), { recursive: true });
    const line = usageLine({ schema: 1, session: session.id, harness, at, models });
    appendFileSync(file, last.separator + line);
    return "";
  } catch (error) {
    return `hook stop: token usage not recorded: ${message(error)}\n`;
  }
}
