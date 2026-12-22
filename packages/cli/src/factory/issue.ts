// One issue per cause, updated instead of doubled, and one comment per event: what the watch and the
// revert write for a person (docs/architecture/factory.md).
import { parseNumber, parseWritten } from "@aletha/core";
import type { Written } from "@aletha/core";
import { tryRecord } from "./act.ts";
import type { Actor } from "./act.ts";
import type { AuditTarget } from "./audit.ts";

/** An open issue the factory wrote. */
export interface OwnIssue {
  readonly number: number;
  readonly body: string;
}

/** Every page of the listing at `path`. */
async function listWritten(
  { api }: AuditTarget,
  path: string,
  query: Readonly<Record<string, string>>,
): Promise<Written[]> {
  const found: Written[] = [];
  for (let next: URL | null = api.url(path, { ...query, per_page: "100" }); next !== null;) {
    const page: { value: Written[]; next: URL | null } = await api.get(next, parseWritten);
    found.push(...page.value);
    next = page.next;
  }
  return found;
}

/** The oldest open issue with `label` whose body `isOwn` knows and a bot or a member wrote. */
export async function findIssue(
  target: AuditTarget,
  label: string,
  isOwn: (body: string) => boolean,
): Promise<OwnIssue | null> {
  const query = { labels: label, state: "open", sort: "created", direction: "asc" };
  const issues = await listWritten(target, `${target.path}/issues`, query);
  const own = issues.find((issue) => issue.trusted && isOwn(issue.body));
  if (own === undefined || own.number === null) return null;
  return { number: own.number, body: own.body };
}

export async function editIssue(target: AuditTarget, number: number, body: string): Promise<void> {
  const { api, path } = target;
  await api.patch(api.url(`${path}/issues/${String(number)}`), { body }, () => true);
}

/** Comments on the issue or pull request `number`. */
export async function comment(target: AuditTarget, number: number, body: string): Promise<void> {
  const { api, path } = target;
  await api.post(api.url(`${path}/issues/${String(number)}/comments`), { body }, () => true);
}

/** Comments once: not again when a comment of a bot or a member starts with the same first line. */
export async function commentOnce(
  target: AuditTarget,
  number: number,
  body: string,
): Promise<boolean> {
  const [first = ""] = body.split("\n", 1);
  const comments = await listWritten(
    target,
    `${target.path}/issues/${String(number)}/comments`,
    {},
  );
  if (comments.some((entry) => entry.trusted && entry.body.startsWith(first))) return false;
  await comment(target, number, body);
  return true;
}

export interface Notice {
  readonly label: string;
  readonly title: string;
  readonly body: string;
  readonly isOwn: (body: string) => boolean;
  /** The commit the notice is about. */
  readonly commit: string;
}

/** The issue that says it now, and why the log does not hold that; null when it does. */
interface Told {
  readonly number: number;
  readonly unrecorded: string | null;
}

async function write(target: AuditTarget, open: OwnIssue | null, notice: Notice): Promise<number> {
  const { label, title, body } = notice;
  if (open !== null) {
    await editIssue(target, open.number, body);
    return open.number;
  }
  const { api, path } = target;
  return api.post(api.url(`${path}/issues`), { title, body, labels: [label] }, parseNumber);
}

/**
 * Opens the issue of `notice`, or brings the open one up to date; nothing when it says the same
 * already. The line comes after it, as after a disarming: a log that cannot be written must not keep
 * a person from being told. Throws when GitHub does not take the issue.
 */
export async function notify(actor: Actor, notice: Notice): Promise<Told> {
  const { label, isOwn, commit } = notice;
  const open = await findIssue(actor.target, label, isOwn);
  if (open?.body === notice.body) return { number: open.number, unrecorded: null };
  const number = await write(actor.target, open, notice);
  const act = { action: "notify" as const, subject: `#${String(number)}`, head: commit };
  const unrecorded = await tryRecord(actor, act, "done", `tells a person, labelled ${label}`);
  return { number, unrecorded };
}
