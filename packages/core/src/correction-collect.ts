import { UNCLASSIFIED } from "./correction.ts";
import type { Correction } from "./correction.ts";

/** Tags that mark a workaround when they directly follow a comment marker. */
export const WORKAROUND_TAGS = ["HACK", "WORKAROUND", "XXX", "FIXME"] as const;

/**
 * The note prefix of each kind of signal `collect` queues: the class of a collected entry is
 * `unclassified`, so the note's first words say where it came from. Later sources add theirs here.
 */
export const SIGNAL_PREFIXES = {
  revert: "revert: ",
  "workaround comment": "workaround comment: ",
} as const;

// A tag directly after a comment marker that starts the line or follows whitespace (`//`, `#`,
// `/*`, `<!--`, `--`, `;`), so trailing comments count too, or after a `*` plus whitespace that
// starts the line (a block comment's continuation). A tag word elsewhere in a line (prose,
// Markdown emphasis, a product, a string, a regex) is not a workaround comment.
const TAGGED_COMMENT = new RegExp(
  `(?:^\\s*\\*\\s+|(?:^|\\s)(?://+|#+|/\\*+|<!--|--|;+)\\s*)(${WORKAROUND_TAGS.join("|")})\\b`,
);
const REVERT_BODY = /^This reverts commit [0-9a-f]{7,64}\b/m;
const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const NOTE_MAX = 200;

/** A commit on the collected branch: `%H`, `%cs` (committer date), `%s` and `%b` of `git log`. */
export interface CollectedCommit {
  readonly sha: string;
  readonly date: string;
  readonly subject: string;
  readonly body: string;
}

/**
 * A tagged comment line added by a commit: path, 1-based line in the new file, tag, and the
 * remark after the tag (without leading `:`, `-` and spaces, and without a trailing block or HTML
 * comment end; empty when there is none). The remark may hold a further tagged marker.
 */
export interface AddedComment {
  readonly path: string;
  readonly line: number;
  readonly tag: string;
  readonly remark: string;
}

/** A GitHub repository, from the `origin` remote URL. */
export interface GithubRepo {
  readonly owner: string;
  readonly repo: string;
}

/**
 * Parses `git log -z --format=%H%x1f%cs%x1f%s%x1f%b` output: NUL between commits, unit separators
 * between the fields.
 */
export function parseCommitLog(output: string): CollectedCommit[] {
  return output
    .split("\0")
    .filter((record) => record.trim() !== "")
    .map((record) => {
      const [sha = "", date = "", subject = "", ...body] = record.replace(/^\n/, "").split("\x1f");
      return { sha, date, subject, body: body.join("\x1f") };
    });
}

/** A revert: subject `Revert "…"` (git and GitHub) or body `This reverts commit <sha>`. */
export function isRevertCommit({ subject, body }: CollectedCommit): boolean {
  return subject.startsWith('Revert "') || REVERT_BODY.test(body);
}

/** Decodes a C-quoted path of git output (`"a\tb"`, `"\303\251"`); other paths as they are. */
export function unquoteGitPath(path: string): string {
  if (!(path.length >= 2 && path.startsWith('"') && path.endsWith('"'))) return path;
  const simple: Record<string, string> = {
    a: "\x07",
    b: "\b",
    t: "\t",
    n: "\n",
    v: "\v",
    f: "\f",
    r: "\r",
    '"': '"',
    "\\": "\\",
  };
  // Octal escapes are UTF-8 bytes: collect them as %XX and decode the whole name at once.
  const encoded = path
    .slice(1, -1)
    .replace(
      /\\([0-7]{3})|\\(.)|([^\\]+)/gsu,
      (_, octal?: string, escaped?: string, plain?: string) => {
        if (octal !== undefined) return `%${parseInt(octal, 8).toString(16).padStart(2, "0")}`;
        if (escaped !== undefined) return encodeURIComponent(simple[escaped] ?? escaped);
        return encodeURIComponent(plain ?? "");
      },
    );
  try {
    return decodeURIComponent(encoded);
  } catch {
    return path;
  }
}

/** The path of a `+++ ` diff header line, or `null` for `/dev/null` (a deleted file). */
function newPath(header: string): string | null {
  const raw = header.slice(4);
  if (raw === "/dev/null") return null;
  // Unquoted names with a space get a trailing tab (for GNU patch); a real tab is always quoted.
  const path = unquoteGitPath(raw.startsWith('"') ? raw : raw.replace(/\t$/, ""));
  return path.startsWith("b/") ? path.slice(2) : path;
}

/**
 * Tagged comment lines added in `git diff-tree -p -U0 --src-prefix=a/ --dst-prefix=b/` output.
 * Hunks are read by their line counts, so a content line that looks like a header stays content.
 */
