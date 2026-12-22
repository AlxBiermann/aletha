// One issue per cause, updated instead of doubled, and one comment per event: what the watch and the
// revert write for a person (docs/architecture/factory.md).
import { parseNumber, parseWritten } from "@aletha/core";
import type { Written } from "@aletha/core";
import { acting } from "./act.ts";
import type { Acted, Actor } from "./act.ts";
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

/**
 * Opens the issue of `notice`, or brings the open one up to date; nothing when it says the same
 * already. Returns the issue's number, or GitHub's refusal.
 */
export async function notify(actor: Actor, notice: Notice): Promise<Acted<number>> {
  const { target } = actor;
  const { label, title, body, isOwn, commit } = notice;
  const open = await findIssue(target, label, isOwn);
  if (open?.body === body) return { value: open.number };
  const act = { action: "notify" as const, subject: commit, head: commit };
  return acting(actor, act, `tells a person in an issue labelled ${label}`, async () => {
    if (open !== null) {
      await editIssue(target, open.number, body);
      return { value: open.number, done: `updated #${String(open.number)}` };
    }
    const issue = { title, body, labels: [label] };
    const number = await target.api.post(
      target.api.url(`${target.path}/issues`),
      issue,
      parseNumber,
    );
    return { value: number, done: `opened #${String(number)}` };
  });
}
