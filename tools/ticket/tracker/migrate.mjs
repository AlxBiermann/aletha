// `node tools/ticket.mjs migrate-labels [--from <board-export.json>] [--apply]` (#127): writes the
// Status, Priority and Size of a GitHub Project as the labels of the `github-labels` adapter.
// The board is read through the `github-project` adapter (ambient login) or from a saved export
// (`gh project item-list <n> --owner <owner> --format json`). Without `--apply` nothing is written;
// with `--from` the dry run makes no GitHub call at all. `--apply` writes through the label adapter
// and is idempotent; it never closes or reopens an issue.
import { readFileSync } from "node:fs";
import { Refusal } from "../github.mjs";
import { NAME as LABELS, labelOf } from "./github-labels.mjs";
import { NAME as PROJECT } from "./github-project.mjs";
import { trackerFor } from "./index.mjs";

const FIELDS = ["Status", "Priority", "Size"];
const DONE = "Done";

/** `owner/repo` of an export item's repository (`owner/repo` or its github.com URL). */
function repoOf(value) {
  return String(value ?? "")
    .replace(/^https:\/\/github\.com\//, "")
    .toLowerCase();
}

/** A row of an export item: its board values; `state` null when the export does not say. */
function rowOf(item, content) {
  const value = (key) => item[key] ?? null;
  return {
    number: content.number,
    state: content.state ?? null,
    status: value("status"),
    priority: value("priority"),
    size: value("size"),
    labels: Array.isArray(item.labels) ? item.labels : [],
  };
}

/**
 * Rows of a board export for `repo`: `{ number, state, status, priority, size, labels }`. Drafts
 * and pull requests are dropped; items of another repository are counted in `otherRepo`. Refuses
 * JSON that is not an export (no `items` list).
 */
export function exportRows(json, repo) {
  const items = Array.isArray(json) ? json : json?.items;
  if (!Array.isArray(items)) {
    throw new Refusal(
      "the board export has no items list",
      "save it with gh project item-list <number> --owner <owner> --format json --limit 1000",
    );
  }
  const rows = [];
  let otherRepo = 0;
  for (const item of items) {
    const content = item.content ?? {};
    if (content.type !== "Issue" || typeof content.number !== "number") continue;
    if (repoOf(content.repository ?? item.repository) === repo.toLowerCase()) {
      rows.push(rowOf(item, content));
    } else otherRepo++;
  }
  return { rows, otherRepo };
}

/** Why `row` cannot be mapped, or null. `fields`: the label model's names per field. */
function unmappable(row, fields) {
  if (row.status === DONE) {
    return "open on GitHub but Done on the board; close it or give it another status on the board";
  }
  for (const field of FIELDS) {
    const value = row[field.toLowerCase()];
    if (value !== null && !fields[field].includes(value)) {
      return `${field} "${value}" is not in the label model (${fields[field].join(", ")})`;
    }
  }
  return null;
}

/**
 * The write that makes `row`'s labels of `field` match its board value, or null:
 * `{ field, from, value, label, stale }` (`from`: the board value, `label` null: remove only).
 */
function writeOf(row, field) {
  const from = row[field.toLowerCase()];
  const value = field === "Status" ? (from ?? "Backlog") : from;
  const label = value === null ? null : labelOf(field, value);
  const prefix = `${field.toLowerCase()}:`;
  const current = row.labels.filter((l) => l.toLowerCase().startsWith(prefix));
  const stale = current.filter((l) => l.toLowerCase() !== label);
  if (label !== null && !current.some((l) => l.toLowerCase() === label)) {
    return { field, from, value, label, stale };
  }
  return stale.length ? { field, from, value, label: null, stale } : null;
}

/** One line per issue to change: `#12: status Ready → status:ready; remove status:backlog`. */
function lineOf(number, writes) {
  const parts = writes
    .filter((w) => w.label !== null)
    .map((w) => `${w.field.toLowerCase()} ${w.from ?? "(none)"} → ${w.label}`);
  const stale = writes.flatMap((w) => w.stale);
  if (stale.length) parts.push(`remove ${stale.join(", ")}`);
  return `#${number}: ${parts.join("; ")}`;
}

/**
 * The migration plan of `rows` (see `exportRows`): `changes` (`{ number, line, writes }`),
 * `upToDate`, `skipped` (closed, or Done with an unknown state), `unmappable`
 * (`{ number, reason }`), `notOnBoard` (open issue numbers the board does not hold, when `open`
 * lists them). `fields`: the label model's names per field.
 */
export function planMigration(rows, fields, open = null) {
  const plan = { changes: [], upToDate: 0, skipped: 0, unmappable: [], notOnBoard: [] };
  for (const row of [...rows].sort((a, b) => a.number - b.number)) {
    if (row.state === "CLOSED" || (row.state === null && row.status === DONE)) {
      plan.skipped++;
      continue;
    }
    const reason = unmappable(row, fields);
    if (reason !== null) {
      plan.unmappable.push({ number: row.number, reason });
      continue;
    }
    const writes = FIELDS.map((field) => writeOf(row, field)).filter((w) => w !== null);
    if (writes.length === 0) plan.upToDate++;
    else plan.changes.push({ number: row.number, line: lineOf(row.number, writes), writes });
  }
  if (open !== null) {
    const held = new Set(rows.map((row) => row.number));
    plan.notOnBoard = [...open.keys()].filter((n) => !held.has(n)).sort((a, b) => a - b);
  }
  return plan;
}

/** The report lines of `plan` before its summary line. */
export function renderPlan(plan, otherRepo) {
  const lines = plan.changes.map((change) => change.line);
  lines.push(`up to date: ${plan.upToDate}`);
  lines.push(`skipped: ${plan.skipped} closed or Done, ${otherRepo} in another repository`);
  lines.push(`unmappable: ${plan.unmappable.length}`);
  for (const { number, reason } of plan.unmappable) lines.push(`  #${number}: ${reason}`);
  if (plan.notOnBoard.length) {
    const list = plan.notOnBoard.map((n) => `#${n}`).join(", ");
    lines.push(`not on the board (read as Backlog): ${list}`);
  }
  return lines;
}

/** The last line: whether anything was written. */
export function summaryLine(plan, applied) {
  const n = plan.changes.length;
  return applied ? `applied: ${n} issues` : `dry run: ${n} issues, nothing written`;
}

/** Live rows: the board through the Project adapter, with the open issues' state and labels. */
function liveRows(policy, open) {
  if (!policy.board.owner || !policy.board.number) {
    throw new Refusal(
      "migrate-labels reads the Project of board.owner and board.number, and the policy has neither",
      "add them to .trellis/policy.json, or pass a saved export with --from <board-export.json>",
    );
  }
  const project = trackerFor(policy, PROJECT);
  const rows = withLiveState(project.items(), open);
  return { rows, otherRepo: project.foreign };
}

/** Writes one planned change through the label adapter (`ref`: the issue's snapshot). */
function applyChange(labels, change, ref) {
  for (const write of change.writes) {
    if (write.label !== null) labels.set(ref, labels.option(write.field, write.value));
    else write.stale.forEach((stale) => labels.removeLabel(change.number, stale));
  }
}

/** Applies `plan` through the label adapter; `open` maps issue numbers to their snapshots. */
function applyPlan(labels, plan, open) {
  for (const change of plan.changes) applyChange(labels, change, open.get(change.number));
}

/** Board rows with states and labels as GitHub has them now (`open`: the open issues). */
function withLiveState(rows, open) {
  return rows.map((row) => {
    const issue = open.get(row.number);
    return { ...row, state: issue ? "OPEN" : "CLOSED", labels: issue?.labels ?? [] };
  });
}

/** The rows of a saved export at `from`; an apply takes states and labels from GitHub. */
function fileRows(from, repo, open) {
  let json;
  try {
    json = JSON.parse(readFileSync(from, "utf8"));
  } catch (error) {
    throw new Refusal(
      `cannot read the board export ${from}: ${error.message}`,
      "save it with gh project item-list <number> --owner <owner> --format json --limit 1000",
    );
  }
  const exported = exportRows(json, repo);
  if (exported.rows.length === 0) {
    throw new Refusal(
      `the board export ${from} holds no issue of ${repo}`,
      "export the board that tracks this repository, with --limit above its item count",
    );
  }
  return open === null ? exported : { ...exported, rows: withLiveState(exported.rows, open) };
}

/** Runs the migration; prints with `say`. Refuses after an apply that left unmappable issues. */
export function migrateLabels({ policy, from, apply, say }) {
  const labels = trackerFor(policy, LABELS);
  const live = from === undefined || apply;
  const open = live ? new Map(labels.openIssues().map((issue) => [issue.number, issue])) : null;
  const source = from === undefined ? liveRows(policy, open) : fileRows(from, labels.repo, open);
  const plan = planMigration(source.rows, labels.fields(), open);
  for (const line of renderPlan(plan, source.otherRepo)) say(line);
  if (apply) applyPlan(labels, plan, open);
  say(summaryLine(plan, apply));
  if (apply && plan.unmappable.length) {
    throw new Refusal(
      `${plan.unmappable.length} issue(s) could not be mapped (listed above)`,
      "fix them on the board, then run migrate-labels --apply again (it changes only what differs)",
    );
  }
}
