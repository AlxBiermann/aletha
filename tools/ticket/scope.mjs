// `## Scope` of a ticket (#158): the paths its PR will change, one backticked glob per bullet, and
// the transition for tickets filed before the grammar reached `main`. Pure; no IO.
//
// The parsed Scope is the ticket's promise, read by tools that plan work; `ship` reports the
// changed files outside it and never refuses for them (docs/architecture/ticket-tracker.md).
import { UNSUPPORTED_GLOB, firstMatch } from "../lib/glob.mjs";

/** The format every non-blank line of `## Scope` follows. */
const SCOPE_FORMAT = '"- `<glob>` [note]"';
/**
 * The file whose first commit on `origin/main` marks when the grammar applies: an issue created
 * before that commit keeps a Scope that does not parse. A later move of this file does not move
 * the cut-off; git history of the path stays.
 */
export const SCOPE_GRAMMAR_FILE = "tools/ticket/scope.mjs";

// `- ` at the start of the line, a code span (the glob), then optionally whitespace and a note.
const BULLET = /^- `([^`]+)`(?:\s+(.*?))?\s*$/;
const SHARED = /^shared:\s*/;
const CODE_SPAN = /`([^`]+)`/g;

/** Why `glob` is not a repo-relative pattern of the supported subset, or null. */
function globProblem(glob) {
  if (/\s/.test(glob)) return "contains whitespace";
  const char = UNSUPPORTED_GLOB.exec(glob)?.[0];
  if (char !== undefined) return `uses unsupported "${char}"; only *, ? and ** are supported`;
  if (glob.startsWith("/")) return 'starts with "/"; paths are relative to the repo root';
  const segments = glob.split("/");
  if (segments.includes("")) return "has an empty segment";
  const dots = segments.find((segment) => segment === "." || segment === "..");
  if (dots !== undefined) return `has a "${dots}" segment`;
  return null;
}

/** One Scope entry `{ glob, shared, note }` of `line`, or the error naming the line. */
function parseLine(line) {
  const match = BULLET.exec(line);
  if (!match) return { error: `"## Scope" line "${line}" is not ${SCOPE_FORMAT}` };
  const glob = match[1];
  const problem = globProblem(glob);
  if (problem !== null) return { error: `"## Scope" glob "${glob}" ${problem}` };
  const rest = match[2] ?? "";
  const shared = SHARED.test(rest);
  return { entry: { glob, shared, note: shared ? rest.replace(SHARED, "") : rest } };
}

/**
 * Whether code span `span` of a note reads as a repo path: a glob of the supported subset with a
 * `/` whose first segment is one of `topLevel`, the names at the repo root. A rule id
 * (`aletha/no-swallowed-catch`), a package (`@aletha/core`), a path relative to something else
 * (`references/x.md`) or a file name without a directory (`package.json`) is no repo path.
 */
function readsAsRepoPath(span, topLevel) {
  return span.includes("/") && globProblem(span) === null && topLevel.has(span.split("/")[0]);
}

/**
 * The first repo path (`readsAsRepoPath`) `note` names that none of `globs` overlaps, or undefined.
 * Overlap, not containment, excuses a span: a note naming a glob such as a feature map's `covers`
 * (`packages/core/src/level*`) next to a bullet for one file it matches adds nothing unseen.
 */
function uncoveredPath(note, globs, topLevel) {
  return [...note.matchAll(CODE_SPAN)]
    .map(([, span]) => span)
    .find(
      (span) => readsAsRepoPath(span, topLevel) && !globs.some((glob) => globsOverlap(glob, span)),
    );
}

/**
 * The errors of the `bullets` (`{ line, entry }`) of one Scope whose note names a second path
 * (#991): a repo path no glob of that Scope overlaps, so `ship` and the overlap check never see it.
 */
function secondPathErrors(bullets, topLevel) {
  const globs = bullets.map(({ entry }) => entry.glob);
  return bullets.flatMap(({ line, entry }) => {
    const span = uncoveredPath(entry.note, globs, topLevel);
    if (span === undefined) return [];
    return [
      `"## Scope" line "${line}" names a second path "${span}" in its note. Fix: one path per bullet`,
    ];
  });
}

/**
 * The entries of a `## Scope` section's text: `{ entries: [{ glob, shared, note }], errors }`.
 * Every non-blank line must be a bullet `- \`<glob>\` [note]`; a note starting with `shared:`
 * marks an append-only seam. At least one bullet is required; a bare `none` is refused.
 * `topLevel` (a Set of the names at the repo root; the lint passes it) also refuses a note naming
 * a second path (`secondPathErrors`); without it, as `ship` and the overlap check read a Scope, a
 * ticket already in flight keeps the entries it started with.
 */
export function parseScope(text, { topLevel = null } = {}) {
  if (text.trim() === "none") {
    const error = `"## Scope" is "none"; list the paths the PR changes as ${SCOPE_FORMAT} lines`;
    return { entries: [], errors: [error] };
  }
  const bullets = [];
  const errors = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const { entry, error } = parseLine(line);
    if (entry) bullets.push({ line, entry });
    else errors.push(error);
  }
  const entries = bullets.map(({ entry }) => entry);
  if (topLevel !== null) errors.push(...secondPathErrors(bullets, topLevel));
  if (entries.length === 0 && errors.length === 0) {
    errors.push(`"## Scope" needs at least one line like ${SCOPE_FORMAT}`);
  }
  return { entries, errors };
}

/**
 * Whether an issue created at `createdAt` predates the Scope grammar, which reached `main` at
 * `since` (ISO 8601; null: not yet, or unknown). Fails open for the queue: an unknown or
 * unreadable time counts as before.
 */
export function predatesScopeGrammar(createdAt, since) {
  if (since === null || !createdAt) return true;
  return !(Date.parse(createdAt) >= Date.parse(since));
}

/**
 * The notice `lint` and `start` print for issue `n` of `repo` filed before the grammar, whose
 * `## Scope` text `scope` does not parse; null when it parses or is empty (lint reports that).
 */
export function legacyScopeNotice(n, scope, repo) {
  if (scope.trim() === "") return null;
  const { errors } = parseScope(scope);
  if (errors.length === 0) return null;
  return `#${n}: notice: "## Scope" predates the Scope grammar (${errors[0]}); accepted as written. Rewrite it as ${SCOPE_FORMAT} bullets: gh issue edit ${n} -R ${repo} --body-file <file>`;
}

/**
 * `ship`'s Scope report (#196): of `files` (the files the branch changes), the ones that no glob
 * of the ticket's `## Scope` text `scope` matches, read as `start`'s overlap check reads it
 * (`parseScope`, `tools/lib/glob.mjs`'s subset, case ignored). `evidenceDir` (`bundleDir`: the
 * bundle `ship` commits itself, with or without a trailing `/`) is always in Scope. Returns
 * `{ outside, lines }`: those files and the lines `ship` prints, one per file; a missing Scope
 * section or one that does not parse (a legacy prose one) is not compared, and one line says so.
 * A report only: it changes nothing about the merge path.
 */
export function scopeReport({ files, scope, evidenceDir }) {
  if (scope === undefined) {
    return {
      outside: [],
      lines: ['ship: outside Scope not checked: the ticket has no "## Scope"'],
    };
  }
  const { entries, errors } = parseScope(scope);
  if (errors.length > 0) {
    const why = `${errors[0]}; this ticket's Scope is not in the bullet grammar`;
    return { outside: [], lines: [`ship: outside Scope not checked: ${why}`] };
  }
  const globs = [`${evidenceDir.replace(/\/$/, "")}/**`, ...entries.map((entry) => entry.glob)];
  const outside = files.filter((file) => firstMatch(file, globs) === null);
  return { outside, lines: outside.map((file) => `ship: outside Scope: ${file}`) };
}

// Overlap (#160): whether two globs of `tools/lib/glob.mjs`'s subset can match one common path.
// Each glob is a regular language, so this is decided exactly: a search over pairs of positions in
// the two patterns, first over segments (where `**` is the star), then over the characters of two
// segments (where `*` is the star). Case is ignored as glob.mjs's `i` flag ignores it. It errs
// towards "overlaps" in one corner only: a `**` segment also matches zero segments at the end, so
// `a/**` overlaps `a`, which glob.mjs's `a/**` does not match.

/** The positions one step of the search reaches from `[i, j]` in sequences `a` and `b`. */
function steps({ a, b, star, compatible }, i, j) {
  const next = [];
  // A star either matches nothing more (drop it) or absorbs one item of the other side (keep it).
  if (a[i] === star) next.push([i + 1, j], [i, j + 1]);
  if (b[j] === star) next.push([i, j + 1], [i + 1, j]);
  if (next.length === 0 && i < a.length && j < b.length && compatible(a[i], b[j])) {
    next.push([i + 1, j + 1]);
  }
  return next.filter(([x, y]) => x <= a.length && y <= b.length);
}

/** Whether sequences `a` and `b` can both produce one common string (`star`: the wildcard item). */
function sequencesOverlap(a, b, star, compatible) {
  const search = { a, b, star, compatible };
  const seen = new Set();
  const stack = [[0, 0]];
  while (stack.length > 0) {
    const [i, j] = stack.pop();
    if (i === a.length && j === b.length) return true;
    const key = `${i},${j}`;
    if (seen.has(key)) continue;
    seen.add(key);
    stack.push(...steps(search, i, j));
  }
  return false;
}

/**
 * A character as a regular expression with the `i` flag and without `u` compares it (ECMAScript
 * Canonicalize): upper case, unless that is no single code unit or maps a non-ASCII character to
 * ASCII.
 */
function fold(char) {
  const upper = char.toUpperCase();
  if (upper.length !== 1) return char;
  if (char.charCodeAt(0) >= 128 && upper.charCodeAt(0) < 128) return char;
  return upper;
}

/** Two characters of a segment pattern: `?` is any one character, else literals equal by `fold`. */
const sameCharacter = (x, y) => x === "?" || y === "?" || fold(x) === fold(y);

/** Whether two segment patterns (no `/`; `*` and `?`) can match one common segment. */
const sameSegment = (x, y) => sequencesOverlap(x.split(""), y.split(""), "*", sameCharacter);

/** Whether globs `a` and `b` can match one common path; case is ignored as glob.mjs does. */
export function globsOverlap(a, b) {
  return sequencesOverlap(a.split("/"), b.split("/"), "**", sameSegment);
}

/**
 * The pairs `{ a, b }` of Scope entries (from `parseScope`) of lists `a` and `b` whose globs
 * overlap. Two `shared` entries never count: they are append-only seams; `shared` against a plain
 * entry does.
 */
export function scopeOverlap(a, b) {
  const pairs = [];
  for (const left of a) {
    for (const right of b) {
      if (left.shared && right.shared) continue;
      if (globsOverlap(left.glob, right.glob)) pairs.push({ a: left, b: right });
    }
  }
  return pairs;
}
