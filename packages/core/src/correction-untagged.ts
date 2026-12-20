import type { Correction } from "./correction.ts";

/**
 * Where an added comment line without a workaround tag comes from: the commit, its committer
 * date, the path and 1-based line in that commit, and the `source` a queue row for it carries
 * (the GitHub blob URL of the line, or `<sha>:<path>:<line>` without GitHub), as for a tagged one.
 */
export interface UntaggedIdentity {
  readonly sha: string;
  readonly date: string;
  readonly path: string;
  readonly line: number;
  readonly source: string;
}

/**
 * One added comment line without a workaround tag. `text` is the comment's text only, without
 * marker, delimiters or the code before and after it; `identity` and `row` stay with the caller.
 * `row` is the `unclassified` queue entry it would become (note `workaround comment: comment added
 * in <path>:<line>: <text>`, clipped like a tagged remark, `rule: null`); nothing queues it.
 */
export interface UntaggedCandidate {
  readonly text: string;
  readonly identity: UntaggedIdentity;
  readonly row: Correction;
}

/** The candidates of one commit, in diff order. */
export interface UntaggedCommit {
  readonly sha: string;
  readonly date: string;
  readonly candidates: readonly UntaggedCandidate[];
}

/**
 * The comment syntax of one kind of file: line markers, block delimiters (with the offset after
 * the opener's start where its close may begin: HTML closes `<!-->` and `<!--->`), string quotes,
 * and `verbatim`, code that makes the lines below it text of their own (a heredoc, a YAML block
 * scalar, a `~~~` fence).
 */
interface Syntax {
  readonly lines: readonly string[];
  readonly blocks: readonly (readonly [open: string, close: string, closeFrom: number])[];
  readonly quotes: string;
  readonly verbatim?: RegExp;
}

const SLASH: Syntax = { lines: ["//"], blocks: [["/*", "*/", 2]], quotes: "\"'`" };
const CSS: Syntax = { lines: [], blocks: [["/*", "*/", 2]], quotes: "\"'" };
const HASH: Syntax = {
  lines: ["#"],
  blocks: [],
  quotes: "\"'`",
  verbatim: /<<[-~]?\s*['"]?[A-Za-z_]|(?:^|\s)[|>][-+0-9]*\s*$/,
};
const MARKUP: Syntax = {
  lines: [],
  blocks: [["<!--", "-->", 2]],
  quotes: '"`',
  verbatim: /^\s*~~~/,
};
const DASH: Syntax = { lines: ["--"], blocks: [], quotes: "\"'" };
const SEMI: Syntax = { lines: [";"], blocks: [], quotes: '"' };
const INI: Syntax = { lines: ["#", ";"], blocks: [], quotes: '"' };

const bySuffix = (suffixes: string, syntax: Syntax) =>
  suffixes.split(" ").map((suffix) => [suffix, syntax] as const);

// A marker means a comment only in a language that has it: `//` is Python's floor division, `--`
// a C decrement, `;` a statement end, `#` a CSS selector. Files of other kinds give no candidate.
const SYNTAX_BY_SUFFIX: ReadonlyMap<string, Syntax> = new Map([
  ...bySuffix(
    "js mjs cjs jsx ts mts cts tsx c h cc cpp hpp cs java kt go rs swift scss less",
    SLASH,
  ),
  ...bySuffix("css", CSS),
  ...bySuffix("py sh bash zsh rb pl r yml yaml toml", HASH),
  ...bySuffix("html htm xml svg md", MARKUP),
  ...bySuffix("sql lua hs", DASH),
  ...bySuffix("el lisp clj scm asm", SEMI),
  ...bySuffix("ini", INI),
]);

function syntaxOf(path: string): Syntax | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? null : (SYNTAX_BY_SUFFIX.get(name.slice(dot + 1).toLowerCase()) ?? null);
}

/** A line's comment text, and the close delimiter of a block comment it leaves open. */
interface Projected {
  readonly body: string | null;
  readonly open: string | null;
  /** Whether it leaves a string or other text open whose lines below are no code. */
  readonly verbatim: boolean;
}

/** A comment a marker starts, and the code after its close when it closes on the same line. */
interface Comment {
  readonly body: string | null;
  readonly open: string | null;
  readonly rest: string | null;
}

const NONE: Comment = { body: null, open: null, rest: null };

/** `from` past further copies of the marker's last character (`///`, `/**`, `<!---`). */
function pastRun(text: string, from: number, marker: string): number {
  let end = from;
  while (text.charAt(end) === marker.charAt(marker.length - 1)) end += 1;
  return end;
}

/** `body` without the close delimiter's first character repeated at its end (`* a **`, `- a --`). */
function beforeClose(body: string, close: string): string {
  let end = body.length;
  while (end > 0 && body.charAt(end - 1) === close.charAt(0)) end -= 1;
  return body.slice(0, end);
}

