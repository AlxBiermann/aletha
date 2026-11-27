// The agent's summary for the owner (`.aletha/evidence/<N>/summary.md`) and the top of the PR body
// `ship` builds from it: lint, parse, the owner's to-dos, and the one-line heads of the evidence
// and review sections. Pure; no IO.
import { SUMMARY_FILE, summaryPath } from "../lib/evidence-bundle.mjs";
import { SEVERITIES, reviewRequired } from "../review.mjs";

/** The H2 sections of `summary.md`, in their order. */
export const SUMMARY_SECTIONS = [
  "Summary",
  "Changes",
  "After merge",
  "Risks and deviations",
  "Untested until merge",
];
/** The generated section between `## Summary` and `## Changes`. */
export const TODO_SECTION = "What you need to do";
/** Where an agent learns to write the file: the next step of every refusal about it. */
export const SUMMARY_HINT =
  'write it as the work-ticket skill says (.agents/skills/work-ticket/SKILL.md, step "Summary for the owner")';
/** The first line of the issue comment `start --allow-overlap` posts (#160). */
export const OVERLAP_COMMENT = "Started with overlapping Scope: ";
const OVERLAP_REASON = "Reason: ";

const LIST_SECTIONS = ["Changes", "After merge"];
/** Sections whose whole content may be the single word `none`. */
const NONE_SECTIONS = ["After merge", "Risks and deviations", "Untested until merge"];
const MAX_BULLETS = 8;
const MAX_SUMMARY_CHARS = 900;
const SHOWN_HITS = 3;
const ORDER = SUMMARY_SECTIONS.join(", ");
const BULLET = /^[-*+] /;
/**
 * A fence marker: a run of 3+ backticks (no backtick after it on the line: that is inline code)
 * or tildes, with its indentation.
 */
const FENCE = /^([ \t]*)(`{3,}(?=[^`]*$)|~{3,})/;
/** A line that may close a fence: the marker alone, with its indentation. */
const BARE_FENCE = /^( *)(`{3,}|~{3,})\s*$/;
/** A list item marker at any indentation, with the spaces up to the item's text. */
const ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const CODE_SPAN = /(`+)[\s\S]*?\1/g;
/** `TODO`, `TBD`, or `<…>` with no space after `<` that is no URL autolink. */
const PLACEHOLDER = /\b(TODO|TBD)\b|<(?!https?:\/\/)[^\s<>][^<>\n]*>/;
/**
 * Headings GitHub renders that are no `## ` line: `#` after indentation or after any run of bullet
 * and quote markers (`- - ## X`, `> > ## X`, `- > # X`), or a `=`/`-` underline.
 */
const NESTED_HEADING = /^(?:\s+|\s*(?:(?:[-*+]|\d+[.)])\s+|>\s*)+)#{1,6}(?:\s|$)/;
const UNDERLINE = /^ {0,3}(=+|-+)\s*$/;
const ISSUE_REF = String.raw`(?:[\w.-]+\/[\w.-]+#\d+|#\d+|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+)`;
const CLOSING = new RegExp(
  String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+${ISSUE_REF}`,
  "i",
);

/** The button of the admin bypass, as GitHub labels it under a PR the owner cannot approve. */
export const BYPASS_BUTTON = "Merge without waiting for requirements to be met (bypass rules)";

export const MERGE_TODOS = {
  auto: "Nothing: merges automatically when the checks are green.",
  approve:
    'Approve as code owner ("Review changes" → "Approve" → "Submit review"), then click "Enable auto-merge": GitHub squashes it once the branch is up to date and the checks are green (when it already is, the button reads "Squash and merge").',
  bypass: `Merge with "${BYPASS_BUTTON}": your own account opened this PR, so you cannot approve it. Check that gate, gate-exec and workflow-lint are green first; the bypass does not enforce them.`,
};
/**
 * GitHub keeps an approval across a merge of main that leaves the PR's diff unchanged, whether the
 * owner clicks "Update branch" (#211) or the App updates a bot-approved PR (#271, #311); a push that
 * changes the diff (an agent's commit, a conflict resolution) dismisses every approval (#225).
 */
export const UPDATE_BRANCH_TODO = `Click "Update branch" whenever GitHub shows this branch behind main: it keeps approvals and an enabled auto-merge, because GitHub dismisses an approval only when the PR's own diff changes, and merging main leaves it unchanged. Ask the agent to ship again instead when GitHub shows a conflict, or when the gate turns red after an update (main changed lines within 3 lines of this PR's changes): the re-ship dismisses every approval and cancels auto-merge, so do the first step again after it. Once you have approved and enabled auto-merge, the orchestrator's \`node tools/ticket.mjs keep-current\` updates this PR for you when main moves.`;

