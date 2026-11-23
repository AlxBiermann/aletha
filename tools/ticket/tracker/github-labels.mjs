// Tracker adapter `github-labels` (#127): Status, Priority and Size are issue labels of
// `board.repo` (`status:ready`, `priority:p0`, `size:s`). Its calls act as the identity of the
// ticket tools (the App under `identity.agent: "app"`, which needs Issues: Read and write).
// The label model:
// - one label per dimension; a write adds the new label first and then removes every other label
//   of that dimension (REST POST, then DELETE per label), so a label someone else adds meanwhile
//   is never dropped; a crash in between leaves two labels, which `items()` and `item()` refuse,
//   naming the issue, until a write repairs it (`ensureStatus`, which `ship` and `block` use when
//   run again) or the stale label is removed by hand;
// - an open issue without a `status:` label is Backlog; a closed issue is Done whatever its labels;
//   writing Done closes the issue and removes its `status:` labels; a close that fails because
//   GitHub closed the issue meanwhile (the merged PR's `Closes #n`) counts as done (#268).
// - names compare case-insensitively, as GitHub's label names do.
import { Refusal, gh, ghJson, ghOk, tail } from "../github.mjs";
import { errorLine } from "../wait.mjs";

export const NAME = "github-labels";

/** Dimensions in field order: values in board order; `Done` is a closed issue, not a label. */
const MODEL = [
  {
    field: "Status",
    prefix: "status",
    values: ["Backlog", "Ready", "In progress", "In review", "Done"],
    color: "1d76db",
  },
  { field: "Priority", prefix: "priority", values: ["P0", "P1", "P2"], color: "d93f0b" },
  { field: "Size", prefix: "size", values: ["XS", "S", "M", "L", "XL"], color: "c5def5" },
];
const DONE = "Done";
/** Open issues `items()` reads at most; it refuses rather than count from a truncated list. */
const LIST_LIMIT = 1000;

const lower = (name) => name.toLowerCase();

function dimension(field) {
  const dim = MODEL.find((d) => d.field === field);
  if (!dim) throw new Error(`no tracker field "${field}"`);
  return dim;
}

/** The label of `value` in `field` (`status:in-progress`), or null for Done. */
export function labelOf(field, value) {
  if (field === "Status" && value === DONE) return null;
  return `${dimension(field).prefix}:${lower(value).replaceAll(" ", "-")}`;
}

/** Every label of the model with its colour and description, for `gh label create`. */
const LABELS = MODEL.flatMap((dim) =>
  dim.values
    .filter((value) => labelOf(dim.field, value) !== null)
    .map((value) => ({
      name: labelOf(dim.field, value),
      color: dim.color,
      description: `Trellis tracker: ${dim.field} ${value}`,
    })),
);

/** The labels among `names` that belong to the dimension of `field`. */
function labelsOf(names, field) {
  const prefix = `${dimension(field).prefix}:`;
  return names.filter((name) => lower(name).startsWith(prefix));
}

/**
 * `{ value, problem, labels }` of one dimension: a value, none (null), or a problem naming the
 * labels that break the model (`labels`).
 */
function readDimension(names, dim) {
  const found = labelsOf(names, dim.field);
  if (found.length > 1) {
    const problem = `${found.length} ${dim.prefix} labels (${found.join(", ")})`;
    return { value: null, problem, labels: found };
  }
  if (found.length === 0) return { value: null, problem: null, labels: [] };
  const value = dim.values.find((v) => lower(labelOf(dim.field, v) ?? "") === lower(found[0]));
  if (value === undefined) {
    const problem = `${found[0]} is not a ${dim.prefix} of the label model`;
    return { value: null, problem, labels: found };
  }
  return { value, problem: null, labels: [] };
}

/**
 * Status, priority and size of an issue `{ state, labels: [names] }`, with the problems of its
 * labels and the labels involved (empty lists when it follows the model).
 */
function readLabels(issue) {
  const values = {};
  const problems = [];
  const involved = [];
  for (const dim of MODEL) {
    const { value, problem, labels } = readDimension(issue.labels, dim);
    values[dim.field] = value;
    if (problem !== null) problems.push(problem);
    involved.push(...labels);
  }
  const status = issue.state === "CLOSED" ? DONE : (values.Status ?? "Backlog");
  return { status, priority: values.Priority, size: values.Size, problems, involved };
}

