// Ticket markdown: sections, ticket lint, `## Related`, blockers, proof ids, the ticket file of
// `new`, the branch slug, and the PR title and body `ship` writes. Pure; no IO.
import { EXPECTED_RULESET_FILE, RULESET_BRANCH } from "../lib/ruleset.mjs";
import { renderReview } from "../review.mjs";
import { PROTECTED_CHECK } from "./plan.mjs";
import { parseScope } from "./scope.mjs";
import {
  SUMMARY_SECTIONS,
  TODO_SECTION,
  evidenceHead,
  ownerTodos,
  renderTop,
  reviewHead,
} from "./summary.mjs";

const SECTIONS = ["Goal", "Proof criteria", "Scope", "PRD", "Blocked by", "Playbook"];
/** Playbook → conventional commit type of the PR title. */
const PR_TYPES = new Map([
  ["feature", "feat"],
  ["bugfix", "fix"],
  ["chore", "chore"],
]);
export const PLAYBOOKS = [...PR_TYPES.keys()];
// `[X]` counts as ticked, as on GitHub and in `normaliseCriteria`: a criterion whose box changes
// case keeps both its id and the frozen hash.
const PROOF_LINE = /^- \[[ xX]\] \*\*(P\d+)\*\* .+/;
const PROOF_FORMAT = '"- [ ] **P<n>** <behavior>"';
const BLOCKED_BY = /^#\d+(\s*,\s*#\d+)*$/;
const RELATED_KINDS = ["pattern", "touches", "follow-up-of"];
const RELATED_LINE = new RegExp(`^- #(\\d+) \\((${RELATED_KINDS.join("|")})\\): (\\S.*)$`);
const RELATED_FORMAT = '"- #<N> (<kind>): <why>"';
const RELATED_ACTIVE = ["In progress", "In review"];
const PR_SCOPES = ["verify", "guardrails", "loop", "gates", "cockpit", "factory", "process"];
const CONVENTIONAL_TITLE = /^[a-z]+(\([a-z0-9-]+\))?!?: /;

const NO_HEADING = Object.freeze({ h2: null, h1: false });

/** `{ h2, h1 }` of a line outside fenced code: the name of a `## ` heading, a `# ` heading. */
function headingOf(line) {
  const h2 = /^## (?!#)(.+?)\s*$/.exec(line)?.[1] ?? null;
  return { h2, h1: h2 === null && /^# /.test(line) };
}

/**
 * The fence open after a line with fence `marker` (undefined: none): the marker opens a fence when
 * none is open, and closes the open one when it has its character and at least its length.
 */
function nextFence(fence, marker) {
  if (marker === undefined) return fence;
  if (fence === null) return marker;
  return marker[0] === fence[0] && marker.length >= fence.length ? null : fence;
}

/**
 * Lines of a markdown body as `{ line, h2, h1 }`: `h2` is the name of a `## ` heading, `h1` marks a
 * `# ` heading; lines inside fenced code are never headings.
 */
function markdownLines(body) {
  const lines = [];
  let fence = null;
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    const { h2, h1 } = fence === null && marker === undefined ? headingOf(line) : NO_HEADING;
    fence = nextFence(fence, marker);
    lines.push({ line, h2, h1 });
  }
  return lines;
}

/** Splits a markdown body into `## ` sections (fenced code is not scanned for headings). */
export function parseSections(body) {
  const sections = new Map();
  const duplicates = [];
  let current = null;
  for (const { line, h2, h1 } of markdownLines(body)) {
    if (h2 !== null) {
      if (sections.has(h2)) duplicates.push(h2);
      current = [];
      sections.set(h2, current);
      continue;
    }
    if (h1) {
      current = null;
      continue;
    }
    current?.push(line);
  }
  const content = new Map();
  for (const [name, lines] of sections) {
    content.set(
      name,
      lines
        .join("\n")
        .replace(/<!--[\s\S]*?-->/g, "")
        .trim(),
    );
  }
  return { sections: content, duplicates };
}