/** Columns of the leading spaces and tabs of `line`, a tab advancing to the next multiple of 4. */
function indentWidth(line) {
  let width = 0;
  for (const char of /^[ \t]*/.exec(line)[0])
    width = char === "\t" ? width - (width % 4) + 4 : width + 1;
  return width;
}

/**
 * Whether a fence marker indented by `indent` opens a fence as GitHub renders it (#151): indented
 * with spaces only, 0–3 of them, or 0–3 beyond the text of the list item it sits in (`itemCol`,
 * null: none). Any other marker is indented code to GitHub: outside a list item the lint reads on
 * as text; under one it is a `fault`, since the lint would otherwise accept it silently.
 */
function openerVerdict(indent, itemCol) {
  const width = indent.length;
  const spaces = !indent.includes("\t");
  const reaches = (from) => from !== null && width >= from && width <= from + 3;
  if (spaces && (reaches(0) || reaches(itemCol))) return { opens: true, fault: null };
  if (itemCol === null) return { opens: false, fault: null };
  const how = spaces ? `${width} spaces` : "a tab";
  return {
    opens: false,
    fault: `has a code fence indented with ${how}, which GitHub renders as indented code; indent it with 0–3 spaces, or ${itemCol}–${itemCol + 3} under its bullet`,
  };
}

/**
 * What `line` does to the open `fence` (`{ marker, indent, n, nested }`): `close` when it is a
 * bare marker of the same kind, at least as long and at the opener's indentation; `short` when it
 * is not blank and indented less than the opener; else `code`.
 */
function fenceLine(fence, line) {
  const bare = BARE_FENCE.exec(line);
  const marker = bare?.[2] ?? "";
  const same = marker[0] === fence.marker[0] && marker.length >= fence.marker.length;
  if (same && bare[1].length === fence.indent) return "close";
  if (line.trim() !== "" && indentWidth(line) < fence.indent) return "short";
  return "code";
}

/** The text column of the list item a line outside code leaves open, given the one before. */
function nextItemCol(itemCol, line) {
  const item = ITEM.exec(line);
  if (item !== null) return item[0].length;
  return line.trim() === "" || /^\s/.test(line) ? itemCol : null;
}

/**
 * The fence marker of a line outside code, as `{ indent, marker, itemCol, onItem }`: right after a
 * list item's marker (`- ```sh`: indented to the item's text column, which becomes the open item,
 * `onItem`), or after the line's indentation (`itemCol`: the item open before); null without one.
 */
function fenceMarker(line, itemCol) {
  const item = ITEM.exec(line);
  const after = item === null ? null : FENCE.exec(line.slice(item[0].length));
  if (after !== null) {
    const col = item[0].length;
    return { indent: " ".repeat(col), marker: after[2], itemCol: col, onItem: true };
  }
  const match = FENCE.exec(line);
  return match === null ? null : { indent: match[1], marker: match[2], itemCol, onItem: false };
}

/**
 * A line outside code: the next state, whether it is code, and a marker's fault. A fence opened on
 * a list item's own line leaves that line a bullet (not code); the lines after it are code.
 */
