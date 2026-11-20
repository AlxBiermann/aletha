// The agent's summary for the owner (`.trellis/evidence/<N>/summary.md`) and the top of the PR body
// `ship` builds from it: lint, parse, the owner's to-dos, the transition, and the one-line heads of
// the evidence and review sections. Pure; no IO.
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

const LIST_SECTIONS = ["Changes", "After merge"];
/** Sections whose whole content may be the single word `none`. */
const NONE_SECTIONS = ["After merge", "Risks and deviations", "Untested until merge"];
const MAX_BULLETS = 8;
const MAX_SUMMARY_CHARS = 900;
const SHOWN_HITS = 3;
const ORDER = SUMMARY_SECTIONS.join(", ");
const BULLET = /^[-*+] /;
const FENCE = /^\s*(`{3,}|~{3,})/;
const CODE_SPAN = /(`+)[\s\S]*?\1/g;
const PLACEHOLDER = /\b(TODO|TBD)\b|<[^<>\n]*>/;
const ISSUE_REF = String.raw`(?:[\w.-]+\/[\w.-]+#\d+|#\d+|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+)`;
const CLOSING = new RegExp(
  String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+${ISSUE_REF}`,
  "i",
);

export const MERGE_TODOS = {
  auto: "Nothing: merges automatically when the checks are green.",
  approve:
    'Approve as code owner ("Review changes" → "Approve" → "Submit review"), then click "Squash and merge".',
  bypass:
    'Merge with "Merge without waiting for requirements to be met (bypass rules)": your own account opened this PR, so you cannot approve it. Check that gate, gate-exec and workflow-lint are green first; the bypass does not enforce them.',
};
export const NO_UPDATE_TODO =
  'Do not click "Update branch": it invalidates the recorded proofs; ask the agent to ship again.';

/** The fence `line` leaves open after `fence` (null: none): opens, keeps or closes it. */
function nextFence(fence, line) {
  const marker = FENCE.exec(line)?.[1];
  if (marker === undefined) return fence;
  if (fence === null) return marker;
  return marker[0] === fence[0] && marker.length >= fence.length ? null : fence;
}

/**
 * Lines of `text` as `{ n, line, h2, h1, code }`: `n` 1-based, `h2` the name of a `## ` heading,
 * `h1` a `# ` heading, `code` inside (or opening, or closing) a fenced block.
 */
function scan(text) {
  let fence = null;
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line, i) => {
      const code = fence !== null || FENCE.test(line);
      fence = nextFence(fence, line);
      const h2 = code ? null : (/^## (?!#)(.+?)\s*$/.exec(line)?.[1] ?? null);
      return { n: i + 1, line, h2, h1: !code && /^# /.test(line), code };
    });
}

/** The lines of `text` grouped under their `## ` heading: `[{ name, n, lines }]`, plus `before`. */
function blocks(text) {
  const result = { before: [], sections: [] };
  let current = null;
  for (const entry of scan(text)) {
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

/** Top-level bullets of `lines`, each with its indented continuation lines. */
function bullets(lines) {
  const items = [];
  for (const entry of lines) {
    if (!entry.code && BULLET.test(entry.line)) items.push({ n: entry.n, lines: [entry.line] });
    else if (entry.line.trim() !== "" && /^\s/.test(entry.line))
      items.at(-1)?.lines.push(entry.line);
  }
  return items;
}

/** Problems of one line: an HTML comment, a placeholder, a closing keyword. */
function lineProblems(entry) {
  const problems = [];
  if (CLOSING.test(entry.line)) {
    problems.push(
      `"${CLOSING.exec(entry.line)[0]}" would close an issue when the PR merges; name the issue without the keyword`,
    );
  }
  if (entry.code) return problems;
  const prose = entry.line.replace(CODE_SPAN, "");
  if (prose.includes("<!--"))
    problems.push("HTML comment; GitHub hides it, write the text instead");
  else if (PLACEHOLDER.test(prose)) {
    problems.push(`placeholder "${PLACEHOLDER.exec(prose)[0]}"; write the real text`);
  }
  return problems;
}

/** Problems of a list section: 1–8 top-level bullets (or `none` where allowed), nothing else. */
function listProblems(section) {
  const text = content(section.lines);
  if (text === "none" && NONE_SECTIONS.includes(section.name)) return [];
  const items = bullets(section.lines);
  const problems = section.lines
    .filter((e) => !e.code && e.line.trim() !== "" && !/^\s/.test(e.line) && !BULLET.test(e.line))
    .map((e) => [e.n, 'is not a bullet ("- …") or a line indented under one']);
  if (items.length === 0) problems.push([section.n, `needs 1–${MAX_BULLETS} bullets`]);
  if (items.length > MAX_BULLETS) {
    problems.push([items[MAX_BULLETS].n, `has ${items.length} bullets; at most ${MAX_BULLETS}`]);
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

/** Problems outside the sections' text: `# ` headings, and text before the first section. */
function outlineProblems({ before, sections }) {
  const errors = [...before, ...sections.flatMap((s) => s.lines)]
    .filter((entry) => entry.h1)
    .map((entry) => `line ${entry.n}: a "# " heading; the file has only "## " sections`);
  const text = before.find((e) => !e.h1 && e.line.trim() !== "");
  if (text) errors.push(`line ${text.n}: text before "## ${SUMMARY_SECTIONS[0]}"`);
  return errors;
}

/**
 * Lint errors of a `summary.md` text, each naming the line and the section; empty means valid:
 * exactly the `SUMMARY_SECTIONS`, each once, in order and non-empty; 1–8 bullets in `## Changes`
 * and in `## After merge` (or `none`); a `## Summary` of at most 900 characters; no placeholder
 * (`TODO`, `TBD`, `<…>`) or HTML comment outside code; no closing keyword before an issue
 * reference anywhere.
 */
export function lintSummary(text) {
  const parsed = blocks(text);
  const last = scan(text).length;
  const known = parsed.sections.filter(
    (s, i) =>
      SUMMARY_SECTIONS.includes(s.name) &&
      parsed.sections.findIndex((t) => t.name === s.name) === i &&
      content(s.lines) !== "",
  );
  const errors = [
    ...headingProblems(parsed.sections, last),
    ...outlineProblems(parsed),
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

/** Whether the judge on origin/main (its bundle module's text, null: unreadable) knows the file. */
export function judgeKnowsSummary(judgeSource) {
  return judgeSource === null || judgeSource.includes(SUMMARY_FILE);
}

function refuse(cause, next = SUMMARY_HINT) {
  return { refuse: true, cause, next };
}

/**
 * What `ship` does with the summary of `issue`: `{ summary, fallback }` (`summary` from
 * `parseSummary`, or null and `fallback` naming why there is none) or `{ refuse, cause, next }`.
 * `text`/`errors` from `readSummary`; `judgeKnows` from `judgeKnowsSummary`; `changed` the
 * branch's changed files. The file is required when the judge knows it and the diff changes more
 * than Markdown outside the evidence folder (the `review` condition); while the judge does not
 * know it, CI would reject it, so it must be absent.
 */
export function summaryDecision({ issue, read, judgeKnows, changed }) {
  const file = summaryPath(issue);
  if (read.errors.length) return refuse(read.errors.join("\n"));
  if (!judgeKnows) {
    if (read.text === null) {
      return {
        summary: null,
        fallback: `the judge on origin/main does not know \`${SUMMARY_FILE}\` yet, so this branch carries none`,
      };
    }
    return refuse(
      `${file}: the judge on origin/main does not know ${SUMMARY_FILE} yet, so CI would reject the file`,
      `delete ${file}, then ship again; ship builds a generated summary until origin/main's tools/lib/evidence-bundle.mjs names ${SUMMARY_FILE}`,
    );
  }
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

/** Whether the code owner's own account opened the PR: the shared login is his, the App is not. */
function openedByCodeOwner(identity, codeOwner) {
  if (codeOwner === undefined) return false;
  return identity.kind === "shared" || identity.login === codeOwner;
}

function mergeTodo({ plan, hits, identity, codeOwner }) {
  if (plan.path !== "human") return MERGE_TODOS.auto;
  if (hits.length === 0) {
    return `Merge by hand ("Squash and merge" once the checks are green): ${plan.reason}.`;
  }
  return openedByCodeOwner(identity, codeOwner) ? MERGE_TODOS.bypass : MERGE_TODOS.approve;
}

function hitsTodo(hits) {
  const shown = hits.slice(0, SHOWN_HITS).map((hit) => `${code(hit.file)} ← ${code(hit.pattern)}`);
  const files = `${plural(hits.length, "file needs", "files need")} a human: ${shown.join(", ")}`;
  const rest = hits.length - SHOWN_HITS;
  return rest > 0 ? `${files} and ${rest} more under "Protected paths".` : `${files}.`;
}

/**
 * The bullets of `## What you need to do`, in order: how the PR merges (`plan` from `shipPlan`,
 * `hits` the files that need a human, `identity` the facts `ship` acts as, `codeOwner` from the
 * policy); not to update the branch, when a human merges; why a human is needed; the number of
 * recorded criteria changes; review findings not fixed here (`review` null: none recorded); and
 * every `afterMerge` step, verbatim.
 */
export function ownerTodos({
  plan,
  hits,
  identity,
  codeOwner,
  criteriaChanges,
  review,
  afterMerge,
}) {
  const todos = [mergeTodo({ plan, hits, identity, codeOwner })];
  if (plan.path === "human") todos.push(NO_UPDATE_TODO);
  if (hits.length > 0) todos.push(hitsTodo(hits));
  if (criteriaChanges > 0) {
    todos.push(
      `Proof criteria changed after start: ${plural(criteriaChanges, "change")}, see "Proof criteria".`,
    );
  }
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