/** The issue as `items()` and `item()` hold it: number, state and label names. */
function snapshot(issue) {
  return {
    number: issue.number,
    state: issue.state,
    labels: (issue.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
  };
}

/** Whether `snap` already shows `option` (Done: closed, no status label; else exactly its label). */
function holds(snap, option) {
  const current = labelsOf(snap.labels, option.field).map(lower);
  if (option.label === null) return snap.state === "CLOSED" && current.length === 0;
  return current.length === 1 && current[0] === lower(option.label);
}

const RUN_AGAIN =
  "check `gh auth status` and the message above, then run the command again (it completes the change)";

/**
 * What a failed `gh issue close` of issue `n` means (#268), decided by one more read of the issue.
 * gh skips an issue it reads as closed, so its close fails on a closed issue only when GitHub closed
 * it (the merged PR's `Closes #n`) between gh's read and its mutation. `failed`: `{ command, error,
 * out }` of the close (`error`: its first error line); `reread`: `{ state }`, or `{ error }` when
 * the read failed. Closed: returns the line `ship` prints, and the write counts as done. Still
 * open or unread: refuses with gh's output; the labels stay, and running the command again
 * repeats the write.
 */
export function afterFailedClose(n, failed, reread) {
  if (reread.state === "CLOSED") {
    return `#${n} was closed by GitHub first (gh issue close: ${failed.error}); it counts as Done, its status labels are removed`;
  }
  const now =
    reread.state === undefined ? `could not be read again (${reread.error})` : "is still open";
  throw new Refusal(
    `${failed.command} failed and #${n} ${now}:\n${tail(failed.out, 20)}`,
    RUN_AGAIN,
  );
}

/** GitHub issues with labels as the tracker. `ref` is the issue's snapshot (`snapshot`). */
export class GithubLabels {
  constructor(policy) {
    this.name = NAME;
    this.settleMs = 0;
    this.where = "the label tracker";
    this.repo = policy.board.repo;
    this.existing = null;
  }

  fields() {
    return Object.fromEntries(MODEL.map((dim) => [dim.field, [...dim.values]]));
  }

  /** `{ field, name, label }`; an unknown name refuses with the names, before any GitHub call. */
  option(field, name) {
    const { values } = dimension(field);
    if (!values.includes(name)) {
      throw new Refusal(
        `unknown ${field} "${name}"; existing: ${values.join(", ")}`,
        `use one of the existing ${field} names`,
      );
    }
    return { field, name, label: labelOf(field, name) };
  }

  rank(field, name) {
    const index = dimension(field).values.indexOf(name);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  }

  /**
   * Refusal for issues whose labels break the model (`[{ number, problems, involved }]`): names
   * each issue, its problem and the command that removes one of the labels involved.
   */
  broken(issues) {
    const lines = issues.map(({ number, problems }) => `  #${number}: ${problems.join("; ")}`);
    const fixes = issues.map(
      ({ number, involved }) =>
        `gh issue edit ${number} -R ${this.repo} --remove-label <one of ${involved.join(", ")}>`,
    );
    return new Refusal(
      `the tracker labels of ${issues.length} issue(s) break the label model (one label per dimension, only its names):\n${lines.join("\n")}`,
      `keep the label each issue should have and remove the others: ${fixes.join("; ")}. A crash between adding and removing a status label leaves two; ship and block finish their own ticket's change when run again, every other command refuses until the label is removed`,
    );
  }

  /** Open issues with their labels, unchecked: `[{ number, title, state, labels }]`. */
  openIssues() {
    const fields = "number,title,state,labels";
    const args = ["issue", "list", "-R", this.repo, "--state", "open", "--json", fields];
    const list = ghJson([...args, "--limit", String(LIST_LIMIT)]);
    if (list.length >= LIST_LIMIT) {
      throw new Refusal(
        `${this.repo} has ${LIST_LIMIT} or more open issues; the label tracker reads at most ${LIST_LIMIT - 1}`,
        "close stale issues, or use tracker.adapter github-project",
      );
    }
    return list.map((issue) => ({ ...snapshot(issue), title: issue.title }));
  }

  /** Every open issue of the repo (an unlabelled one is Backlog); refuses on broken labels. */
  items() {
    const rows = this.openIssues().map((issue) => ({ issue, read: readLabels(issue) }));
    const broken = rows.filter((row) => row.read.problems.length > 0);
    if (broken.length) {
      throw this.broken(broken.map((row) => ({ ...row.read, number: row.issue.number })));
    }
    return rows.map(({ issue, read }) => ({
      ref: snapshot(issue),
      number: issue.number,
      title: issue.title,
      state: issue.state,
      status: read.status,
      priority: read.priority,
      size: read.size,
    }));
  }

  read(n) {
    const args = ["issue", "view", String(n), "-R", this.repo, "--json", "number,state,labels"];
    return snapshot(ghJson(args));
  }

  /** `{ ref, status }` of issue `n`; refuses on broken labels. */
  item(n) {
    const ref = this.read(n);
    const read = readLabels(ref);
    if (read.problems.length) throw this.broken([{ ...read, number: n }]);
    return { ref, status: read.status };
  }

  /** Every issue of the repo is on this tracker: reads it. */
  add(issue) {
    return this.read(issue.number);
  }

  addCommand(issue) {
    return `gh issue edit ${issue.number} -R ${this.repo} --add-label status:backlog (or status:ready)`;
  }

  /**
   * Writes `option` to the issue of `ref` and updates `ref` to match; returns `close`'s line or
   * null. Done closes first and then removes the status labels: a crash in between leaves a closed
   * issue with a status label, which reads as Done, and a re-run removes the label.
   */
  set(ref, option) {
    let line = null;
    if (option.label === null) {
      if (ref.state !== "CLOSED") line = this.close(ref.number);
      ref.state = "CLOSED";
    } else if (!labelsOf(ref.labels, option.field).some((l) => lower(l) === lower(option.label))) {
      this.addLabel(ref.number, option.label);
      ref.labels = [...ref.labels, option.label];
    }
    const stale = labelsOf(ref.labels, option.field).filter(
      (l) => option.label === null || lower(l) !== lower(option.label),
    );
    for (const label of stale) this.removeLabel(ref.number, label);
    ref.labels = ref.labels.filter((l) => !stale.includes(l));
    return line;
  }

  /**
   * Re-reads issue `n` and writes the status only when it differs; repairs broken labels. Returns
   * a line to print (GitHub closed the issue first, `afterFailedClose`) or null.
   */
  ensureStatus(n, url, option) {
    const ref = this.read(n);
    return holds(ref, option) ? null : this.set(ref, option);
  }

  /** Creates `name` (colour and description of `LABELS`) unless the repository has it. */
  ensureLabel(name) {
    if (this.existing === null) {
      const args = ["label", "list", "-R", this.repo, "--json", "name", "--limit", "1000"];
      this.existing = new Set(ghJson(args).map((label) => lower(label.name)));
    }
    if (this.existing.has(lower(name))) return;
    const label = LABELS.find((l) => l.name === name);
    ghOk([
      "label",
      "create",
      name,
      "-R",
      this.repo,
      "--color",
      label.color,
      "--description",
      label.description,
      "--force",
    ]);
    this.existing.add(lower(name));
  }

  addLabel(n, name) {
    this.ensureLabel(name);
    const path = `repos/${this.repo}/issues/${n}/labels`;
    ghOk(["api", path, "--method", "POST", "-f", `labels[]=${name}`]);
  }

  /** Removes `name` from issue `n`; a label that is already gone counts as removed. */
  removeLabel(n, name) {
    const path = `repos/${this.repo}/issues/${n}/labels/${encodeURIComponent(name)}`;
    const args = ["api", path, "--method", "DELETE"];
    const result = gh(args);
    if (result.code === 0 || /Label does not exist/i.test(result.out)) return;
    throw new Refusal(`gh ${args.join(" ")} failed:\n${tail(result.out, 20)}`, RUN_AGAIN);
  }

  /**
   * Closes issue `n`; returns null, or `afterFailedClose`'s line when the close failed because
   * GitHub had closed the issue meanwhile. A refusal of the `gh` wrapper itself (a call the App
   * lacks the permission for) passes unchanged.
   */
  close(n) {
    const args = ["issue", "close", String(n), "-R", this.repo, "--reason", "completed"];
    const result = gh(args);
    if (result.code === 0) return null;
    const failed = { command: `gh ${args.join(" ")}`, error: errorLine(result), out: result.out };
    return afterFailedClose(n, failed, this.reread(n));
  }

  /** `{ state }` of issue `n`, or `{ error }` (the last line of the refusal) when it cannot be read. */
  reread(n) {
    try {
      return { state: this.read(n).state };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { error: tail(error.message, 1) };
    }
  }
}