function outsideLine(state, line, n) {
  const found = fenceMarker(line, state.itemCol);
  const verdict =
    found === null ? { opens: false, fault: null } : openerVerdict(found.indent, found.itemCol);
  if (verdict.opens) {
    const width = found.indent.length;
    const nested = found.itemCol !== null && width >= found.itemCol;
    const fence = { marker: found.marker, indent: width, n, nested };
    return { state: { fence, itemCol: found.itemCol }, code: !found.onItem, fault: null };
  }
  const next = { fence: null, itemCol: nextItemCol(state.itemCol, line) };
  return { state: next, code: false, fault: verdict.fault };
}

/**
 * One line `n` against the scan `state` (`{ fence, itemCol }`): `{ state, code, fault }`. The
 * first line indented less than its fence is a fault; in a list item GitHub also ends the fence
 * and the item before it, so the line is read as text.
 */
function scanLine(state, line, n) {
  const { fence } = state;
  if (fence === null) return outsideLine(state, line, n);
  const kind = fenceLine(fence, line);
  if (kind === "code") return { state, code: true, fault: null };
  if (kind === "close") return { state: { ...state, fence: null }, code: true, fault: null };
  const fault = `is indented less than the code fence opened on line ${fence.n}; indent it at least as far as the fence`;
  if (!fence.nested) {
    const next = { ...state, fence: { ...fence, short: true } };
    return { state: next, code: true, fault: fence.short ? null : fault };
  }
  return {
    ...outsideLine({ ...state, fence: null }, line, n),
    fault: `${fault}: GitHub ends the fence and its list item here and renders the rest as text`,
  };
}

/** Whether `line` underlines the line `prev` (a scanned entry) into a heading. */
function underlines(line, prev) {
  if (prev === undefined || prev.code || prev.h2 !== null) return false;
  return prev.line.trim() !== "" && UNDERLINE.test(line);
}