/** Errors of a `## Proof criteria` section's text. */
function proofErrors(proof) {
  const errors = [];
  const ids = [];
  // Top-level bullets must be proof lines; any other line naming **P<n>** (indented, numbered)
  // is a malformed criterion that `proofIds` and `coverage` would silently skip.
  for (const line of proof.split("\n")) {
    if (!/^[-*] /.test(line) && !/\*\*P\d+\*\*/.test(line)) continue;
    const match = PROOF_LINE.exec(line);
    if (!match) {
      errors.push(`"## Proof criteria" line "${line}" does not match ${PROOF_FORMAT}`);
      continue;
    }
    if (ids.includes(match[1])) errors.push(`proof id ${match[1]} is used twice`);
    ids.push(match[1]);
  }
  if (ids.length === 0) {
    errors.push(`"## Proof criteria" needs at least one line like "- [ ] **P1** <behavior>"`);
  }
  return errors;
}

/** Errors of an optional `## Related` section's text. */
function relatedErrors(related) {
  const kinds = `kind is one of ${RELATED_KINDS.join(", ")}`;
  const lines = related.split("\n").filter((line) => /^[-*] /.test(line));
  const errors = lines
    .filter((line) => !RELATED_LINE.test(line))
    .map((line) => `"## Related" line "${line}" does not match ${RELATED_FORMAT}; ${kinds}`);
  if (lines.length === 0) {
    errors.unshift(`"## Related" needs at least one line like ${RELATED_FORMAT}; ${kinds}`);
  }
  return errors;
}

/** Errors for each repeated section a ticket names, once per name. */
function duplicateErrors(duplicates) {
  return [...new Set(duplicates)]
    .filter((name) => SECTIONS.includes(name) || name === "Related")
    .map((name) => `section "## ${name}" appears more than once`);
}

/** Errors for each required section that is missing or empty. */
function presenceErrors(sections) {
  return SECTIONS.flatMap((name) => {
    const text = sections.get(name);
    if (text === undefined) return [`missing section "## ${name}"`];
    return text === "" ? [`section "## ${name}" is empty`] : [];
  });
}

/** Errors of a `## Blocked by` section's text; an absent or empty section has none here. */
function blockedByErrors(blocked) {
  if (!blocked || blocked === "none" || BLOCKED_BY.test(blocked)) return [];
  return [`"## Blocked by" must be "none" or one line like "#12, #13"; got "${blocked}"`];
}

/** Errors of a `## Playbook` section's text; an absent or empty section has none here. */
function playbookErrors(playbook) {
  if (!playbook || PLAYBOOKS.includes(playbook)) return [];
  return [`"## Playbook" must be one of ${PLAYBOOKS.join(", ")}; got "${playbook}"`];
}

/**
 * Lint errors for an agent-workable ticket body; empty means valid. `legacyScope`: the issue was
 * filed before the Scope grammar reached `main` (#158), so its `## Scope` only has to be present
 * and non-empty. `topLevel`: the names at the repo root, with which a Scope note naming a second
 * path is refused (`parseScope`).
 */
export function lintTicketBody(body, { legacyScope = false, topLevel } = {}) {
  const { sections, duplicates } = parseSections(body);
  const proof = sections.get("Proof criteria");
  const scope = sections.get("Scope");
  const related = sections.get("Related");
  return [
    ...duplicateErrors(duplicates),
    ...presenceErrors(sections),
    ...(proof ? proofErrors(proof) : []),
    ...(scope && !legacyScope ? parseScope(scope, { topLevel }).errors : []),
    ...blockedByErrors(sections.get("Blocked by")),
    ...playbookErrors(sections.get("Playbook")),
    ...(related === undefined ? [] : relatedErrors(related)),
  ];
}

/** References under the optional `## Related` section: `[{ number, kind, why }]`. */
export function parseRelated(body) {
  const text = parseSections(body).sections.get("Related") ?? "";
  return text.split("\n").flatMap((line) => {
    const match = RELATED_LINE.exec(line);
    return match ? [{ number: Number(match[1]), kind: match[2], why: match[3] }] : [];
  });
}