export function addedWorkaroundComments(diff: string): AddedComment[] {
  const comments: AddedComment[] = [];
  const lines = diff.split("\n");
  let path: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i] ?? "";
    if (header.startsWith("diff ")) path = null;
    else if (header.startsWith("+++ ")) path = newPath(header);
    const hunk = HUNK_HEADER.exec(header);
    if (hunk === null) continue;
    let oldLeft = Number(hunk[1] ?? "1");
    let newLeft = Number(hunk[3] ?? "1");
    let line = Number(hunk[2]);
    while ((oldLeft > 0 || newLeft > 0) && i + 1 < lines.length) {
      i += 1;
      const content = lines[i] ?? "";
      if (content.startsWith("\\")) continue; // `\ No newline at end of file`
      if (content.startsWith("-")) {
        oldLeft -= 1;
      } else if (content.startsWith("+")) {
        const match = TAGGED_COMMENT.exec(content.slice(1));
        const tag = match?.[1];
        if (path !== null && match !== null && tag !== undefined) {
          const remark = content
            .slice(1 + match.index + match[0].length)
            .replace(/\s*(?:\*\/|-->)\s*$/, "")
            .replace(/^[\s:-]+/, "")
            .trimEnd();
          comments.push({ path, line, tag, remark });
        }
        line += 1;
        newLeft -= 1;
      } else {
        oldLeft -= 1;
        newLeft -= 1;
        line += 1;
      }
    }
  }
  return comments;
}

/** The GitHub repository of a remote URL (https, ssh or scp form), or `null` for another host. */
export function githubRepo(remoteUrl: string): GithubRepo | null {
  const match =
    /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|[^@/:]+@github\.com:)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(
      remoteUrl.trim(),
    );
  if (match === null) return null;
  const [, owner = "", repo = ""] = match;
  return { owner, repo };
}

/**
 * `text` cut to `NOTE_MAX` characters (with an ellipsis), then before its first tagged marker and
 * trailing `:` and spaces; `fallback` when nothing remains. The note thus never holds a workaround
 * comment (the `source` keeps the path as it is: a path that holds one still does).
 */
function safeNote(text: string, fallback: string): string {
  const clipped = text.length <= NOTE_MAX ? text : `${text.slice(0, NOTE_MAX - 1)}…`;
  const tagged = TAGGED_COMMENT.exec(clipped);
  const note = clipped.slice(0, tagged?.index).replace(/[\s:]+$/, "");
  return note === "" ? fallback : note;
}

/**
 * The `unclassified` queue entry for a revert commit; `source` is its GitHub URL, or its SHA
 * without GitHub; the note is `revert: ` and the subject.
 */
function revertCorrection(commit: CollectedCommit, github: GithubRepo | null): Correction {
  const source =
    github === null
      ? commit.sha
      : `https://github.com/${github.owner}/${github.repo}/commit/${commit.sha}`;
  return {
    date: commit.date,
    class: UNCLASSIFIED,
    source,
    note: SIGNAL_PREFIXES.revert + safeNote(commit.subject.trim(), `revert commit ${commit.sha}`),
    rule: null,
  };
}

/**
 * The `unclassified` queue entry for a workaround comment a commit added; `source` is the GitHub
 * blob URL of the line at that commit, or `<sha>:<path>:<line>` without GitHub; the note is
 * `workaround comment: ` and what the comment says.
 */
function workaroundCorrection(
  commit: CollectedCommit,
  comment: AddedComment,
  github: GithubRepo | null,
): Correction {
  const line = String(comment.line);
  const path = comment.path.split("/").map(encodeURIComponent).join("/");
  const source =
    github === null
      ? `${commit.sha}:${comment.path}:${line}`
      : `https://github.com/${github.owner}/${github.repo}/blob/${commit.sha}/${path}#L${line}`;
  return {
    date: commit.date,
    class: UNCLASSIFIED,
    source,
    note:
      SIGNAL_PREFIXES["workaround comment"] +
      safeNote(
        `${comment.tag} comment added in ${comment.path}:${line}${comment.remark === "" ? "" : `: ${comment.remark}`}`,
        `${comment.tag} comment added`,
      ),
    rule: null,
  };
}

/**
 * Queue entries for `commits` (oldest first) whose committer date is `since` or later, all of
 * class `unclassified`: per revert commit one entry noted `revert: …`, then one entry noted
 * `workaround comment: …` per tagged comment line it added outside `skipPaths` (the queue files,
 * which quote collected comments). `diffOf(sha)` returns the commit's `git diff-tree -p -U0`
 * output; it is called only for commits in range.
 */
export function collectCorrections(
  commits: readonly CollectedCommit[],
  since: string,
  diffOf: (sha: string) => string,
  github: GithubRepo | null,
  skipPaths: ReadonlySet<string>,
): Correction[] {
  return commits
    .filter(({ date }) => date >= since)
    .flatMap((commit) => [
      ...(isRevertCommit(commit) ? [revertCorrection(commit, github)] : []),
      ...addedWorkaroundComments(diffOf(commit.sha))
        .filter(({ path }) => !skipPaths.has(path))
        .map((comment) => workaroundCorrection(commit, comment, github)),
    ]);
}
