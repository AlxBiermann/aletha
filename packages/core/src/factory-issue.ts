import { z } from "zod";
import { GithubResponseError } from "./github-snapshot-api.ts";
import { issueLines } from "./github-snapshot.ts";

// The issues and comments the factory writes, as GitHub's REST API lists them. Pure.

/** An issue or a comment on one, and whether someone with a say in the repository wrote it. */
export interface Written {
  readonly number: number | null;
  readonly body: string;
  readonly trusted: boolean;
}

const writtenSchema = z.object({
  number: z.int().positive().optional(),
  body: z.string().nullable(),
  author_association: z.string(),
  user: z.object({ type: z.string() }).nullable(),
  pull_request: z.unknown().optional(),
});

const MEMBERS = ["OWNER", "MEMBER", "COLLABORATOR"];

/**
 * A page of issues or comments, pull requests left out. `trusted`: a bot or a member wrote it. Anyone
 * can open an issue in a public repository, with any first line.
 */
export function parseWritten(json: unknown): Written[] {
  const result = z.array(writtenSchema).safeParse(json);
  if (!result.success) throw new GithubResponseError(issueLines(result.error.issues));
  return result.data
    .filter((entry) => entry.pull_request === undefined)
    .map(({ number, body, author_association: association, user }) => ({
      number: number ?? null,
      // GitHub's form sends CRLF when a person edits.
      body: (body ?? "").replaceAll("\r\n", "\n"),
      trusted: user?.type === "Bot" || MEMBERS.includes(association),
    }));
}

/** The number of the issue or pull request GitHub's answer names. */
export function parseNumber(json: unknown): number {
  const result = z.object({ number: z.int().positive() }).safeParse(json);
  if (result.success) return result.data.number;
  throw new GithubResponseError(issueLines(result.error.issues));
}

const ENTRY = "<!-- aletha:entry -->";
const END = "<!-- aletha:end -->";
/** GitHub takes 65536 characters. */
const BODY_MAX = 60_000;

/** An issue that collects what is unsettled: `body` of the open one, null for none, gives the next. */
export interface Journal {
  readonly title: string;
  readonly body: (open: string | null) => string;
}

/** What `open` holds between its first line and its end, one text per entry. */
function entriesOf(open: string): string[] {
  const [own = ""] = open.slice(open.indexOf("\n") + 1).split(END);
  const [before = "", ...entries] = own.split(ENTRY);
  // Without a mark a person rewrote it: their text stays.
  return (entries.length === 0 ? [before] : entries).map((text) => text.trim()).filter(Boolean);
}

/**
 * The body with `entry` after everything the `open` one holds, once: only the person who closes the
 * issue settles an entry. Too long for GitHub: the oldest ones go, and the body says where they are.
 */
export function withEntry(
  { marker, intro, end }: { marker: string; intro: string; end: string },
  entry: string,
  open: string | null,
): string {
  const text = entry.trim();
  const before = open === null ? [] : entriesOf(open);
  const kept = before.includes(text) ? before : [...before, text];
  let dropped = 0;
  while (kept.length > 1 && kept.join("").length + kept.length * ENTRY.length > BODY_MAX) {
    kept.shift();
    dropped += 1;
  }
  const note = "Older entries are in this issue's edit history.";
  const all = dropped > 0 ? [note, ...kept.filter((known) => known !== note)] : kept;
  const lines = all.flatMap((one) => [ENTRY, one, ""]);
  return `${[marker, intro, "", ...lines, END, end].join("\n")}\n`;
}

export const ATTENTION_LABEL = "aletha-factory";
const ATTENTION_MARKER = "<!-- aletha:factory -->";

/** The issue for what a merge run left in a state only a person can settle. */
export function attentionNotice(problems: readonly string[]): Journal {
  const frame = {
    marker: ATTENTION_MARKER,
    intro: "Merge runs of the factory could not finish something they had begun.",
    end: "Look at each pull request named here, then close this issue.",
  };
  const entry = problems.map((problem) => `- ${problem}`).join("\n");
  return {
    title: "A merge run needs a person",
    body: (open) => withEntry(frame, entry, open),
  };
}

export const isAttentionNotice = (body: string): boolean => body.startsWith(ATTENTION_MARKER);
