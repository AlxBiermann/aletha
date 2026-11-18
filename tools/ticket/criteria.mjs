// Proof criteria frozen at `start`: normalise, hash, freeze, verdict, recorded changes, the judge
// transition, and the PR's criteria section. Pure; no IO.
import { CRITERIA_FILE, criteriaPath, textHash } from "../lib/evidence-bundle.mjs";
import { codeSpan } from "../review.mjs";
import { parseSections } from "./body.mjs";

/**
 * The `## Proof criteria` section as `criteriaHash` hashes it: read like `parseSections` (LF line
 * endings, HTML comments dropped, trimmed), trailing spaces and tabs removed from every line, and
 * every ticked box (`- [x]`, `- [X]`) unticked. Throws when the body has no such section.
 */
export function normaliseCriteria(body) {
  const text = parseSections(body).sections.get("Proof criteria");
  if (text === undefined || text === "") {
    throw new Error('the body has no "## Proof criteria" section');
  }
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, "").replace(/^(\s*[-*] )\[[xX]\]/, "$1[ ]"))
    .join("\n");
}

/** sha256 of the normalised `## Proof criteria` section (`normaliseCriteria`). */
export function criteriaHash(body) {
  return textHash(normaliseCriteria(body));
}

/** The `criteria.json` record `start` writes for the normalised `criteria` text, frozen on `at`. */
export function freezeCriteria({ issue, criteria, at }) {
  return { schema: 1, issue, hash: textHash(criteria), criteria, frozenAt: at, changes: [] };
}

/**
 * Whether the live criteria (`liveHash`) are the frozen ones of `issue`: `frozen` is the validated
 * `criteria.json` record, or null when there is none. They are when `liveHash` equals the frozen
 * `hash` or the `hash` of the last recorded change. Returns `{ ok: true, reason }` (`reason` of
 * that change, null for the frozen hash) or `{ ok: false, cause, next }`.
 */
export function criteriaVerdict({ frozen, liveHash, issue }) {
  const file = criteriaPath(issue);
  if (frozen === null) {
    return {
      ok: false,
      cause: `#${issue} has no frozen proof criteria (${file} is missing)`,
      next: `freeze them: node tools/ticket.mjs start ${issue} (it commits ${file}), then run the command again`,
    };
  }
  if (liveHash === frozen.hash) return { ok: true, reason: null };
  const last = frozen.changes.at(-1);
  if (last !== undefined && liveHash === last.hash) return { ok: true, reason: last.reason };
  const accepted = (last ?? frozen).hash.slice(0, 12);
  return {
    ok: false,
    cause: `the proof criteria of #${issue} changed after start (${file} accepts ${accepted}, the issue now hashes to ${liveHash.slice(0, 12)})`,
    next: 'if the change is intended, say why: node tools/ticket.mjs ship --criteria-changed "<reason>" (the reason goes into the PR body); otherwise restore the criteria in the issue',
  };
}

/**
 * `frozen` with the change to `liveHash` appended as `{ at, hash, reason }`, or null when the live
 * criteria already pass `criteriaVerdict` (nothing to record).
 */
export function recordCriteriaChange(frozen, { liveHash, reason, at }) {
  if (criteriaVerdict({ frozen, liveHash, issue: frozen.issue }).ok) return null;
  return { ...frozen, changes: [...frozen.changes, { at, hash: liveHash, reason }] };
}

/**
 * Transition from tools without frozen criteria: whether a ticket branch must carry
 * `criteria.json`. CI judges with origin/main's tools, whose evidence-folder allowlist rejects a
 * file it does not know, so nothing is frozen while that judge's bundle module (`judgeSource`,
 * its text) does not name it. Null (origin/main unreadable) fails closed.
 */
export function criteriaRequired(judgeSource) {
  return judgeSource === null || judgeSource.includes(CRITERIA_FILE);
}

/** Lines of `before` missing in `after` (`removed`) and the reverse (`added`), each in order. */
function lineDiff(before, after) {
  const missing = (from, to) => {
    const left = new Map();
    for (const line of to) left.set(line, (left.get(line) ?? 0) + 1);
    return from.filter((line) => {
      const count = left.get(line) ?? 0;
      if (count === 0) return true;
      left.set(line, count - 1);
      return false;
    });
  };
  const a = before.split("\n");
  const b = after.split("\n");
  return { removed: missing(a, b), added: missing(b, a) };
}

/** A code fence longer than every backtick run in `text`. */
function fenceFor(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * Body of the PR's `## Proof criteria` section: the frozen hash and date, a table of every change
 * recorded with `ship --criteria-changed` (date, hash, reason as inline code, so no Markdown,
 * mention or closing keyword in it renders), and the lines removed from and added to the frozen
 * text in the live, normalised `liveCriteria`. `frozen` null: not frozen (transition).
 */
export function criteriaSection(frozen, liveCriteria) {
  if (frozen === null) {
    return "Not frozen: this ticket started before `start` froze proof criteria, and the judge on origin/main does not know `criteria.json` yet.";
  }
  const lines = [
    `Frozen at \`start\` on ${frozen.frozenAt}: sha256 \`${frozen.hash}\` (\`${criteriaPath(frozen.issue)}\`).`,
  ];
  if (frozen.changes.length > 0) {
    lines.push("", "Changed after `start` (`ship --criteria-changed`):", "");
    lines.push("| date | now sha256 | reason |", "| --- | --- | --- |");
    for (const change of frozen.changes) {
      const hash = codeSpan(change.hash.slice(0, 12));
      lines.push(`| ${change.at} | ${hash} | ${codeSpan(change.reason.trim())} |`);
    }
  }
  const { removed, added } = lineDiff(frozen.criteria, liveCriteria);
  if (removed.length + added.length === 0) {
    lines.push("", "The live criteria equal the frozen ones.");
    return lines.join("\n");
  }
  const diff = [...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`)].join(
    "\n",
  );
  const fence = fenceFor(diff);
  lines.push("", "Frozen → live (issue body):", "", `${fence}diff`, diff, fence);
  return lines.join("\n");
}