/**
 * The `Related:` block that `start` prints. Each reference carries its fetched state:
 * `{ number, kind, title, author, state, status, mergedPrUrl }`, or `{ number, kind, error }` when
 * the lookup failed. `stranger(ref)` is null when a trusted author wrote the issue, else the text
 * naming its author: such a title, anyone's text, is withheld (#738). Empty when there are no
 * references.
 */
export function relatedStatusLines(refs, stranger) {
  if (refs.length === 0) return [];
  const lines = ["Related:"];
  const warnings = [];
  for (const ref of refs) {
    if (ref.error !== undefined) {
      lines.push(`  #${ref.number} (${ref.kind}): lookup failed: ${ref.error}`);
      continue;
    }
    lines.push(relatedLine(ref, stranger(ref)));
    if (ref.kind === "touches" && RELATED_ACTIVE.includes(ref.status)) {
      warnings.push(
        `warning: #${ref.number} touches the same area and is ${ref.status}; expect to merge main (git merge origin/main) before ship`,
      );
    }
  }
  return [...lines, ...warnings];
}

/** One fetched reference's line: with its title, or without it and naming `author` when not null. */
function relatedLine(ref, author) {
  const status = ref.status ?? "not on the board";
  const pr = ref.mergedPrUrl ? `, merged in ${ref.mergedPrUrl}` : "";
  const facts = `${ref.state.toLowerCase()}, ${status}${pr}`;
  if (author !== null) {
    return `  #${ref.number} (${ref.kind}): ${facts} (title withheld: written by ${author})`;
  }
  return `  #${ref.number} (${ref.kind}) ${ref.title}: ${facts}`;
}

/** Issue numbers listed under `## Blocked by` (empty for `none` or a missing section). */
export function parseBlockers(body) {
  const text = parseSections(body).sections.get("Blocked by") ?? "";
  return [...new Set([...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))];
}

/** Proof criterion ids (`P1`, `P2`, …) in the order they appear. */
export function proofIds(body) {
  const text = parseSections(body).sections.get("Proof criteria") ?? "";
  const ids = text
    .split("\n")
    .map((line) => PROOF_LINE.exec(line)?.[1])
    .filter((id) => id !== undefined);
  return [...new Set(ids)];
}

/** First non-empty line `# <title>` is the title; the rest is the body. */
export function parseTicketFile(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  const title = first === -1 ? undefined : /^# (.+)$/.exec(lines[first])?.[1]?.trim();
  if (!title) return null;
  return {
    title,
    body: `${lines
      .slice(first + 1)
      .join("\n")
      .trim()}\n`,
  };
}

/** Branch-name slug: lowercase ASCII words joined by `-`, at most `max` characters. */
export function slug(title, max = 40) {
  const words = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return words.slice(0, max).replace(/-+$/, "") || "ticket";
}

/** A `<details>` block titled `label` around `markdown`. */
function folded(label, markdown) {
  return `<details><summary>${label}</summary>\n\n${markdown.trim()}\n\n</details>`;
}

/** The `## Review` section's text: a head line and the folded record, or why there is none. */
function reviewText(review) {
  if (review === null) return renderReview(review);
  return `${reviewHead(review)}\n\n${folded("Reviewer and findings", renderReview(review))}`;
}

/**
 * Pull request body: closing keyword, the owner's part `top` (`renderTop`; empty: none), proof
 * criteria section (`criteriaSection`; null: none), evidence (`{ summary, total, failed }`: the
 * markdown of `evidence.mjs summary`, folded under a count of the runs and the ids that failed),
 * review record (null: none recorded; folded under its verdict and counts), protected paths.
 */
