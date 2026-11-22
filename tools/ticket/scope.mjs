// `## Scope` of a ticket (#158): the paths its PR will change, one backticked glob per bullet, and
// the transition for tickets filed before the grammar reached `main`. Pure; no IO.
//
// The parsed Scope is the ticket's promise, read by tools that plan work; nothing compares a PR's
// changed files with it (docs/architecture.md, "Ticket tracker").
import { UNSUPPORTED_GLOB } from "../lib/glob.mjs";

/** The format every non-blank line of `## Scope` follows. */
export const SCOPE_FORMAT = '"- `<glob>` [note]"';
/**
 * The file whose first commit on `origin/main` marks when the grammar applies: an issue created
 * before that commit keeps a Scope that does not parse. A later move of this file does not move
 * the cut-off; git history of the path stays.
 */
export const SCOPE_GRAMMAR_FILE = "tools/ticket/scope.mjs";

// `- ` at the start of the line, a code span (the glob), then optionally whitespace and a note.
const BULLET = /^- `([^`]+)`(?:\s+(.*?))?\s*$/;
const SHARED = /^shared:\s*/;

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
 * The entries of a `## Scope` section's text: `{ entries: [{ glob, shared, note }], errors }`.
 * Every non-blank line must be a bullet `- \`<glob>\` [note]`; a note starting with `shared:`
 * marks an append-only seam. At least one bullet is required; a bare `none` is refused.
 */
export function parseScope(text) {
  if (text.trim() === "none") {
    const error = `"## Scope" is "none"; list the paths the PR changes as ${SCOPE_FORMAT} lines`;
    return { entries: [], errors: [error] };
  }
  const entries = [];
  const errors = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const { entry, error } = parseLine(line);
    if (entry) entries.push(entry);
    else errors.push(error);
  }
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