/** The comment starting at `at`, or `null` when no marker of `syntax` starts there. */
function commentAt(text: string, at: number, syntax: Syntax): Comment | null {
  for (const marker of syntax.lines) {
    if (!text.startsWith(marker, at)) continue;
    const from = pastRun(text, at + marker.length, marker);
    // `//x`, `--i`, `;(…)`, `#!`: no space after the marker, so not safely a comment.
    return from === text.length || /\s/.test(text.charAt(from))
      ? { body: text.slice(from), open: null, rest: null }
      : NONE;
  }
  for (const [open, close, closeFrom] of syntax.blocks) {
    if (!text.startsWith(open, at)) continue;
    const from = pastRun(text, at + open.length, open);
    const end = text.indexOf(close, at + closeFrom);
    if (end === -1) return { body: text.slice(from), open: close, rest: null };
    const body = end < from ? "" : beforeClose(text.slice(from, end), close);
    return { body, open: null, rest: text.slice(end + close.length) };
  }
  return null;
}

/** Whether `code` opens a heredoc, block scalar or fence, whose lines below are no code. */
function opensVerbatim(code: string, syntax: Syntax): boolean {
  return syntax.verbatim?.test(code) ?? false;
}

/**
 * The body of a block comment closed on its line, with what the code after the close, `rest`,
 * leaves open: a string (a template literal opened after the close), another block comment.
 */
function closedOnLine(body: string, rest: string, syntax: Syntax): Projected {
  const after = lineComment(rest, syntax);
  return { body, open: after.open, verbatim: after.verbatim };
}

/** A comment found after `codeBefore`, with what the code before and after it leaves open. */
function settle({ body, open, rest }: Comment, codeBefore: string, syntax: Syntax): Projected {
  const line =
    rest === null ? { body, open, verbatim: false } : closedOnLine(body ?? "", rest, syntax);
  return { ...line, verbatim: line.verbatim || opensVerbatim(codeBefore, syntax) };
}

/**
 * The first comment of a line outside a block: a marker outside quotes that starts the line or
 * follows whitespace. A quote left open (`it's`, a Rust lifetime, a regex holding a quote, a
 * multi-line string) hides every marker after it, so the line gives nothing, and the line is
 * `verbatim`, as is one whose code before the comment, or after a block's close on the line,
 * opens a heredoc, block scalar, fence or string.
 */
function lineComment(text: string, syntax: Syntax): Projected {
  let quote: string | null = null;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (quote !== null) {
      if (char === "\\") at += 1;
      else if (char === quote) quote = null;
    } else if (syntax.quotes.includes(char)) {
      quote = char;
    } else if (at === 0 || /\s/.test(text.charAt(at - 1))) {
      const comment = commentAt(text, at, syntax);
      if (comment !== null) return settle(comment, text.slice(0, at), syntax);
    }
  }
  return { body: null, open: null, verbatim: quote !== null || opensVerbatim(text, syntax) };
}

/**
 * A line inside a block comment: its text up to the close, without a leading `*` continuation,
 * and what the code after the close leaves open.
 */
function blockLine(text: string, close: string, syntax: Syntax): Projected {
  const end = text.indexOf(close);
  const raw = end === -1 ? text : beforeClose(text.slice(0, end), close);
  const body = close === "*/" ? raw.replace(/^\s*\*+/, "") : raw;
  if (end === -1) return { body, open: close, verbatim: false };
  return closedOnLine(body, text.slice(end + close.length), syntax);
}

/**
 * A reader of the comment text of one commit's added lines, called in diff order: the trimmed
 * text of the first comment on the line, or `null` when the line holds none, the text has no
 * letter or digit, or its boundaries are not safe to tell from the line and the added lines
 * directly above it in the same file. Conservative lexical limits:
 * - only files whose suffix names a language with a known comment syntax count (`SYNTAX_BY_SUFFIX`);
 * - a line marker needs whitespace after it, and every marker the line start or whitespace before it;
 * - a marker inside quotes, or after a quote the line leaves open, is code;
 * - a block comment's later lines count only while its opener is an added line directly above
 *   them; text after a block's close on the same line is dropped, even another comment;
 * - below a line that leaves a quote open (a multi-line string, a template literal, a backtick
 *   fence) or opens a heredoc, a YAML block scalar or a `~~~` fence, no further line of the run of
 *   added lines gives anything, even after that text ends.
 * What no lexer sees from the added lines alone stays undetected, and its `#`, `//` or `<!--`
 * lines count as comments: a string, fence, heredoc or block scalar opened on an unchanged line,
 * an indented Markdown code block, a single-quoted HTML attribute, an embedded language
 * (`<script>` in HTML, SQL in a string).
 */
export function commentReader(): (path: string, line: number, text: string) => string | null {
  let previous = { path: "", line: 0 };
  let open: string | null = null;
  let verbatim = false;
  return (path, line, text) => {
    if (path !== previous.path || line !== previous.line + 1) {
      open = null;
      verbatim = false;
    }
    previous = { path, line };
    const syntax = syntaxOf(path);
    if (syntax === null || verbatim) return null;
    const projected = open === null ? lineComment(text, syntax) : blockLine(text, open, syntax);
    ({ open, verbatim } = projected);
    const comment = projected.body?.trim() ?? "";
    return /[\p{L}\p{N}]/u.test(comment) ? comment : null;
  };
}