export function renderPrBody({ issue, top = "", evidence, hits, review = null, criteria = null }) {
  const protectedList = hits.length
    ? hits.map((h) => `- \`${h.file}\` ← \`${h.pattern}\``).join("\n")
    : "none";
  return [
    `Closes #${issue}`,
    "",
    ...(top === "" ? [] : [top.trim(), ""]),
    ...(criteria === null ? [] : ["## Proof criteria", "", criteria.trim(), ""]),
    "## Evidence",
    "",
    evidenceHead(evidence.total, evidence.failed),
    "",
    folded("Proof table and transcripts", evidence.summary),
    "",
    "## Review",
    "",
    reviewText(review),
    "",
    "## Protected paths",
    "",
    protectedList,
    "",
  ].join("\n");
}

/**
 * What the auto-merge line says about the identity `facts` that arms it: `who`, the squash
 * commit's `author`, and `unchecked`, what of the ruleset `ship` cannot compare (#130: the App
 * token cannot see the bypass actors, so the owner checks them).
 */
function armingIdentity(facts) {
  if (facts.kind !== "app") {
    return {
      who: "the shared login",
      author: "the squash commit gets GitHub's default author",
      unchecked: "",
    };
  }
  return {
    who: `\`${facts.login}\``,
    author: `the squash commit is authored by \`${facts.email}\``,
    unchecked:
      " (bypass actors not compared: the App token cannot see them; the owner checks them with `node tools/setup/github.mjs`)",
  };
}

function mergeLine({ facts, hits, autoMerge, codeOwner }) {
  const owner = codeOwner === undefined ? "a human" : `the code owner \`@${codeOwner}\``;
  const human = `not armed: this PR waits for an approval and a merge by ${owner}`;
  if (hits.length > 0) return `${human} (it changes protected paths or paths outside agentPaths)`;
  if (!autoMerge.enabled) return `${human} (autoMerge.enabled is false)`;
  if (autoMerge.override === undefined) return `${human} (autoMerge has no override)`;
  const { who, author, unchecked } = armingIdentity(facts);
  const when = autoMerge.mode === "poll" ? "merged by" : "armed by";
  const conditions = `the \`${PROTECTED_CHECK}\` check passes and the ruleset on \`${RULESET_BRANCH}\` matches \`${EXPECTED_RULESET_FILE}\`${unchecked}`;
  return `${when} ${who} once ${conditions}, otherwise not armed and this PR waits for ${owner}; ${author}`;
}

/** The tracker line of the `## Identity` section under the App (`facts.tracker`, #127). */
function trackerLine(facts) {
  return facts.tracker === "github-labels"
    ? `- Tracker: issue labels, read and written by \`${facts.login}\`.`
    : "- Project board: updated with the ambient `gh` login (an App cannot use a user-owned Project).";
}

/**
 * The `## Identity` section of the PR body (#125): who pushed and opened the PR, whether and by
 * whom auto-merge is armed, and, under the App, who updates the tracker.
 * `facts`: `{ kind: "app", login, appId, email, tracker }` or `{ kind: "shared", reason }`;
 * `hits`: the files that need a human; `autoMerge` and `codeOwner` from the policy.
 */
export function renderIdentitySection(inputs) {
  const { facts } = inputs;
  const actor =
    facts.kind === "app"
      ? `\`${facts.login}\` (GitHub App ${facts.appId})`
      : `the shared login (${facts.reason})`;
  const lines = [
    "## Identity",
    "",
    `- Pushed and opened by ${actor}.`,
    `- Auto-merge: ${mergeLine(inputs)}.`,
  ];
  if (facts.kind === "app") lines.push(trackerLine(facts));
  return `${lines.join("\n")}\n`;
}

/** The PR body `body` with the `## Identity` section of `facts`, `hits` and `policy` appended. */
function withIdentity(body, { facts, hits, policy }) {
  const { autoMerge, codeOwner } = policy;
  const section = renderIdentitySection({ facts, hits, autoMerge, codeOwner });
  return `${body.trimEnd()}\n\n${section}`;
}

