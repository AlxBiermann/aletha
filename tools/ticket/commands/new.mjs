// `ticket.mjs new <file.md>`: files a ticket file as an issue on the tracker.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { topLevelNames } from "../../lib/git.mjs";
import { sleep } from "../../lib/sh.mjs";
import { lintTicketBody, parseTicketFile } from "../body.mjs";
import { UsageError, parseArgs, say } from "../cli.mjs";
import { Refusal, ghJson, ghOk, tail, withTempFile } from "../github.mjs";
import { trackerFor } from "../tracker/index.mjs";

/** Statuses `new` files tickets with; an existing issue in another status is in work. */
const NEW_STATUSES = ["Backlog", "Ready"];

/**
 * `new` once the ticket file is valid, safe to re-run: an open issue with exactly `title` is reused
 * instead of created again (unless work on it has started); then the issue goes on the tracker with
 * its fields, Status last. A refusal after the issue exists names it and the command that puts it
 * on the tracker.
 * `ops`: `findOpenIssue(title)` → `{ number, url }` or null; `itemStatus(number)` → tracked Status
 * or null; `createIssue()` → `{ number, url }`; `addItem(url)` → the tracker's ref;
 * `set(ref, option)`; `settle()`; `ensureStatus(number, url, option)`; `itemAddCommand(url)` → the
 * command that adds the issue by hand; `say(text)`. Returns the number.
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

/** The ticket file of `new`: `{ title, body }`; a Ready ticket must pass the ticket lint. */
function readTicketFile(path, status) {
  const file = resolve(process.cwd(), path);
  if (!existsSync(file)) throw new UsageError(`ticket file not found: ${path}`);
  const ticket = parseTicketFile(readFileSync(file, "utf8"));
  if (!ticket) {
    throw new Refusal(
      `${path} does not start with a "# <title>" line`,
      "put the issue title on the first line as a level-1 heading",
    );
  }
  const errors =
    status === "Ready" ? lintTicketBody(ticket.body, { topLevel: topLevelNames() }) : [];
  if (errors.length) {
    throw new Refusal(
      `${path} is not agent-ready:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
      "fix the file following .github/ISSUE_TEMPLATE/ticket.md, or file it with --status Backlog",
    );
  }
  return ticket;
}

/** The tracker values `new` writes; unknown names refuse before anything is created. */
function newOptions(tracker, status, flags) {
  const statusOption = tracker.option("Status", status);
  if (!NEW_STATUSES.includes(status)) {
    throw new Refusal(
      `new files tickets as Backlog or Ready, not "${status}"`,
      "use --status Backlog or --status Ready",
    );
  }
  const fieldOptions = [];
  if (flags.priority !== undefined) fieldOptions.push(tracker.option("Priority", flags.priority));
  if (flags.size !== undefined) fieldOptions.push(tracker.option("Size", flags.size));
  return { statusOption, fieldOptions };
}

/** `{ number, url }` of the issue URL in `text` (gh's output); refuses without one. */
function issueUrl(text, repo) {
  const match = /(https:\/\/\S+\/issues\/(\d+))/.exec(text);
  if (!match) {
    throw new Refusal(
      `gh issue create printed no issue URL:\n${tail(text, 20)}`,
      `find the issue with gh issue list -R ${repo}, then add it to the tracker`,
    );
  }
  return { number: Number(match[2]), url: match[1] };
}

/** `gh issue create` of the ticket, with the milestone and labels of the flags. */
function createIssue(repo, ticket, flags) {
  const extra = [
    ...(flags.milestone === undefined ? [] : ["--milestone", flags.milestone]),
    ...(flags.label === undefined ? [] : ["--label", flags.label]),
  ];
  const create = (bodyFile) =>
    ghOk([
      "issue",
      "create",
      "-R",
      repo,
      "--title",
      ticket.title,
      "--body-file",
      bodyFile,
      ...extra,
    ]);
  return issueUrl(withTempFile(ticket.body, create), repo);
}

/** The `ops` of `newTicket` on GitHub and `tracker`. */
function newOps(tracker, ticket, flags) {
  const repo = tracker.repo;
  const issueOf = (url) => issueUrl(url, repo);
  const list = ["issue", "list", "-R", repo, "--state", "open", "--json", "number,title,url"];
  return {
    findOpenIssue: (title) =>
      ghJson([...list, "--limit", "1000"]).find((issue) => issue.title === title) ?? null,
    createIssue: () => createIssue(repo, ticket, flags),
    itemStatus: (number) => tracker.item(number)?.status ?? null,
    addItem: (url) => tracker.add(issueOf(url)),
    set: (ref, option) => tracker.set(ref, option),
    settle: () => sleep(tracker.settleMs),
    ensureStatus: (number, url, option) => tracker.ensureStatus(number, url, option),
    itemAddCommand: (url) => tracker.addCommand(issueOf(url)),
    say,
  };
}

export function cmdNew(args, ctx) {
  const valueFlags = ["status", "priority", "size", "milestone", "label"];
  const { positional, flags } = parseArgs(args, valueFlags);
  if (positional.length !== 1) throw new UsageError("new takes exactly one ticket file");
  const status = flags.status ?? "Backlog";
  const ticket = readTicketFile(positional[0], status);
  const tracker = trackerFor(ctx.policy);
  const options = newOptions(tracker, status, flags);
  const number = newTicket({ title: ticket.title, ...options }, newOps(tracker, ticket, flags));
  say(`#${number}`);
}
