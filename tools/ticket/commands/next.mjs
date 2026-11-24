// `ticket.mjs next`: names the ticket to start (`pickNext`), else refuses with what to do.
import { parseBlockers } from "../body.mjs";
import { RED_FIELDS, UsageError, parseArgs, say } from "../cli.mjs";
import {
  Refusal,
  openBlockers,
  openIssueBodies,
  openIssues,
  ticketPrUrls,
  trustedMainRed,
} from "../github.mjs";
import { pickNext } from "../next-decision.mjs";
import { trackerFor } from "../tracker/index.mjs";

export function cmdNext(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length) throw new UsageError("next takes no arguments");
  const policy = ctx.policy;
  const repo = policy.board.repo;
  const tracker = trackerFor(policy);
  const cache = new Map();
  const choice = pickNext({
    red: openIssues(repo, "main-red", RED_FIELDS).find(trustedMainRed) ?? null,
    read: () => ({ items: tracker.items(), bodies: openIssueBodies(repo) }),
    blocked: (issue) => openBlockers(repo, parseBlockers(issue.body ?? ""), cache).length > 0,
    grooming: () => openIssues(repo, "needs-grooming", "number,title,body,labels"),
    tracker,
    prUrl: ticketPrUrls(policy),
    repo,
  });
  for (const line of choice.lines) say(line);
  if (choice.refusal !== null) throw new Refusal(choice.refusal.cause, choice.refusal.next);
  const { number, title } = choice.pick;
  say(`#${number} ${title}`);
  say(`${choice.red ? "main is red; start" : "start"}: node tools/ticket.mjs start ${number}`);
}