/**
 * The PR body `ship` writes for `plan` (from `shipPlan`): `renderPrBody` with the owner's part
 * (`renderTop` over `ownerTodos`) and the `## Identity` section. `parts`: `issue`; `summary`, the
 * `{ summary, fallback }` of `summaryDecision`; `evidence`, `hits`, `review` and `criteria` as
 * `renderPrBody` takes them; `frozen`, the validated `criteria.json` (null: none); `facts`, the
 * identity `ship` acts as; `opener`, the login that opened the PR (null: the shared login);
 * `target`, the PR as `{ pr, repo }` for the owner's command (absent before it is open);
 * `overlap`, the to-do of `overlapTodo` (absent or null: none); `outsideScope`, the changed files
 * outside the ticket's Scope (`scopeReport`; absent or empty: none); `policy`.
 */
export function shipPrBody(parts, plan) {
  const { issue, summary, hits, review, frozen, facts, opener, overlap, policy } = parts;
  const todos = ownerTodos({
    plan,
    hits,
    opener,
    codeOwner: policy.codeOwner,
    target: parts.target,
    criteriaChanges: frozen?.changes.length ?? 0,
    overlap,
    outsideScope: parts.outsideScope,
    review,
    afterMerge: summary.summary?.afterMerge ?? [],
  });
  const top = renderTop({ issue, summary: summary.summary, fallback: summary.fallback, todos });
  return withIdentity(renderPrBody({ ...parts, top }), { facts, hits, policy });
}

/**
 * Sections `ship` writes even when this body lacks them, so a summary dropped later is not kept
 * as hand-added; `## After merge` never becomes a PR section (its steps are to-dos).
 */
const OWN_SECTIONS = [...SUMMARY_SECTIONS.filter((name) => name !== "After merge"), TODO_SECTION];

/**
 * The PR body `ship` writes over `oldBody` (null for a new PR): the generated body, followed by
 * every `## ` section of the old body that neither the generated body nor `OWN_SECTIONS` contain,
 * kept verbatim, so notes added by hand survive a re-ship.
 */
export function mergePrBody(oldBody, generated) {
  const own = new Set([...parseSections(generated).sections.keys(), ...OWN_SECTIONS]);
  const kept = [];
  let current = null;
  for (const { line, h2 } of markdownLines(oldBody ?? "")) {
    if (h2 !== null) {
      current = own.has(h2) ? null : [line];
      if (current) kept.push(current);
      continue;
    }
    current?.push(line);
  }
  if (kept.length === 0) return generated;
  return `${generated.trimEnd()}\n\n${kept.map((lines) => lines.join("\n").trimEnd()).join("\n\n")}\n`;
}

/** A PR body as GitHub may store it back: LF line ends, no trailing whitespace. */
function storedBody(body) {
  return (body ?? "").replaceAll("\r\n", "\n").trimEnd();
}

/**
 * Whether `ship` must edit the open PR `existing` (`{ title, body }`) to show `title` and `body`.
 * An edit fires the `edited` event, on which `protected-paths` judges the PR again, so a re-ship
 * that would change nothing edits nothing. Line ends and trailing whitespace do not count as a change.
 */
export function prNeedsEdit(existing, title, body) {
  return existing.title !== title || storedBody(existing.body) !== storedBody(body);
}

/**
 * Conventional PR title (the squash commit title): `<type>(<scope>): <title>`. `type` comes from
 * `## Playbook`, `scope` from the first module label the issue carries; a title that is
 * conventional already is kept. Null when the playbook is unknown.
 */
export function prTitle(issue) {
  if (CONVENTIONAL_TITLE.test(issue.title)) return issue.title;
  const type = PR_TYPES.get(parseSections(issue.body ?? "").sections.get("Playbook") ?? "");
  if (type === undefined) return null;
  const labels = new Set((issue.labels ?? []).map((label) => label.name));
  const scope = PR_SCOPES.find((name) => labels.has(name));
  return scope === undefined ? `${type}: ${issue.title}` : `${type}(${scope}): ${issue.title}`;
}
