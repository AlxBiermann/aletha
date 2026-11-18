import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { protectedFiles } from "./gate/checks/protected-paths.mjs";
import {
  CRITERIA_FILE,
  bundleDir,
  criteriaPath,
  readBundle,
  readCriteria,
  textHash,
} from "./lib/evidence-bundle.mjs";
import { branchPattern, changedFiles, currentBranch, issueFromBranch } from "./lib/git.mjs";
import { POLICY_FILE, loadPolicy, validatePolicy } from "./lib/policy.mjs";
import { ROOT, run } from "./lib/sh.mjs";
import {
  REVIEW_HINT,
  changedHash,
  codeSpan,
  prReview,
  readReview,
  renderReview,
  reviewRequired,
  reviewedFiles,
} from "./review.mjs";

const USAGE = `usage:
  node tools/ticket.mjs lint <N>
  node tools/ticket.mjs new <file.md> [--status Backlog|Ready] [--priority P0|P1|P2]
                                      [--size XS|S|M|L|XL] [--milestone <name>] [--label a,b]
  node tools/ticket.mjs next
  node tools/ticket.mjs start <N>
  node tools/ticket.mjs coverage [--root <dir>]
  node tools/ticket.mjs ship [--criteria-changed "<reason>"]
  node tools/ticket.mjs block <N> "<question>"`;

const SECTIONS = ["Goal", "Proof criteria", "Scope", "PRD", "Blocked by", "Playbook"];
/** Playbook → conventional commit type of the PR title. */
const PR_TYPES = new Map([
  ["feature", "feat"],
  ["bugfix", "fix"],
  ["chore", "chore"],
]);
const PLAYBOOKS = [...PR_TYPES.keys()];
// `[X]` counts as ticked, as on GitHub and in `normaliseCriteria`: a criterion whose box changes
// case keeps both its id and the frozen hash.
const PROOF_LINE = /^- \[[ xX]\] \*\*(P\d+)\*\* .+/;
const PROOF_FORMAT = '"- [ ] **P<n>** <behavior>"';
const BLOCKED_BY = /^#\d+(\s*,\s*#\d+)*$/;
const RELATED_KINDS = ["pattern", "touches", "follow-up-of"];
const RELATED_LINE = new RegExp(`^- #(\\d+) \\((${RELATED_KINDS.join("|")})\\): (\\S.*)$`);
const RELATED_FORMAT = '"- #<N> (<kind>): <why>"';
const RELATED_ACTIVE = ["In progress", "In review"];
const MERGE_TIMEOUT_MS = 15 * 60 * 1000;
const NO_CHECKS_WAIT_MS = 60 * 1000;
const FAILED_LOG_LINES = 80;
const STATUS_SETTLE_MS = 3000;
const ISSUE_FIELDS = "number,title,body,state,url,labels,author";
/** Fields of listed `main-red` issues: `trustedMainRed` reads the labels and the author. */
const RED_FIELDS = "number,title,labels,author";
/** Commits `start` lists when it resumes a branch. */
const RESUME_COMMITS = 20;
/** Module of the judge on origin/main whose allowlist decides whether `criteria.json` may exist. */
const JUDGE_BUNDLE_MODULE = "tools/lib/evidence-bundle.mjs";
/** Statuses `new` files tickets with; an existing issue in another status is in work. */
const NEW_STATUSES = ["Backlog", "Ready"];
const PR_SCOPES = ["verify", "guardrails", "loop", "gates", "cockpit", "factory", "process"];
const CONVENTIONAL_TITLE = /^[a-z]+(\([a-z0-9-]+\))?!?: /;
const CHECKS_GREEN = ["pass", "skipping"];
/** A cancelled check may be superseded by a newer run (`cancel-in-progress`); wait this long. */
const CANCELLED_GRACE_MS = 2 * 60 * 1000;
const HOOKS_DIR = ".githooks";
const PRE_PUSH_HOOK = `${HOOKS_DIR}/pre-push`;

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)

/**
 * Lines of a markdown body as `{ line, h2, h1 }`: `h2` is the name of a `## ` heading, `h1` marks a
 * `# ` heading; lines inside fenced code are never headings.
 */
function markdownLines(body) {
  const lines = [];
  let fence = null;
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    let h2 = null;
    let h1 = false;
    if (fence === null && marker === undefined) {
      h2 = /^## (?!#)(.+?)\s*$/.exec(line)?.[1] ?? null;
      h1 = h2 === null && /^# /.test(line);
    }
    if (marker !== undefined) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    }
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