/** One scanned line: `n` 1-based, `h2`, `h1`, `stray` (another heading form) outside code. */
function classify(line, n, code, prev) {
  if (code) return { n, line, h2: null, h1: false, stray: false, code };
  const h2 = /^## (?!#)(.+?)\s*$/.exec(line)?.[1] ?? null;
  const stray = NESTED_HEADING.test(line) || underlines(line, prev);
  return { n, line, h2, h1: /^# /.test(line), stray, code };
}

/**
 * Lines of `text` as `{ n, line, h2, h1, stray, code }` (`code`: inside, opening or closing a
 * fenced block), `faults` (`{ n, fault }`: fence layouts GitHub renders otherwise), and
 * `unclosed`, the line of a fence still open at the end, or null.
 */
function scan(text) {
  const entries = [];
  const faults = [];
  let state = { fence: null, itemCol: null };
  for (const [i, line] of text.replace(/\r\n?/g, "\n").split("\n").entries()) {
    const result = scanLine(state, line, i + 1);
    state = result.state;
    if (result.fault !== null) faults.push({ n: i + 1, fault: result.fault });
    entries.push(classify(line, i + 1, result.code, entries.at(-1)));
  }
  return { entries, faults, unclosed: state.fence?.n ?? null };
}

/** The lines of `text` grouped under their `## ` heading: `[{ name, n, lines }]`, plus `before`. */
function blocks(text) {
  const result = { before: [], sections: [] };
  let current = null;
  for (const entry of scan(text).entries) {
    if (entry.h2 !== null) {
      current = { name: entry.h2, n: entry.n, lines: [] };
      result.sections.push(current);
    } else {
      (current?.lines ?? result.before).push(entry);
    }
  }
  return result;
}

function content(lines) {
  return lines
    .map((entry) => entry.line)
    .join("\n")
    .trim();
}

/** Top-level bullets of `lines`, each with its indented continuation lines and its code lines. */
function bullets(lines) {
  const items = [];
  for (const entry of lines) {
    if (!entry.code && BULLET.test(entry.line)) items.push({ n: entry.n, lines: [entry.line] });
    else if (entry.code || (entry.line.trim() !== "" && /^\s/.test(entry.line))) {
      items.at(-1)?.lines.push(entry.line);
    }
  }
  return items;
}

/** Problems of one line: a closing keyword, an HTML comment (also in code), a placeholder. */
function lineProblems(entry) {
  const problems = [];
  if (CLOSING.test(entry.line)) {
    problems.push(
      `"${CLOSING.exec(entry.line)[0]}" would close an issue when the PR merges; name the issue without the keyword`,
    );
  }
  if (entry.line.includes("<!--")) {
    problems.push("HTML comment; GitHub hides it, write the text instead");
    return problems;
  }
  const prose = entry.code ? "" : entry.line.replace(CODE_SPAN, "");
  if (PLACEHOLDER.test(prose)) {
    problems.push(`placeholder "${PLACEHOLDER.exec(prose)[0]}"; write the real text`);
  }
  return problems;
}

/** Whether a list-section line stands outside every bullet: unindented text or code. */
function outsideBullet(entry) {
  if (entry.line.trim() === "" || /^\s/.test(entry.line)) return false;
  return entry.code || !BULLET.test(entry.line);
}

/** Problems of a list section: 1–8 top-level bullets (or `none` where allowed), nothing else. */
function listProblems(section) {
  const text = content(section.lines);
  if (text === "none" && NONE_SECTIONS.includes(section.name)) return [];
  const items = bullets(section.lines);
  const problems = section.lines.filter(outsideBullet).map((e) => {
    if (e.code) return [e.n, "has code outside a bullet; indent the fence under its bullet"];
    return [e.n, 'is not a bullet ("- …") or a line indented under one'];
  });
  if (items.length === 0) problems.push([section.n, `needs 1–${MAX_BULLETS} bullets`]);
  if (items.length > MAX_BULLETS) {
    problems.push([items[MAX_BULLETS].n, `has ${items.length} bullets; at most ${MAX_BULLETS}`]);
  }
  const none = NONE_SECTIONS.includes(section.name)
    ? 'has the bullet "none"; write the bare word none instead'
    : 'has the bullet "none"; name a change';
  for (const item of items.filter((i) => /^[-*+] none\.?$/i.test(i.lines.join("\n").trim()))) {
    problems.push([item.n, none]);
  }
  return problems;
}

/** Problems of one known, non-empty section as `[line, message]`. */
function sectionProblems(section) {
  const problems = section.lines.flatMap((e) => lineProblems(e).map((p) => [e.n, p]));
  if (LIST_SECTIONS.includes(section.name)) problems.push(...listProblems(section));
  const length = content(section.lines).length;
  if (section.name === "Summary" && length > MAX_SUMMARY_CHARS) {
    problems.push([section.n, `has ${length} characters; at most ${MAX_SUMMARY_CHARS}`]);
  }
  return problems.map(([n, message]) => `line ${n}: "## ${section.name}" ${message}`);
}

/** Why the heading `section` is wrong given the first lines `seen` and the furthest index reached. */
function headingProblem(section, seen, reached) {
  const index = SUMMARY_SECTIONS.indexOf(section.name);
  if (index === -1) return `is not a summary section; use exactly: ${ORDER}`;
  if (seen.has(section.name)) return `appears again (first on line ${seen.get(section.name)})`;
  if (index < reached) return `is out of order; the order is ${ORDER}`;
  return content(section.lines) === "" ? "is empty" : null;
}

/** Problems of the `## ` headings: unknown, duplicated, out of order, empty, missing. */
function headingProblems(sections, last) {
  const errors = [];
  const seen = new Map();
  let reached = -1;
  for (const section of sections) {
    const problem = headingProblem(section, seen, reached);
    if (problem !== null) errors.push(`line ${section.n}: "## ${section.name}" ${problem}`);
    const index = SUMMARY_SECTIONS.indexOf(section.name);
    if (index !== -1 && !seen.has(section.name)) seen.set(section.name, section.n);
    reached = Math.max(reached, index);
  }
  SUMMARY_SECTIONS.forEach((name, index) => {
    if (seen.has(name)) return;
    const next = SUMMARY_SECTIONS.slice(index + 1).find((later) => seen.has(later));
    errors.push(`line ${next === undefined ? last : seen.get(next)}: "## ${name}" is missing`);
  });
  return errors;
}

/** Where a line sits: `"## <section>" ` of the section holding line `n`, or "" before the first. */
function within(sections, n) {
  const section = sections.findLast((s) => s.n <= n);
  return section === undefined ? "" : `"## ${section.name}" `;
}

/**
 * Problems outside the sections' text: `# ` headings, other heading forms (indented `#`, a `=` or
 * `-` underline), and text before the first section.
 */
function outlineProblems({ before, sections }) {
  const only = 'the file has only the five "## " sections';
  const errors = [...before, ...sections.flatMap((s) => s.lines)].flatMap((entry) => {
    if (entry.h1) return [`line ${entry.n}: a "# " heading; ${only}`];
    if (entry.stray) {
      return [
        `line ${entry.n}: ${within(sections, entry.n)}has a heading ("#" indented or after a bullet or quote marker, or a "=" or "-" underline); ${only}`,
      ];
    }
    return [];
  });
  const text = before.find((e) => !e.h1 && e.line.trim() !== "");
  if (text) errors.push(`line ${text.n}: text before "## ${SUMMARY_SECTIONS[0]}"`);
  return errors;
}

/** Problems of the code fences (`scan`): layouts GitHub renders otherwise, a fence never closed. */
function fenceProblems(sections, { faults, unclosed }) {
  const errors = faults.map(({ n, fault }) => `line ${n}: ${within(sections, n)}${fault}`);
  if (unclosed !== null) {
    errors.push(
      `line ${unclosed}: ${within(sections, unclosed)}opens a code fence that is never closed; close it, or it swallows the rest of the PR body`,
    );
  }
  return errors;
}

/**
 * Lint errors of a `summary.md` text, each naming the line and the section; empty means valid:
 * exactly the `SUMMARY_SECTIONS`, each once, in order and non-empty, and no other heading; 1–8
 * bullets in `## Changes` and in `## After merge` (or `none`), with code only under a bullet; a
 * `## Summary` of at most 900 characters; no placeholder (`TODO`, `TBD`, `<…>`) outside code; no
 * code fence left open; no HTML comment and no closing keyword before an issue reference anywhere.
 */
export function lintSummary(text) {
  const parsed = blocks(text);
  const scanned = scan(text);
  const known = parsed.sections.filter(
    (s, i) =>
      SUMMARY_SECTIONS.includes(s.name) &&
      parsed.sections.findIndex((t) => t.name === s.name) === i &&
      content(s.lines) !== "",
  );
  const errors = [
    ...headingProblems(parsed.sections, scanned.entries.length),
    ...outlineProblems(parsed),
    ...fenceProblems(parsed.sections, scanned),
    ...known.flatMap(sectionProblems),
  ];
  const lineOf = (error) => Number(/^line (\d+)/.exec(error)?.[1] ?? 0);
  return errors.toSorted((a, b) => lineOf(a) - lineOf(b));
}

/**
 * The sections of a valid `summary.md`: `{ sections, afterMerge }`, `sections` mapping each name
 * to its trimmed text, `afterMerge` the `## After merge` bullets without their marker, verbatim
 * (continuation lines kept), empty for `none`.
 */
export function parseSummary(text) {
  const { sections } = blocks(text);
  const map = new Map(sections.map((s) => [s.name, content(s.lines)]));
  const after = sections.find((s) => s.name === "After merge");
  const afterMerge =
    after === undefined || map.get("After merge") === "none"
      ? []
      : bullets(after.lines).map((item) => item.lines.join("\n").replace(BULLET, ""));
  return { sections: map, afterMerge };
}

function refuse(cause, next = SUMMARY_HINT) {
  return { refuse: true, cause, next };
}

/**
 * What `ship` does with the summary of `issue`: `{ summary, fallback }` (`summary` from
 * `parseSummary`, or null and `fallback` naming why there is none) or `{ refuse, cause, next }`.
 * `text`/`errors` from `readSummary`; `changed` the branch's changed files. The file is required
 * when the diff changes more than Markdown outside the evidence folder (the `review` condition).
 */
export function summaryDecision({ issue, read, changed }) {
  const file = summaryPath(issue);
  if (read.errors.length) return refuse(read.errors.join("\n"));
  if (read.text === null) {
    if (reviewRequired(changed)) return refuse(`${file} is missing`);
    return {
      summary: null,
      fallback: `the diff changes only Markdown, so \`${SUMMARY_FILE}\` is optional and this branch has none`,
    };
  }
  const errors = lintSummary(read.text);
  if (errors.length)
    return refuse(`${file} is invalid:\n${errors.map((e) => `  ${e}`).join("\n")}`);
  return { summary: parseSummary(read.text), fallback: null };
}

/** Inline code that holds any text: a fence longer than every backtick run in it. */
function code(text) {
  const longest = Math.max(0, ...(String(text).match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return longest ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * How the code owner merges a PR that needs him: `bypass` when his own account opened it (GitHub
 * lets no one approve his own PR), else `approve`. `opener`: the login that opened it, or null for
 * the shared login, which is the owner's account (`identity.agent` `shared`); `codeOwner`:
 * `policy.codeOwner`, undefined without one. GitHub logins compare without case. The PR body's
 * to-do (`MERGE_TODOS`) and `ship`'s `waiting for:` line (`humanMergeHint`) both follow it.
 */
export function codeOwnerMerge(opener, codeOwner) {
  if (codeOwner === undefined) return "approve";
  const own = opener === null || opener.toLowerCase() === codeOwner.toLowerCase();
  return own ? "bypass" : "approve";
}

function mergeTodo({ plan, hits, opener, codeOwner }) {
  if (plan.path !== "human") return MERGE_TODOS.auto;
  if (hits.length === 0) {
    return `Merge by hand ("Squash and merge" once the checks are green): ${plan.reason}.`;
  }
  return MERGE_TODOS[codeOwnerMerge(opener, codeOwner)];
}

function hitsTodo(hits) {
  const shown = hits.slice(0, SHOWN_HITS).map((hit) => `${code(hit.file)} ← ${code(hit.pattern)}`);
  const files = `${plural(hits.length, "file needs", "files need")} a human: ${shown.join(", ")}`;
  const rest = hits.length - SHOWN_HITS;
  return rest > 0 ? `${files} and ${rest} more under "Protected paths".` : `${files}.`;
}

/** A GitHub login as comments and the API name it, compared: no `[bot]` suffix, no case. */
const loginKey = (login) => (login ?? "").replace(/\[bot\]$/, "").toLowerCase();

/**
 * The logins whose `start --allow-overlap` comments `overlapTodo` trusts: `codeOwner` (may be
 * absent) and the login that runs `start`, the App's bot (`facts` from `announceIdentity`) or,
 * under the shared identity, `whoami()` (the ambient login, or null when unknown; read only then).
 */
export function overlapAuthors(facts, codeOwner, whoami) {
  return [codeOwner, facts.kind === "app" ? facts.login : whoami()].filter(Boolean);
}

/**
 * The owner's to-do from the newest issue comment `start --allow-overlap` posted (`comments`: as
 * `gh issue view --json comments` lists them, oldest first), or null without one. Only comments
 * by one of `authors` (the logins that run `start`: the App, the owner) count.
 */
export function overlapTodo(comments, authors) {
  const trusted = new Set(authors.filter(Boolean).map(loginKey));
  const text = comments
    .filter((comment) => trusted.has(loginKey(comment.author?.login)))
    .map((comment) => comment.body ?? "")
    .findLast((body) => body.startsWith(OVERLAP_COMMENT));
  if (text === undefined) return null;
  const [first, ...rest] = text.split(/\r?\n/);
  const reason = rest.find((line) => line.startsWith(OVERLAP_REASON));
  const why = reason === undefined ? "no reason recorded" : reason.slice(OVERLAP_REASON.length);
  const pairs = first.slice(OVERLAP_COMMENT.length).trim();
  return `Started while tickets with overlapping Scope were in flight (${pairs}): ${why.trim()}. If one of them merges first, this PR may need another ship.`;
}

/**
 * The bullets of `## What you need to do`, in order: how the PR merges (`plan` from `shipPlan`,
 * `hits` the files that need a human, `opener` the login that opened the PR or null for the shared
 * login, `codeOwner` from the policy); that "Update branch" is safe, when a human merges; why a human
 * is needed; the number of recorded criteria changes; the start next to overlapping work
 * (`overlap` from `overlapTodo`; absent or null: none); review findings not fixed here (`review`
 * null: none recorded); and every `afterMerge` step, verbatim.
 */
export function ownerTodos(parts) {
  const { plan, hits, opener, codeOwner, criteriaChanges, overlap, review, afterMerge } = parts;
  const todos = [mergeTodo({ plan, hits, opener, codeOwner })];
  if (plan.path === "human") todos.push(UPDATE_BRANCH_TODO);
  if (hits.length > 0) todos.push(hitsTodo(hits));
  if (criteriaChanges > 0) {
    todos.push(
      `Proof criteria changed after start: ${plural(criteriaChanges, "change")}, see "Proof criteria".`,
    );
  }
  if (overlap) todos.push(overlap);
  const open = (review?.findings ?? []).filter((f) => f.resolution !== "fixed").length;
  if (open > 0) {
    todos.push(
      `Review left ${plural(open, "finding")} not fixed in this PR (follow-up ticket, wontfix or no resolution), see "Review".`,
    );
  }
  return [...todos, ...afterMerge.map((step) => `After merge: ${step}`)];
}

/**
 * The owner's part of the PR body, after `Closes #N`: `## Summary` (from `summary`, or a text
 * marked as generated naming `fallback`), `## What you need to do` (`todos`), then `## Changes`,
 * `## Risks and deviations` and `## Untested until merge` when there is a summary.
 */
export function renderTop({ issue, summary, fallback, todos }) {
  const text =
    summary?.sections.get("Summary") ??
    `_Generated by \`ship\`, not written by the agent: ${fallback}. The PR title and #${issue} say what this PR does._`;
  const parts = [
    `## Summary\n\n${text}`,
    `## ${TODO_SECTION}\n\n${todos.map((t) => `- ${t}`).join("\n")}`,
  ];
  for (const name of SUMMARY_SECTIONS.slice(1)) {
    if (summary && name !== "After merge")
      parts.push(`## ${name}\n\n${summary.sections.get(name)}`);
  }
  return `${parts.join("\n\n")}\n`;
}

/** The line above the folded proof table: `10 proofs, all as expected`, or which ones are not. */
export function evidenceHead(total, failed) {
  const proofs = plural(total, "proof");
  return failed.length === 0
    ? `${proofs}, all as expected.`
    : `${proofs}, ${failed.length} not as expected: ${failed.join(", ")}.`;
}

function resolutionKind(resolution) {
  if (resolution === undefined) return "no resolution";
  return resolution.startsWith("wontfix") ? "wontfix" : resolution;
}

/**
 * The line above the folded review: the verdict and the findings counted per severity (in
 * severity order) and resolution (`fixed`, `ticket:#<n>`, `wontfix`, `no resolution`).
 */
export function reviewHead(review) {
  const counts = new Map();
  const ordered = review.findings.toSorted(
    (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity),
  );
  for (const finding of ordered) {
    const key = `${finding.severity} ${resolutionKind(finding.resolution)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts].map(([key, n]) => `${n} ${key}`);
  return `${review.verdict}; ${parts.length ? parts.join(", ") : "no findings"}`;
}