/** Lint errors for an agent-workable ticket body; empty means valid. */
export function lintTicketBody(body) {
  const { sections, duplicates } = parseSections(body);
  const errors = [];
  for (const name of new Set(duplicates)) {
    if (SECTIONS.includes(name) || name === "Related") {
      errors.push(`section "## ${name}" appears more than once`);
    }
  }
  for (const name of SECTIONS) {
    const text = sections.get(name);
    if (text === undefined) errors.push(`missing section "## ${name}"`);
    else if (text === "") errors.push(`section "## ${name}" is empty`);
  }

  const proof = sections.get("Proof criteria");
  if (proof) {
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
  }

  const blocked = sections.get("Blocked by");
  if (blocked && blocked !== "none" && !BLOCKED_BY.test(blocked)) {
    errors.push(`"## Blocked by" must be "none" or one line like "#12, #13"; got "${blocked}"`);
  }

  const playbook = sections.get("Playbook");
  if (playbook && !PLAYBOOKS.includes(playbook)) {
    errors.push(`"## Playbook" must be one of ${PLAYBOOKS.join(", ")}; got "${playbook}"`);
  }

  const related = sections.get("Related");
  if (related !== undefined) {
    const kinds = `kind is one of ${RELATED_KINDS.join(", ")}`;
    const lines = related.split("\n").filter((line) => /^[-*] /.test(line));
    if (lines.length === 0) {
      errors.push(`"## Related" needs at least one line like ${RELATED_FORMAT}; ${kinds}`);
    }
    for (const line of lines) {
      if (!RELATED_LINE.test(line)) {
        errors.push(`"## Related" line "${line}" does not match ${RELATED_FORMAT}; ${kinds}`);
      }
    }
  }
  return errors;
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
 * `{ number, kind, title, state, status, mergedPrUrl }`, or `{ number, kind, error }` when the
 * lookup failed. Empty when there are no references.
 */
export function relatedStatusLines(refs) {
  if (refs.length === 0) return [];
  const lines = ["Related:"];
  const warnings = [];
  for (const ref of refs) {
    if (ref.error !== undefined) {
      lines.push(`  #${ref.number} (${ref.kind}): lookup failed: ${ref.error}`);
      continue;
    }
    const status = ref.status ?? "not on the board";
    const pr = ref.mergedPrUrl ? `, merged in ${ref.mergedPrUrl}` : "";
    lines.push(
      `  #${ref.number} (${ref.kind}) ${ref.title}: ${ref.state.toLowerCase()}, ${status}${pr}`,
    );
    if (ref.kind === "touches" && RELATED_ACTIVE.includes(ref.status)) {
      warnings.push(
        `warning: #${ref.number} touches the same area and is ${ref.status}; expect to merge main (git merge origin/main) before ship`,
      );
    }
  }
  return [...lines, ...warnings];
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

/**
 * What `start` prints when it checks out an existing ticket branch: the branch, how many commits
 * it has that main lacks, and the newest `RESUME_COMMITS` of them (`commits`: `git log` lines,
 * newest first).
 */
export function resumeNotice(branch, commits) {
  const k = commits.length;
  const more = k > RESUME_COMMITS ? ` (newest ${RESUME_COMMITS} shown)` : "";
  const head = `resuming ${branch}: ${k} commit${k === 1 ? "" : "s"} not on main${more}`;
  return [head, ...commits.slice(0, RESUME_COMMITS).map((commit) => `  ${commit}`)].join("\n");
}

/**
 * Whether `issue` is a `main-red` ticket CI filed: it has the label and its author is the Actions
 * bot (`gh` JSON: `author: { is_bot: true, login: "app/github-actions" }`; REST: login
 * `github-actions[bot]`, a login no user can have). A label anyone set counts for nothing.
 */
export function trustedMainRed(issue) {
  if (!hasLabel(issue, "main-red")) return false;
  const author = issue.author ?? issue.user ?? null;
  if (typeof author !== "object" || author === null) return false;
  return (
    (author.is_bot === true && author.login === "app/github-actions") ||
    author.login === "github-actions[bot]"
  );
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

/** Paths from `git status --porcelain=v1 -z` (both sides of renames and copies). */
export function parsePorcelainZ(out) {
  const parts = out.split("\0");
  const paths = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") paths.push(parts[++i]);
  }
  return paths;
}

/**
 * Pull request body: closing keyword, proof criteria section (`criteriaSection`; null: none),
 * evidence summary, review record (null: none recorded), protected paths.
 */
export function renderPrBody(
  issue,
  evidenceSummary,
  protectedHits,
  review = null,
  criteria = null,
) {
  const protectedList = protectedHits.length
    ? protectedHits.map((h) => `- \`${h.file}\` ← \`${h.pattern}\``).join("\n")
    : "none";
  return [
    `Closes #${issue}`,
    "",
    ...(criteria === null ? [] : ["## Proof criteria", "", criteria.trim(), ""]),
    "## Evidence",
    "",
    evidenceSummary.trim(),
    "",
    "## Review",
    "",
    renderReview(review),
    "",
    "## Protected paths",
    "",
    protectedList,
    "",
  ].join("\n");
}

/**
 * The PR body `ship` writes over `oldBody` (null for a new PR): the generated body, followed by
 * every `## ` section of the old body that the generated body does not contain, kept verbatim, so
 * notes added by hand survive a re-ship.
 */
export function mergePrBody(oldBody, generated) {
  const own = new Set(parseSections(generated).sections.keys());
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

/**
 * One state for a set of check buckets (`gh pr checks --json bucket`): `fail` when one failed or
 * is unknown, else `cancel` when one was cancelled, else `pending` when one is pending or none
 * is reported, else `pass` (every bucket `pass` or `skipping`).
 */
export function checksState(buckets) {
  const known = [...CHECKS_GREEN, "pending", "cancel"];
  if (buckets.some((b) => !known.includes(b))) return "fail";
  if (buckets.includes("cancel")) return "cancel";
  if (buckets.length === 0 || buckets.includes("pending")) return "pending";
  return "pass";
}

/**
 * What ship does when `gh pr checks --watch` ended with exit 0 (it also ends on cancelled checks):
 * `green` (every check passed), `wait` (still pending, or cancelled for less than the grace period a
 * superseding run needs to appear), or `red`. `sinceStart`/`sinceCancel`: ms waited in total and
 * since a cancelled check was first seen.
 */
export function watchVerdict(state, { sinceStart, sinceCancel }) {
  if (state === "pass") return "green";
  if (state === "cancel") return sinceCancel < CANCELLED_GRACE_MS ? "wait" : "red";
  if (state === "pending") return sinceStart < MERGE_TIMEOUT_MS ? "wait" : "red";
  return "red";
}

/**
 * Whether `start` takes a ticket with board `status`. `pr` matters for `In review` only: the
 * ticket's open PR as `{ url, checks }` (`checks`: buckets of its required checks from
 * `gh pr checks --required`), or null without one. A `mainRed` ticket (filed by CI, maybe without
 * a board item or status) starts from any status except a green `In review` PR. Returns
 * `{ start: true, setStatus, disarm }` (`disarm`: cancel a pending auto-merge on the PR before
 * work resumes) or `{ start: false, cause }`.
 */
export function startStatusDecision({ status, pr, mainRed = false }) {
  if (status === "In progress") return { start: true, setStatus: false, disarm: false };
  if (status === "In review") {
    if (pr === null) return { start: true, setStatus: true, disarm: false };
    if (checksState(pr.checks) !== "pass") return { start: true, setStatus: true, disarm: true };
    return { start: false, cause: `awaiting human merge: ${pr.url}` };
  }
  if (status === "Ready" || mainRed) return { start: true, setStatus: true, disarm: false };
  return {
    start: false,
    cause: `status is "${status ?? "none"}"; start takes Ready, In progress, or In review with a red or pending PR`,
  };
}

/**
 * Whether `ship` runs the gate itself before `git push`. It does not when the push runs it: git
 * uses this repo's hooks (`hooksPath` resolves to `<root>/.githooks`), the pre-push hook is
 * executable, and the push publishes commits (the hook skips the gate for an up-to-date push).
 */
export function shipRunsGate({ root, hooksPath, hookExecutable, publishes }) {
  const hooksDir = resolve(root, HOOKS_DIR);
  const hookActive = hooksPath !== "" && resolve(root, hooksPath) === hooksDir;
  return !(hookActive && hookExecutable && publishes);
}

/**
 * Protected files among `files`, matched against the union of the base branch's and the working
 * tree's `protectedPaths`: a PR can add protection but never remove it from its own files.
 */
export function shipProtectedHits(files, basePolicy, headPolicy) {
  const patterns = [...new Set([...basePolicy.protectedPaths, ...headPolicy.protectedPaths])];
  return protectedFiles(files, { protectedPaths: patterns });
}

/**
 * What `ship` does once the PR exists. Inputs:
 * - `hits`: protected files from `shipProtectedHits`;
 * - `autoMerge`: `policy.autoMerge` (`enabled`, `mode`);
 * - `protectedCheck`: conclusion of the `protected-paths` check on the PR head (it runs
 *   base-branch code), null while it has not completed;
 * - `armed`: auto-merge may be enabled on GitHub (this ship enabled it);
 * - `refused`: ship gives up after the ticket went In review (red check, timeout, BEHIND/DIRTY).
 * Returns `{ path, disarm, arm, wait, status }`: `path` is `human` (a human merges once the
 * required checks are green), `await-check` (wait for `protected-paths`, then plan again), `merge`
 * (merge when checks are green) or `refuse`; `disarm` cancels a pending auto-merge first; `arm`
 * enables native auto-merge; `wait` is the checks ship waits for before its final line
 * (`required`, `all`, or null); `status` is the board status the ticket must hold afterwards.
 */
export function shipPlan({ hits, autoMerge, protectedCheck, armed, refused = false }) {
  if (refused) {
    return { path: "refuse", disarm: armed, arm: false, wait: null, status: "In progress" };
  }
  const checkFailed = protectedCheck !== null && protectedCheck !== "success";
  if (hits.length > 0 || !autoMerge.enabled || checkFailed) {
    // protected-paths is red by design here; the required checks must still be green.
    return { path: "human", disarm: true, arm: false, wait: "required", status: "In review" };
  }
  if (protectedCheck === null) {
    return { path: "await-check", disarm: armed, arm: false, wait: null, status: "In review" };
  }
  const arm = autoMerge.mode === "native";
  return { path: "merge", disarm: false, arm, wait: "all", status: "In review" };
}

// ---------------------------------------------------------------------------------------------
// Process helpers

class UsageError extends Error {}

/** A refusal names its cause (message) and the next step. Exported for tests. */
export class Refusal extends Error {
  constructor(cause, next) {
    super(cause);
    this.next = next;
  }
}

function say(text) {
  process.stdout.write(`${text}\n`);
}

function tail(text, n) {
  return text.trimEnd().split("\n").slice(-n).join("\n");
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isExecutable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function withTempFile(content, fn) {
  const dir = mkdtempSync(join(tmpdir(), "trellis-ticket-"));
  try {
    const file = join(dir, "body.md");
    writeFileSync(file, content);
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function parseArgs(argv, valueFlags = []) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (!valueFlags.includes(name)) throw new UsageError(`unknown flag ${arg}`);
    const value = argv[++i];
    if (value === undefined || value === "") throw new UsageError(`${arg} needs a value`);
    flags[name] = value;
  }
  return { positional, flags };
}

function issueNumber(raw) {
  const match = /^#?(\d+)$/.exec(raw ?? "");
  if (!match) throw new UsageError(`expected an issue number, got "${raw ?? ""}"`);
  return Number(match[1]);
}

function git(args) {
  return run("git", args);
}

/** Runs git; refuses on failure with its output, returns stdout only (stderr is never data). */
function gitOk(args, next = "fix the cause shown above, then run the command again") {
  const result = git(args);
  if (result.code !== 0) {
    throw new Refusal(`git ${args.join(" ")} failed:\n${tail(result.out, 20)}`, next);
  }
  return result.stdout;
}

const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };

function gh(args, opts = {}) {
  return run("gh", args, { ...opts, env: GH_ENV });
}

/** Runs gh; refuses on failure with its output, returns stdout only (stderr is never data). */
function ghOk(args) {
  const result = gh(args);
  if (result.code !== 0) {
    throw new Refusal(
      `gh ${args.join(" ")} failed:\n${tail(result.out, 20)}`,
      "check `gh auth status` and the message above, then run the command again",
    );
  }
  return result.stdout;
}

function ghJson(args) {
  const out = ghOk(args);
  try {
    return JSON.parse(out);
  } catch {
    throw new Refusal(
      `gh ${args.join(" ")} returned output that is not JSON:\n${tail(out, 20)}`,
      "check `gh --version` and the message above, then run the command again",
    );
  }
}

function fetchIssue(repo, n) {
  return ghJson(["issue", "view", String(n), "-R", repo, "--json", ISSUE_FIELDS]);
}

function hasLabel(issue, name) {
  return (issue.labels ?? []).some((label) => label.name === name);
}

function openIssues(repo, label, fields = "number,title") {
  const list = ghJson([
    "issue",
    "list",
    "-R",
    repo,
    "--label",
    label,
    "--state",
    "open",
    "--json",
    fields,
    "--limit",
    "200",
  ]);
  return list.sort((a, b) => a.number - b.number);
}

/** Blockers that are neither closed nor merged. */
function openBlockers(repo, numbers, cache = new Map()) {
  return numbers.filter((n) => {
    if (!cache.has(n)) {
      cache.set(n, ghJson(["issue", "view", String(n), "-R", repo, "--json", "state"]).state);
    }
    const state = cache.get(n);
    return state !== "CLOSED" && state !== "MERGED";
  });
}

/** Fetched state of each `## Related` reference; a failed lookup is reported, never refused. */
function fetchRelated(board, refs) {
  return refs.map((ref) => {
    try {
      const issue = ghJson([
        "issue",
        "view",
        String(ref.number),
        "-R",
        board.repo,
        "--json",
        "title,state,closedByPullRequestsReferences",
      ]);
      let mergedPrUrl = null;
      if (issue.state === "CLOSED") {
        for (const pr of issue.closedByPullRequestsReferences ?? []) {
          if (ghJson(["pr", "view", pr.url, "--json", "state"]).state === "MERGED") {
            mergedPrUrl = pr.url;
            break;
          }
        }
      }
      const status = board.item(ref.number)?.status ?? null;
      return { ...ref, title: issue.title, state: issue.state, status, mergedPrUrl };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ...ref, error: tail(error.message, 1) };
    }
  });
}

function markerPath(n) {
  return join(ROOT, ".trellis", ".cache", `blocked-${n}`);
}

/** Value of a project field on a board item (`status`, `priority`). */
export function fieldValue(item, name) {
  return item[name.toLowerCase()] ?? null;
}

const SINGLE_SELECT_NAME = "... on ProjectV2ItemFieldSingleSelectValue { name }";

const PROJECT_QUERY = `query($owner: String!, $number: Int!) {
  repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) {
    id
    fields(first: 30) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
  } } }
}`;

const BOARD_QUERY = `query($owner: String!, $number: Int!, $cursor: String) {
  repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) {
    items(first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        content { ... on Issue { number state title repository { nameWithOwner } } }
        status: fieldValueByName(name: "Status") { ${SINGLE_SELECT_NAME} }
        priority: fieldValueByName(name: "Priority") { ${SINGLE_SELECT_NAME} }
      }
    }
  } } }
}`;

const ISSUE_ITEMS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) {
    projectItems(first: 10) { nodes {
      id
      project { number }
      status: fieldValueByName(name: "Status") { ${SINGLE_SELECT_NAME} }
    } }
  } }
}`;

/** `gh api graphql`; numbers are passed typed, null variables are omitted. Returns `data`. */
function graphql(query, variables) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [name, value] of Object.entries(variables)) {
    if (value === null || value === undefined) continue;
    args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
  }
  const result = gh(args);
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = null;
  }
  if (result.code !== 0 || !parsed?.data) {
    throw new Refusal(
      `GitHub GraphQL query failed (${JSON.stringify(variables)}):\n${tail(result.out, 20)}`,
      "check `gh auth status` and the GitHub API rate limit (gh api rate_limit), then run the command again",
    );
  }
  return parsed.data;
}

/**
 * GitHub project board. Project id and single-select fields are read once per process; items are
 * read with minimal GraphQL selections (one point per 100 items).
 */
class Board {
  constructor(policy) {
    this.owner = policy.board.owner;
    this.number = Number(policy.board.number);
    const [repoOwner, repoName] = policy.board.repo.split("/");
    this.repo = policy.board.repo;
    this.repoOwner = repoOwner;
    this.repoName = repoName;
  }

  get project() {
    if (!this.cachedProject) {
      const data = graphql(PROJECT_QUERY, { owner: this.owner, number: this.number });
      const project = data.repositoryOwner?.projectV2;
      if (!project) {
        throw new Refusal(
          `project ${this.owner}/${this.number} not found`,
          "fix board.owner and board.number in .trellis/policy.json",
        );
      }
      this.cachedProject = {
        id: project.id,
        fields: project.fields.nodes.filter((field) => field.name !== undefined),
      };
    }
    return this.cachedProject;
  }

  get projectId() {
    return this.project.id;
  }

  field(name) {
    const field = this.project.fields.find((f) => f.name === name);
    if (!field || !Array.isArray(field.options)) {
      throw new Refusal(
        `project ${this.owner}/${this.number} has no single-select field "${name}"`,
        `add the field to the project board, then run the command again`,
      );
    }
    return field;
  }

  /** `{ fieldId, optionId, field, name }`; an unknown option name refuses with the options. */
  option(fieldName, optionName) {
    const field = this.field(fieldName);
    const option = field.options.find((o) => o.name === optionName);
    if (!option) {
      throw new Refusal(
        `unknown ${fieldName} "${optionName}"; existing: ${field.options.map((o) => o.name).join(", ")}`,
        `use one of the existing ${fieldName} names`,
      );
    }
    return { fieldId: field.id, optionId: option.id, field: fieldName, name: optionName };
  }

  /** Rank of an option in board order (unset or unknown sorts last). */
  rank(fieldName, optionName) {
    const index = this.field(fieldName).options.findIndex((o) => o.name === optionName);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  }

  /**
   * Issue items of this repo on the board:
   * `{ id, status, priority, content: { type, number, state, title, repository } }`.
   */
  items() {
    const items = [];
    let cursor = null;
    do {
      const variables = { owner: this.owner, number: this.number, cursor };
      const page = graphql(BOARD_QUERY, variables).repositoryOwner?.projectV2?.items;
      if (!page) {
        throw new Refusal(
          `project ${this.owner}/${this.number} not found`,
          "fix board.owner and board.number in .trellis/policy.json",
        );
      }
      for (const node of page.nodes) {
        const content = node.content;
        if (typeof content?.number !== "number") continue;
        const repo = content.repository.nameWithOwner;
        if (repo.toLowerCase() !== this.repo.toLowerCase()) continue;
        items.push({
          id: node.id,
          status: node.status?.name ?? null,
          priority: node.priority?.name ?? null,
          content: {
            type: "Issue",
            number: content.number,
            state: content.state,
            title: content.title,
            repository: repo,
          },
        });
      }
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);
    return items;
  }

  /** The board item of one issue as `{ id, status }`, or null when it is not on the board. */
  item(n) {
    const variables = { owner: this.repoOwner, name: this.repoName, number: n };
    const nodes = graphql(ISSUE_ITEMS_QUERY, variables).repository?.issue?.projectItems.nodes;
    const node = (nodes ?? []).find((candidate) => candidate.project?.number === this.number);
    return node ? { id: node.id, status: node.status?.name ?? null } : null;
  }

  addItem(url) {
    return ghJson([
      "project",
      "item-add",
      String(this.number),
      "--owner",
      this.owner,
      "--url",
      url,
      "--format",
      "json",
    ]).id;
  }

  /** Re-reads the issue's Status and sets it only if it differs (adds a missing item). */
  ensureStatus(n, url, option) {
    const item = this.item(n);
    if (item && item.status === option.name) return;
    this.set(item?.id ?? this.addItem(url), option);
  }

  set(itemId, option) {
    ghOk([
      "project",
      "item-edit",
      "--id",
      itemId,
      "--project-id",
      this.projectId,
      "--field-id",
      option.fieldId,
      "--single-select-option-id",
      option.optionId,
    ]);
  }
}

// ---------------------------------------------------------------------------------------------
// Commands

function cmdLint(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length !== 1) throw new UsageError("lint takes exactly one issue number");
  const n = issueNumber(positional[0]);
  const repo = ctx.policy.board.repo;
  const errors = lintTicketBody(fetchIssue(repo, n).body ?? "");
  if (errors.length) {
    for (const error of errors) process.stderr.write(`#${n}: ${error}\n`);
    throw new Refusal(
      `#${n} is not agent-ready (${errors.length} problem(s))`,
      `fix the body following .github/ISSUE_TEMPLATE/ticket.md: gh issue edit ${n} -R ${repo} --body-file <file>`,
    );
  }
  say(`#${n}: ok`);
}

/**
 * `new` once the ticket file is valid, safe to re-run: an open issue with exactly `title` is reused
 * instead of created again (unless work on it has started); then the issue goes on the board with
 * its fields, Status last. A refusal after the issue exists names it and the command that puts it
 * on the board.
 * `ops`: `findOpenIssue(title)` → `{ number, url }` or null; `itemStatus(number)` → board Status
 * or null; `createIssue()` → `{ number, url }`; `addItem(url)` → item id; `set(itemId, option)`;
 * `settle()`; `ensureStatus(number, url, option)`; `itemAddCommand(url)` → the
 * `gh project item-add` command; `say(text)`. Returns the number.
 */
export function newTicket({ title, fieldOptions, statusOption }, ops) {
  const existing = ops.findOpenIssue(title);
  if (existing) {
    const n = existing.number;
    const status = ops.itemStatus(n);
    if (status !== null && !NEW_STATUSES.includes(status)) {
      throw new Refusal(
        `#${n} has this title and is ${status}; new does not touch a ticket in work`,
        `give the new ticket another title, or follow #${n} instead`,
      );
    }
    ops.say(
      `new: #${n} has this title and is open; reusing it (body, labels, milestone unchanged)`,
    );
  }
  const issue = existing ?? ops.createIssue();
  let itemId = null;
  try {
    itemId = ops.addItem(issue.url);
    for (const option of fieldOptions) ops.set(itemId, option);
    // Built-in project workflows may overwrite Status right after item-add: set it last, verify.
    ops.set(itemId, statusOption);
    ops.settle();
    ops.ensureStatus(issue.number, issue.url, statusOption);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const what = existing ? `#${issue.number} reused` : `#${issue.number} created`;
    const where = itemId === null ? "not on board" : "on board, fields not set";
    throw new Refusal(
      `${what}, ${where}:\n${error.message}`,
      `${error.next}; then run the same new command again (it reuses #${issue.number}), or add it by hand: \`${ops.itemAddCommand(issue.url)}\``,
    );
  }
  return issue.number;
}

function cmdNew(args, ctx) {
  const { positional, flags } = parseArgs(args, [
    "status",
    "priority",
    "size",
    "milestone",
    "label",
  ]);
  if (positional.length !== 1) throw new UsageError("new takes exactly one ticket file");
  const file = resolve(process.cwd(), positional[0]);
  if (!existsSync(file)) throw new UsageError(`ticket file not found: ${positional[0]}`);
  const ticket = parseTicketFile(readFileSync(file, "utf8"));
  if (!ticket) {
    throw new Refusal(
      `${positional[0]} does not start with a "# <title>" line`,
      "put the issue title on the first line as a level-1 heading",
    );
  }

  const status = flags.status ?? "Backlog";
  if (status === "Ready") {
    const errors = lintTicketBody(ticket.body);
    if (errors.length) {
      throw new Refusal(
        `${positional[0]} is not agent-ready:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
        "fix the file following .github/ISSUE_TEMPLATE/ticket.md, or file it with --status Backlog",
      );
    }
  }

  const policy = ctx.policy;
  const repo = policy.board.repo;
  const board = new Board(policy);
  const statusOption = board.option("Status", status);
  if (!NEW_STATUSES.includes(status)) {
    throw new Refusal(
      `new files tickets as Backlog or Ready, not "${status}"`,
      "use --status Backlog or --status Ready",
    );
  }
  const fieldOptions = [];
  if (flags.priority !== undefined) fieldOptions.push(board.option("Priority", flags.priority));
  if (flags.size !== undefined) fieldOptions.push(board.option("Size", flags.size));

  const issueUrl = (text) => {
    const match = /(https:\/\/\S+\/issues\/(\d+))/.exec(text);
    if (!match) {
      throw new Refusal(
        `gh issue create printed no issue URL:\n${tail(text, 20)}`,
        `find the issue with gh issue list -R ${repo}, then add it to the board`,
      );
    }
    return { number: Number(match[2]), url: match[1] };
  };
  const ops = {
    findOpenIssue: (title) =>
      ghJson([
        "issue",
        "list",
        "-R",
        repo,
        "--state",
        "open",
        "--json",
        "number,title,url",
        "--limit",
        "1000",
      ]).find((issue) => issue.title === title) ?? null,
    createIssue: () =>
      issueUrl(
        withTempFile(ticket.body, (bodyFile) =>
          ghOk([
            "issue",
            "create",
            "-R",
            repo,
            "--title",
            ticket.title,
            "--body-file",
            bodyFile,
            ...(flags.milestone === undefined ? [] : ["--milestone", flags.milestone]),
            ...(flags.label === undefined ? [] : ["--label", flags.label]),
          ]),
        ),
      ),
    itemStatus: (number) => board.item(number)?.status ?? null,
    addItem: (url) => board.addItem(url),
    set: (itemId, option) => board.set(itemId, option),
    settle: () => sleep(STATUS_SETTLE_MS),
    ensureStatus: (number, url, option) => board.ensureStatus(number, url, option),
    itemAddCommand: (url) =>
      `gh project item-add ${board.number} --owner ${board.owner} --url ${url}`,
    say,
  };
  const number = newTicket({ title: ticket.title, fieldOptions, statusOption }, ops);
  say(`#${number}`);
}

function cmdNext(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length) throw new UsageError("next takes no arguments");
  const policy = ctx.policy;
  const repo = policy.board.repo;

  const red = openIssues(repo, "main-red", RED_FIELDS).filter(trustedMainRed);
  if (red.length) {
    say(`#${red[0].number} ${red[0].title}`);
    say(`main is red; start: node tools/ticket.mjs start ${red[0].number}`);
    return;
  }

  const board = new Board(policy);
  const items = board.items();
  const byPriority = (a, b) =>
    board.rank("Priority", a.priority) - board.rank("Priority", b.priority) || a.number - b.number;
  const cache = new Map();

  const ready = items
    .filter((item) => item.content.state === "OPEN" && fieldValue(item, "Status") === "Ready")
    .map((item) => ({ number: item.content.number, priority: fieldValue(item, "Priority") }))
    .sort(byPriority);
  for (const candidate of ready) {
    const issue = fetchIssue(repo, candidate.number);
    if (issue.state !== "OPEN") continue;
    if (openBlockers(repo, parseBlockers(issue.body ?? ""), cache).length) continue;
    say(`#${issue.number} ${issue.title}`);
    say(`start: node tools/ticket.mjs start ${issue.number}`);
    return;
  }

  const priorities = new Map(
    items.map((item) => [item.content.number, fieldValue(item, "Priority")]),
  );
  const grooming = openIssues(repo, "needs-grooming", "number,title,body,labels")
    .filter((issue) => !hasLabel(issue, "needs-human"))
    .map((issue) => ({ ...issue, priority: priorities.get(issue.number) ?? null }))
    .sort(byPriority);
  for (const issue of grooming) {
    if (openBlockers(repo, parseBlockers(issue.body ?? ""), cache).length) continue;
    throw new Refusal(
      "nothing Ready with closed blockers on the board",
      `run the groom-ticket skill on #${issue.number} (${issue.title})`,
    );
  }
  throw new Refusal(
    "nothing Ready and nothing to groom with closed blockers",
    "file new work with node tools/ticket.mjs new <file.md>, or ask the owner for priorities",
  );
}

/**
 * Checks out the ticket's branch: an existing local one, else a remote one, else a new one from
 * origin/main. Returns `{ name, resumed }`; `resumed` is true for an existing branch.
 */
function checkoutBranch(policy, n, title) {
  const prefix = `${policy.branchPrefix}${n}-`;
  const refs = (pattern) =>
    gitOk(["for-each-ref", "--format=%(refname:short)", pattern])
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const local = refs(`refs/heads/${prefix}*`);
  if (local.length) {
    gitOk(["checkout", local[0]]);
    return { name: local[0], resumed: true };
  }
  const remote = refs(`refs/remotes/origin/${prefix}*`);
  if (remote.length) {
    const name = remote[0].replace(/^origin\//, "");
    gitOk(["checkout", "-b", name, "--track", remote[0]]);
    return { name, resumed: true };
  }
  const name = `${prefix}${slug(title)}`;
  gitOk(["checkout", "--no-track", "-b", name, "origin/main"]);
  return { name, resumed: false };
}

/** Commits on HEAD that origin/main lacks, newest first, as `<short sha> <subject>`. */
function commitsNotOnMain() {
  return gitOk(["log", "--no-color", "--format=%h %s", "origin/main..HEAD"])
    .split("\n")
    .filter((line) => line !== "");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Text of the evidence-bundle module on origin/main, the judge CI uses; null when unreadable. The
 * full ref: a tag named `origin/main` would win over the short name.
 */
function judgeBundleSource() {
  const shown = git(["show", `refs/remotes/origin/main:${JUDGE_BUNDLE_MODULE}`]);
  return shown.code === 0 ? shown.stdout : null;
}

/** The issue's normalised proof criteria and their hash; refuses when the section is missing. */
function liveCriteria(n, body) {
  try {
    const text = normaliseCriteria(body);
    return { text, hash: textHash(text) };
  } catch (error) {
    throw new Refusal(
      `#${n}: ${error.message}`,
      `add "- [ ] **P1** <behavior>" lines under "## Proof criteria" with gh issue edit ${n}`,
    );
  }
}

/** The validated `criteria.json` of #n under `root` (null: none); refuses when it is invalid. */
function frozenCriteria(n, root = ROOT) {
  const { criteria, errors } = readCriteria(root, n);
  if (errors.length) {
    const file = criteriaPath(n);
    throw new Refusal(
      `the frozen proof criteria of #${n} are invalid:\n${errors.map((e) => `  ${e}`).join("\n")}`,
      `restore ${file} from git history (git log -p -- ${file}); record a change of the criteria with ship --criteria-changed "<reason>", never by editing the file`,
    );
  }
  return criteria;
}

/**
 * `start`'s freeze: writes and commits `criteria.json` when the branch has none (and the judge on
 * origin/main knows the file); never overwrites one, and never writes one again after a commit of
 * this branch deleted it. Returns the line `start` prints.
 */
function freezeOnStart(n, body) {
  const file = criteriaPath(n);
  const { criteria: frozen, errors } = readCriteria(ROOT, n);
  if (errors.length) {
    return `warning: ${file} is invalid, so coverage and the gate refuse:\n${errors.map((e) => `  ${e}`).join("\n")}`;
  }
  const live = liveCriteria(n, body);
  if (frozen !== null) {
    const line = `criteria frozen ${frozen.frozenAt}: ${frozen.hash.slice(0, 12)} (${file})`;
    const verdict = criteriaVerdict({ frozen, liveHash: live.hash, issue: n });
    return verdict.ok ? line : `${line}\nwarning: ${verdict.cause}\nnext: ${verdict.next}`;
  }
  const deletedIn = gitOk([
    "log",
    "-1",
    "--format=%h",
    "refs/remotes/origin/main..HEAD",
    "--",
    file,
  ]).trim();
  if (deletedIn !== "") {
    throw new Refusal(
      `${file} was frozen on this branch and deleted in ${deletedIn}; start does not freeze #${n} again`,
      `restore it: git checkout ${deletedIn}^ -- ${file} && git commit -m "chore(evidence): #${n} restore frozen criteria" -- ${file}; record changed criteria with ship --criteria-changed "<reason>"`,
    );
  }
  if (!criteriaRequired(judgeBundleSource())) {
    return `criteria not frozen: the judge on origin/main does not know ${CRITERIA_FILE} yet`;
  }
  const record = freezeCriteria({ issue: n, criteria: live.text, at: today() });
  mkdirSync(join(ROOT, bundleDir(n)), { recursive: true });
  writeFileSync(join(ROOT, file), `${JSON.stringify(record, null, 2)}\n`);
  gitOk(["add", "--", file]);
  gitOk(["commit", "--quiet", "-m", `chore(evidence): #${n} freeze proof criteria`, "--", file]);
  return `criteria frozen now: ${record.hash.slice(0, 12)} (${file}, committed)`;
}

/** The open PR from one of the ticket's branches (`{ number, url }`), or null. */
function ticketPr(policy, n) {
  const prefix = `${policy.branchPrefix}${n}-`;
  const prs = ghJson([
    "pr",
    "list",
    "-R",
    policy.board.repo,
    "--state",
    "open",
    "--json",
    "number,url,headRefName",
    "--limit",
    "200",
  ]);
  const pr = prs.find((candidate) => candidate.headRefName.startsWith(prefix));
  return pr ? { number: pr.number, url: pr.url } : null;
}

/**
 * Buckets (`pass`, `fail`, `pending`, …) of the PR's checks, only the required ones with
 * `required`; empty when none are reported.
 */
function checkBuckets(repo, pr, required) {
  const args = ["pr", "checks", String(pr), "-R", repo, "--json", "name,bucket"];
  if (required) args.push("--required");
  const result = gh(args);
  if (result.code !== 0 && /no (required )?checks reported/i.test(result.out)) return [];
  if (result.code === 0) {
    try {
      return JSON.parse(result.stdout).map((check) => check.bucket);
    } catch {
      // refused below with gh's output
    }
  }
  throw new Refusal(
    `gh ${args.join(" ")} failed or returned no JSON:\n${tail(result.out, 20)}`,
    "check `gh auth status` and the message above, then run the command again",
  );
}

function cmdStart(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length !== 1) throw new UsageError("start takes exactly one issue number");
  const n = issueNumber(positional[0]);
  const policy = ctx.policy;
  const repo = policy.board.repo;
  const pickAnother = "pick another ticket: node tools/ticket.mjs next";

  const issue = fetchIssue(repo, n);
  if (issue.state !== "OPEN") {
    throw new Refusal(`#${n} is ${issue.state.toLowerCase()}`, pickAnother);
  }

  const errors = lintTicketBody(issue.body ?? "");
  if (errors.length) {
    throw new Refusal(
      `#${n} fails ticket lint:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
      `fix the body (gh issue edit ${n} -R ${repo} --body-file <file>) or groom it with the groom-ticket skill`,
    );
  }

  // main-red issues are filed by CI: they may lack a board item or a status. A label set by
  // anyone else makes an ordinary ticket.
  const mainRed = trustedMainRed(issue);
  const board = new Board(policy);
  const items = board.items();
  const item = items.find((candidate) => candidate.content.number === n) ?? null;
  if (!item && !mainRed) {
    throw new Refusal(
      `#${n} is not on the project board`,
      `add it as Ready (gh project item-add ${board.number} --owner ${board.owner} --url ${issue.url}), or ${pickAnother}`,
    );
  }
  const status = item ? fieldValue(item, "Status") : null;
  let pr = null;
  if (status === "In review") {
    const open = ticketPr(policy, n);
    pr = open && { ...open, checks: checkBuckets(repo, open.number, true) };
  }
  const decision = startStatusDecision({ status, pr, mainRed });
  if (!decision.start) {
    throw new Refusal(
      `#${n}: ${decision.cause}`,
      status === "Backlog"
        ? `groom it with the groom-ticket skill, or ${pickAnother}`
        : pickAnother,
    );
  }

  const others = items.filter(
    (other) => fieldValue(other, "Status") === "In progress" && other.content.number !== n,
  );
  if (others.length + 1 > policy.wip.maxInProgress) {
    throw new Refusal(
      `WIP limit ${policy.wip.maxInProgress} reached: ${others.map((o) => `#${o.content.number}`).join(", ")} in progress`,
      'finish it on its branch with node tools/ticket.mjs ship, or park it with node tools/ticket.mjs block <N> "<question>"',
    );
  }

  const red = openIssues(repo, "main-red", RED_FIELDS)
    .filter(trustedMainRed)
    .filter((r) => r.number !== n);
  if (red.length) {
    throw new Refusal(
      `main is red (#${red[0].number} ${red[0].title})`,
      `fix main first: node tools/ticket.mjs start ${red[0].number}`,
    );
  }

  const blockers = openBlockers(repo, parseBlockers(issue.body ?? ""));
  if (blockers.length) {
    throw new Refusal(
      `#${n} is blocked by open ${blockers.map((b) => `#${b}`).join(", ")}`,
      `finish the blockers first, or ${pickAnother}`,
    );
  }

  if (gitOk(["status", "--porcelain"]).trim()) {
    throw new Refusal(
      "working tree is not clean",
      "commit or stash your changes, then start again",
    );
  }

  const inProgress = board.option("Status", "In progress");
  gitOk(["fetch", "--prune", "origin"], "check the network and `git remote -v`, then start again");
  const { name: branch, resumed } = checkoutBranch(policy, n, issue.title);
  // Resuming a red or pending PR: nothing may merge while the work continues.
  if (decision.disarm) disarmAutoMerge(repo, pr.number);
  if (decision.setStatus) board.set(item?.id ?? board.addItem(issue.url), inProgress);
  rmSync(markerPath(n), { force: true });

  say(`branch: ${branch}`);
  if (resumed) say(resumeNotice(branch, commitsNotOnMain()));
  say(freezeOnStart(n, issue.body ?? ""));
  say("");
  say(`# ${issue.title}`);
  say("");
  say((issue.body ?? "").trim());

  const related = relatedStatusLines(fetchRelated(board, parseRelated(issue.body ?? "")));
  if (related.length) {
    say("");
    say(related.join("\n"));
  }
}

function evidenceIds(n, root = ROOT) {
  const { bundle, errors } = readBundle(root, n);
  if (errors.length) {
    throw new Refusal(
      `the evidence bundle of #${n} is invalid:\n${errors.map((e) => `  ${e}`).join("\n")}`,
      'fix or remove the named entries, then re-capture: node tools/evidence.mjs run <P-id> "<claim>" -- <command>',
    );
  }
  return bundle === null ? [] : bundle.runs.map((r) => r.id);
}

function missingProofs(n, body, root = ROOT) {
  const ids = proofIds(body);
  if (ids.length === 0) {
    throw new Refusal(
      `#${n} has no proof criteria`,
      `add "- [ ] **P1** <behavior>" lines under "## Proof criteria" with gh issue edit ${n}`,
    );
  }
  const captured = new Set(evidenceIds(n, root));
  return { ids, missing: ids.filter((id) => !captured.has(id)) };
}

/**
 * Coverage: every proof id of #n has a run in the bundle under `root`, and the issue's criteria
 * are the frozen ones (or a recorded change of them). Returns the ids and the criteria line.
 */
function requireCoverage(n, body, root = ROOT) {
  const { ids, missing } = missingProofs(n, body, root);
  if (missing.length) {
    throw new Refusal(
      `no evidence for ${missing.join(", ")} of #${n}`,
      'capture each: node tools/evidence.mjs run <P-id> "<claim>" -- <command>',
    );
  }
  const frozen = frozenCriteria(n, root);
  if (frozen === null && !criteriaRequired(judgeBundleSource())) {
    return { ids, criteria: `not frozen; the judge on origin/main does not know ${CRITERIA_FILE}` };
  }
  const verdict = criteriaVerdict({ frozen, liveHash: liveCriteria(n, body).hash, issue: n });
  if (!verdict.ok) throw new Refusal(verdict.cause, verdict.next);
  const criteria =
    verdict.reason === null
      ? "the ones frozen at start"
      : `changed after start: ${verdict.reason.replace(/\s*\n\s*/g, " ")}`;
  return { ids, criteria };
}

/**
 * `coverage [--root <dir>]`: every proof id of the branch's issue has a run in the evidence bundle
 * of the checkout at `--root` (default: this one), and the issue's proof criteria are the ones
 * frozen in its `criteria.json` (or the last change recorded there). Branch, bundle and criteria
 * come from that tree, read as data; the policy (which repo's issue defines the proof ids) comes
 * from this checkout, so in CI the default branch's tools and policy judge the PR.
 */
function cmdCoverage(args, ctx) {
  const { positional, flags } = parseArgs(args, ["root"]);
  if (positional.length) throw new UsageError("coverage takes no arguments besides --root <dir>");
  const root = flags.root === undefined ? ROOT : resolve(process.cwd(), flags.root);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Refusal(`--root ${flags.root}: ${root} is not a directory`, "pass a checkout");
  }
  const prefix = ctx.policy.branchPrefix;
  const n = issueFromBranch(currentBranch(root), prefix);
  if (n === null) {
    say(`coverage: not an ${branchPattern(prefix)} branch, nothing to check`);
    return;
  }
  const { ids, criteria } = requireCoverage(
    n,
    fetchIssue(ctx.policy.board.repo, n).body ?? "",
    root,
  );
  say(`coverage: ${ids.join(", ")} captured for #${n}`);
  say(`coverage: proof criteria are ${criteria}`);
}

/** Names and logs of the checks that are neither green nor pending (required ones only with `required`). */
function failedCheckLogs(repo, pr, required = false) {
  const args = ["pr", "checks", String(pr), "-R", repo, "--json", "name,bucket,link"];
  const result = gh(required ? [...args, "--required"] : args);
  let checks;
  try {
    checks = JSON.parse(result.stdout);
  } catch {
    return `could not list checks:\n${tail(result.out, 20)}`;
  }
  const failed = checks.filter((c) => c.bucket !== "pending" && !CHECKS_GREEN.includes(c.bucket));
  const links = failed.map((c) => /\/actions\/runs\/(\d+)/.exec(c.link ?? "")?.[1]);
  const runIds = [...new Set(links.filter(Boolean))];
  const parts = [
    `failed checks: ${failed.map((c) => `${c.name} (${c.bucket})`).join(", ") || "(none listed)"}`,
  ];
  for (const runId of runIds) {
    const log = gh(["run", "view", runId, "-R", repo, "--log-failed"]);
    parts.push(
      `--- run ${runId} (last ${FAILED_LOG_LINES} lines) ---`,
      tail(log.out, FAILED_LOG_LINES),
    );
  }
  return parts.join("\n");
}

/** Waits until GitHub reports `sha` as the PR head, so checks of an older push are never read. */
function waitForHead(repo, pr, sha) {
  const deadline = Date.now() + NO_CHECKS_WAIT_MS;
  for (;;) {
    const view = ghJson(["pr", "view", String(pr), "-R", repo, "--json", "headRefOid"]);
    if (view.headRefOid === sha) return;
    if (Date.now() > deadline) {
      throw new Refusal(
        `PR #${pr} head is ${String(view.headRefOid).slice(0, 7)}, not the pushed ${sha.slice(0, 7)}, after 60 s`,
        `inspect gh pr view ${pr} -R ${repo}, then ship again`,
      );
    }
    sleep(5000);
  }
}

/**
 * Waits for the checks on the PR head `sha` (only the required ones with `required`) and returns
 * once all are green. `gh pr checks --watch` also ends on cancelled checks, so its exit 0 is
 * confirmed against the buckets; a cancelled check gets a grace period for a superseding run.
 */
function waitForChecks(repo, pr, sha, required) {
  waitForHead(repo, pr, sha);
  const started = Date.now();
  let cancelledSince = null;
  for (;;) {
    // Each watch refresh is a GraphQL request; poll every 20 s instead of gh's default 10 s.
    const watch = [
      "--watch",
      "--fail-fast",
      "--interval",
      "20",
      ...(required ? ["--required"] : []),
    ];
    const result = gh(["pr", "checks", String(pr), "-R", repo, ...watch], {
      timeout: MERGE_TIMEOUT_MS,
    });
    if (result.code === 0) {
      const state = checksState(checkBuckets(repo, pr, required));
      cancelledSince = state === "cancel" ? (cancelledSince ?? Date.now()) : null;
      const verdict = watchVerdict(state, {
        sinceStart: Date.now() - started,
        sinceCancel: cancelledSince === null ? 0 : Date.now() - cancelledSince,
      });
      if (verdict === "green") return;
      if (verdict === "wait") {
        sleep(10_000);
        continue;
      }
      say(tail(result.out, 20));
      say(failedCheckLogs(repo, pr, required));
      throw new Refusal(
        `the ${required ? "required " : ""}checks ended ${state}, not green (log above)`,
        "re-run or fix the named checks on this branch, commit if needed, then ship again",
      );
    }
    if (result.code === 124) {
      throw new Refusal(
        "checks did not finish within 15 min",
        `inspect gh pr checks ${pr} -R ${repo}, then ship again`,
      );
    }
    if (/no (required )?checks reported/i.test(result.out)) {
      if (Date.now() - started < NO_CHECKS_WAIT_MS) {
        sleep(5000);
        continue;
      }
      throw new Refusal(
        `no ${required ? "required " : ""}checks reported on the PR after 60 s`,
        "check .github/workflows and the Actions tab, then ship again",
      );
    }
    say(tail(result.out, 20));
    say(failedCheckLogs(repo, pr, required));
    throw new Refusal(
      `a ${required ? "required " : ""}check failed (log above)`,
      "fix the cause on this branch, commit, then ship again",
    );
  }
}

function waitForMerge(repo, pr) {
  const deadline = Date.now() + MERGE_TIMEOUT_MS;
  const fields = "state,mergeStateStatus";
  for (;;) {
    const view = ghJson(["pr", "view", String(pr), "-R", repo, "--json", fields]);
    if (view.state === "MERGED") return;
    if (view.state === "CLOSED") {
      throw new Refusal(`PR #${pr} was closed without merging`, "reopen it, then ship again");
    }
    if (view.mergeStateStatus === "BEHIND" || view.mergeStateStatus === "DIRTY") {
      throw new Refusal(
        "main moved: run `node tools/ticket.mjs ship` again",
        `PR #${pr} merge state is ${view.mergeStateStatus}; ship merges origin/main and pushes again`,
      );
    }
    if (Date.now() > deadline) {
      throw new Refusal(
        `PR #${pr} is not merged after 15 min`,
        `inspect gh pr view ${pr} -R ${repo} (open review threads block the merge), then ship again`,
      );
    }
    sleep(10_000);
  }
}

/** Paths with uncommitted changes (tracked or untracked) outside `exceptDir`. */
function dirtyOutside(exceptDir) {
  const porcelain = gitOk(["status", "--porcelain=v1", "-z", "-uall"]);
  return parsePorcelainZ(porcelain).filter((path) => !path.startsWith(exceptDir));
}

/** Step 10 of ship: back on an up-to-date main, ticket branch deleted, ticket Done. */
function finishMerged(board, n, issueUrl, branch, prUrl, done) {
  gitOk(["checkout", "main"]);
  gitOk(["pull", "--ff-only", "origin", "main"]);
  git(["branch", "-D", branch]);
  board.ensureStatus(n, issueUrl, done);
  say(`merged: ${prUrl}`);
}

/** Open pull request from `branch` (`{ number, url, body }`), or null. */
function openPr(repo, branch) {
  const prs = ghJson([
    "pr",
    "list",
    "-R",
    repo,
    "--head",
    branch,
    "--state",
    "open",
    "--json",
    "number,url,body",
    "--limit",
    "1",
  ]);
  return prs[0] ?? null;
}

/**
 * Cancels a pending auto-merge request on the PR. gh fails when none is enabled, so a failure is
 * accepted only when the PR shows no request afterwards.
 */
function disarmAutoMerge(repo, pr) {
  const result = gh(["pr", "merge", String(pr), "-R", repo, "--disable-auto"]);
  if (result.code === 0) return;
  const view = ghJson(["pr", "view", String(pr), "-R", repo, "--json", "autoMergeRequest"]);
  if (view.autoMergeRequest === null) return;
  throw new Refusal(
    `could not disable auto-merge on PR #${pr}:\n${tail(result.out, 20)}`,
    `disable auto-merge in the merge box of PR #${pr} on GitHub, then ship again`,
  );
}

/** The policy on origin/main: its `protectedPaths` hold even when the PR edits the policy. */
function basePolicy() {
  const ref = `origin/main:${POLICY_FILE}`;
  const next = `fix ${POLICY_FILE} on main (a human-merged PR), then ship again`;
  const shown = git(["show", ref]);
  if (shown.code !== 0) throw new Refusal(`cannot read ${ref}:\n${tail(shown.out, 20)}`, next);
  try {
    return validatePolicy(JSON.parse(shown.stdout));
  } catch (error) {
    throw new Refusal(`${ref}: ${error.message}`, next);
  }
}

const PROTECTED_CHECK = "protected-paths";

/** Conclusion of the latest `protected-paths` check run on `sha`, once it completed. */
function waitForProtectedCheck(repo, sha) {
  const deadline = Date.now() + MERGE_TIMEOUT_MS;
  const runsPath = `repos/${repo}/commits/${sha}/check-runs?check_name=${PROTECTED_CHECK}`;
  const jq = "[.check_runs[] | {id, status, conclusion}]";
  for (;;) {
    const runs = ghJson(["api", runsPath, "--jq", jq]);
    const latest = runs.reduce((a, b) => (a === null || b.id > a.id ? b : a), null);
    if (latest?.status === "completed") return latest.conclusion ?? "unknown";
    if (Date.now() > deadline) {
      throw new Refusal(
        `check ${PROTECTED_CHECK} did not complete on ${sha.slice(0, 7)} within 15 min`,
        `inspect the Actions tab (workflow ${PROTECTED_CHECK}), then ship again`,
      );
    }
    sleep(10_000);
  }
}

/** Creates the PR or updates its title and body; hand-added body sections are kept. */
function upsertPr(repo, branch, title, generatedBody) {
  const existing = openPr(repo, branch);
  const body = existing ? mergePrBody(existing.body, generatedBody) : generatedBody;
  return withTempFile(body, (bodyFile) => {
    if (existing) {
      ghOk([
        "pr",
        "edit",
        String(existing.number),
        "-R",
        repo,
        "--title",
        title,
        "--body-file",
        bodyFile,
      ]);
      return existing;
    }
    const out = ghOk([
      "pr",
      "create",
      "-R",
      repo,
      "--base",
      "main",
      "--head",
      branch,
      "--title",
      title,
      "--body-file",
      bodyFile,
    ]);
    const match = /(https:\/\/\S+\/pull\/(\d+))/.exec(out);
    if (!match) {
      throw new Refusal(
        `gh pr create printed no PR URL:\n${tail(out, 20)}`,
        `inspect gh pr list -R ${repo} --head ${branch}, then ship again`,
      );
    }
    return { number: Number(match[2]), url: match[1] };
  });
}

/** Runs the whole gate and prints its report; refuses when it is red. */
function runGate() {
  const gate = run("node", ["tools/gate/run.mjs"]);
  process.stdout.write(gate.out);
  if (gate.code !== 0) {
    throw new Refusal(
      "gate is red",
      "fix each failing check at its cause (the report names the fix), commit, then ship again",
    );
  }
}

/**
 * `ship --criteria-changed "<reason>"`: appends the issue's current criteria to `criteria.json`
 * with `reason`, before the evidence commit carries it; records nothing when they already match.
 */
function recordChange(n, body, reason) {
  const frozen = frozenCriteria(n);
  if (frozen === null) {
    if (!criteriaRequired(judgeBundleSource())) {
      throw new Refusal(
        `--criteria-changed: the criteria of #${n} are not frozen, so there is nothing to record`,
        "ship again without --criteria-changed",
      );
    }
    const { cause, next } = criteriaVerdict({ frozen, liveHash: "", issue: n });
    throw new Refusal(cause, next);
  }
  const updated = recordCriteriaChange(frozen, {
    liveHash: liveCriteria(n, body).hash,
    reason,
    at: today(),
  });
  if (updated === null) {
    say("ship: the proof criteria pass as they are; --criteria-changed records nothing");
    return;
  }
  writeFileSync(join(ROOT, criteriaPath(n)), `${JSON.stringify(updated, null, 2)}\n`);
  say(`ship: criteria change recorded in ${criteriaPath(n)}: ${reason}`);
}

function cmdShip(args, ctx) {
  const { positional, flags } = parseArgs(args, ["criteria-changed"]);
  if (positional.length) {
    throw new UsageError('ship takes no arguments besides --criteria-changed "<reason>"');
  }
  const criteriaChange = flags["criteria-changed"]?.trim();
  if (criteriaChange === "") throw new UsageError("--criteria-changed needs a reason");
  const policy = ctx.policy;
  const repo = policy.board.repo;
  const { enabled, mode, method } = policy.autoMerge;

  // (1) agent branch, clean except this ticket's evidence
  const branch = currentBranch();
  const n = issueFromBranch(branch, policy.branchPrefix);
  if (n === null) {
    throw new Refusal(
      `"${branch}" is not an ${branchPattern(policy.branchPrefix)} branch`,
      "start a ticket first: node tools/ticket.mjs start <N>",
    );
  }
  // An open PR from an earlier ship may still hold an auto-merge request: cancel it before
  // anything else is decided, so nothing merges while this ship re-checks the change.
  const earlier = openPr(repo, branch);
  if (earlier) disarmAutoMerge(repo, earlier.number);
  const evidenceDir = bundleDir(n);
  const dirty = dirtyOutside(evidenceDir);
  if (dirty.length) {
    throw new Refusal(
      `uncommitted changes outside ${evidenceDir}:\n${dirty.map((p) => `  ${p}`).join("\n")}`,
      "commit them as small conventional commits (or stash them), then ship again",
    );
  }
  const board = new Board(policy);
  const inReview = board.option("Status", "In review");
  const done = board.option("Status", "Done");
  const issue = fetchIssue(repo, n);
  if (issue.state !== "OPEN") {
    // Resume after a merge whose follow-up (step 10) did not finish.
    const merged = ghJson([
      "pr",
      "list",
      "-R",
      repo,
      "--head",
      branch,
      "--state",
      "merged",
      "--json",
      "number,url",
      "--limit",
      "1",
    ]);
    if (merged.length) {
      finishMerged(board, n, issue.url, branch, merged[0].url, done);
      return;
    }
    throw new Refusal(
      `#${n} is ${issue.state.toLowerCase()}`,
      "pick the next ticket: node tools/ticket.mjs next",
    );
  }
  const title = prTitle(issue);
  if (title === null) {
    throw new Refusal(
      `#${n} has no valid "## Playbook" (${PLAYBOOKS.join(", ")}), so the PR title has no type`,
      `fix the body (gh issue edit ${n} -R ${repo} --body-file <file>), then ship again`,
    );
  }

  // (2) up to date with origin/main
  gitOk(["fetch", "origin"], "check the network and `git remote -v`, then ship again");
  if (git(["merge-base", "--is-ancestor", "origin/main", "HEAD"]).code !== 0) {
    say("ship: merging origin/main");
    const merge = git(["merge", "--no-edit", "origin/main"]);
    if (merge.code !== 0) {
      throw new Refusal(
        `merging origin/main failed:\n${tail(merge.out, 20)}`,
        "resolve the conflicts, commit the merge, then ship again",
      );
    }
  }

  // (3) evidence re-run, a criteria change recorded, both committed
  say("ship: re-running evidence");
  const rerun = run("node", ["tools/evidence.mjs", "rerun"]);
  process.stdout.write(rerun.out);
  if (rerun.code !== 0) {
    throw new Refusal(
      "evidence re-run failed",
      'fix the cause, re-capture with node tools/evidence.mjs run <P-id> "<claim>" -- <command>, commit, then ship again',
    );
  }
  if (criteriaChange !== undefined) recordChange(n, issue.body ?? "", criteriaChange);
  if (gitOk(["status", "--porcelain", "-uall", "--", evidenceDir]).trim()) {
    gitOk(["add", "-A", "--", evidenceDir]);
    gitOk(["commit", "-m", `chore(evidence): #${n}`, "--", evidenceDir]);
  }
  const leftovers = dirtyOutside(evidenceDir);
  if (leftovers.length) {
    throw new Refusal(
      `proof commands left changes in the working tree:\n${leftovers.map((p) => `  ${p}`).join("\n")}`,
      "proof commands must not modify the repo; run them against temp copies, restore these files, then ship again",
    );
  }

  // (4) coverage, then the gate: here, or in the pre-push hook when the push runs it anyway
  requireCoverage(n, issue.body ?? "");
  const head = gitOk(["rev-parse", "HEAD"]).trim();
  const remote = git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);
  const runsGate = shipRunsGate({
    root: ROOT,
    hooksPath: git(["config", "core.hooksPath"]).stdout.trim(),
    hookExecutable: isExecutable(join(ROOT, PRE_PUSH_HOOK)),
    publishes: remote.code !== 0 || remote.stdout.trim() !== head,
  });
  if (runsGate) {
    say("ship: running the gate");
    runGate();
  } else {
    say("ship: gate runs in the pre-push hook");
  }
  // The review shown on the PR: required for code changes (the gate checked it), validated when
  // present on a Markdown-only diff, and settled before anything leaves this machine.
  const changed = changedFiles();
  const reviewed = reviewedFiles(changed);
  const { review, errors: reviewErrors } = prReview({
    read: readReview(ROOT, n),
    required: reviewRequired(reviewed),
    issue: n,
    currentHash: changedHash(reviewed),
  });
  if (reviewErrors.length) {
    throw new Refusal(
      `review record is invalid:\n${reviewErrors.join("\n")}`,
      `${REVIEW_HINT}, commit, then ship again`,
    );
  }

  // (5) push
  const push = git(["push", "-u", "origin", "HEAD"]);
  if (push.code !== 0) {
    // The hook's gate report is the cause: show it whole, as ship's own gate run would.
    throw new Refusal(
      `git push failed:\n${runsGate ? tail(push.out, 40) : push.out.trimEnd()}`,
      "fix the cause shown (the pre-push hook runs the gate), then ship again",
    );
  }
  const hookVerdict = [...push.out.matchAll(/^gate: .*$/gm)].at(-1)?.[0];
  if (hookVerdict) say(hookVerdict);
  say(`ship: pushed ${branch}`);
  if (!runsGate && hookVerdict !== "gate: GREEN") {
    // The skip was a prediction (remote branch not at HEAD); the hook ran no gate after all.
    say("ship: the pre-push hook ran no gate; running it now");
    runGate();
  }

  // (6) pull request; protection comes from main's policy and this branch's, never this one alone
  const hits = shipProtectedHits(changed, basePolicy(), policy);
  const summary = run("node", ["tools/evidence.mjs", "summary"]);
  if (summary.code !== 0) {
    throw new Refusal(
      `evidence summary failed:\n${tail(summary.out, 20)}`,
      "fix the evidence bundle, then ship again",
    );
  }
  const criteria = criteriaSection(frozenCriteria(n), liveCriteria(n, issue.body ?? "").text);
  const body = renderPrBody(n, summary.stdout, hits, review, criteria);
  const pr = upsertPr(repo, branch, title, body);
  say(`ship: PR ${pr.url}`);

  // (7) In review; from here on every refusal cancels auto-merge and moves back to In progress
  board.ensureStatus(n, issue.url, inReview);
  const inputs = { hits, autoMerge: policy.autoMerge, protectedCheck: null, armed: false };
  try {
    let plan = shipPlan(inputs);
    if (plan.path === "await-check") {
      say(`ship: waiting for the ${PROTECTED_CHECK} check on ${head.slice(0, 7)}`);
      inputs.protectedCheck = waitForProtectedCheck(repo, head);
      plan = shipPlan(inputs);
    }
    if (plan.disarm) disarmAutoMerge(repo, pr.number);
    const methodFlag = `--${method}`;
    if (plan.arm) {
      inputs.armed = true;
      ghOk(["pr", "merge", String(pr.number), "-R", repo, "--auto", methodFlag, "--delete-branch"]);
    }
    const requiredOnly = plan.wait === "required";
    say(`ship: waiting for checks on ${pr.url}${requiredOnly ? " (required checks only)" : ""}`);
    waitForChecks(repo, pr.number, head, requiredOnly);

    // (8) protected paths, a failed protected-paths check, or auto-merge disabled: a human merges
    if (plan.path === "human") {
      gitOk(["checkout", "main"]);
      // Built-in project workflows may overwrite Status after PR linking: verify once more.
      sleep(STATUS_SETTLE_MS);
      board.ensureStatus(n, issue.url, inReview);
      say(`awaiting human merge: ${pr.url}`);
      if (hits.length) {
        for (const hit of hits) say(`  ${hit.file} ← ${hit.pattern}`);
      } else if (!enabled) {
        say("  autoMerge.enabled is false in .trellis/policy.json");
      } else {
        say(`  check ${PROTECTED_CHECK} concluded ${inputs.protectedCheck} on the PR head`);
      }
      return;
    }

    // (9) merge once checks are green
    say("ship: checks green, waiting for merge");
    if (mode === "poll") {
      ghOk(["pr", "merge", String(pr.number), "-R", repo, methodFlag, "--delete-branch"]);
    }
    waitForMerge(repo, pr.number);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const plan = shipPlan({ ...inputs, refused: true });
    const followUps = [];
    try {
      if (plan.disarm) disarmAutoMerge(repo, pr.number);
    } catch (disarmError) {
      followUps.push(disarmError.message);
    }
    try {
      board.ensureStatus(n, issue.url, board.option("Status", plan.status));
    } catch (statusError) {
      followUps.push(`could not set #${n} to ${plan.status}: ${statusError.message}`);
    }
    if (followUps.length) error.message += `\nalso: ${followUps.join("\nalso: ")}`;
    throw error;
  }

  // (10) back on an up-to-date main, ticket Done
  finishMerged(board, n, issue.url, branch, pr.url, done);
}

/**
 * `block`, safe to re-run: label, status and marker first, the comment last, and no second comment
 * when the issue's last comment already has this text. `ops`: `addLabel()`, `setStatus()`,
 * `writeMarker()`, `lastComment()` → body or null, `postComment(text)`. Returns whether it posted.
 */
export function blockTicket(comment, ops) {
  ops.addLabel();
  ops.setStatus();
  ops.writeMarker();
  if (ops.lastComment()?.trim() === comment.trim()) return false;
  ops.postComment(comment);
  return true;
}

function cmdBlock(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length !== 2) throw new UsageError('block takes <N> and "<question>"');
  const n = issueNumber(positional[0]);
  const question = positional[1].trim();
  if (!question) throw new UsageError("question must not be empty");
  const policy = ctx.policy;
  const repo = policy.board.repo;

  const issue = fetchIssue(repo, n);
  const board = new Board(policy);
  const backlog = board.option("Status", "Backlog");
  const comment = [
    "**Blocked: needs a human decision.**",
    "",
    question,
    "",
    "Answer here, remove the `needs-human` label, and move the ticket back to Ready.",
    "",
  ].join("\n");
  const posted = blockTicket(comment, {
    addLabel: () => ghOk(["issue", "edit", String(n), "-R", repo, "--add-label", "needs-human"]),
    setStatus: () => board.ensureStatus(n, issue.url, backlog),
    writeMarker: () => {
      mkdirSync(join(ROOT, ".trellis", ".cache"), { recursive: true });
      writeFileSync(markerPath(n), `${question}\n`);
    },
    lastComment: () => {
      const view = ghJson(["issue", "view", String(n), "-R", repo, "--json", "comments"]);
      return (view.comments ?? []).at(-1)?.body ?? null;
    },
    postComment: (text) =>
      withTempFile(text, (bodyFile) =>
        ghOk(["issue", "comment", String(n), "-R", repo, "--body-file", bodyFile]),
      ),
  });
  if (!posted) say(`block: #${n} already has this question as its last comment`);
  say(`blocked: #${n} (label needs-human, status Backlog); stop here`);
}

function readPolicy() {
  try {
    return { policy: loadPolicy() };
  } catch (error) {
    return { error };
  }
}

const COMMANDS = {
  lint: cmdLint,
  new: cmdNew,
  next: cmdNext,
  start: cmdStart,
  coverage: cmdCoverage,
  ship: cmdShip,
  block: cmdBlock,
};

function main(argv) {
  const [name, ...args] = argv;
  const command = Object.hasOwn(COMMANDS, name ?? "") ? COMMANDS[name] : undefined;
  if (!command) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  let policy;
  const ctx = {
    get policy() {
      if (policy === undefined) {
        const loaded = readPolicy();
        if (loaded.error) throw new Refusal(loaded.error.message, "fix .trellis/policy.json");
        policy = loaded.policy;
      }
      return policy;
    },
  };
  try {
    command(args, ctx);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`ticket ${name}: ${error.message}\n${USAGE}\n`);
      return 1;
    }
    if (error instanceof Refusal) {
      process.stderr.write(`ticket ${name}: ${error.message}\nnext: ${error.next}\n`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
