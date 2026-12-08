// `ticket.mjs next`: names the ticket to start (`pickNext`), else refuses with what to do.
import { RED_FIELDS, UsageError, parseArgs, say } from "../cli.mjs";
import {
  Refusal,
  actingAs,
  ambientLogin,
  blockerLookup,
  openIssueBodies,
  openIssues,
  ticketPrUrls,
  trustedAuthor,
  trustedMainRed,
} from "../github.mjs";
import { pickNext } from "../next-decision.mjs";
import { overlapAuthors } from "../summary.mjs";
import { trackerFor } from "../tracker/index.mjs";

/**
 * Whether an issue's author may have their ticket picked (`trustedAuthor`): the code owner or the
 * identity `start` would run as. The logins are read on the first question only.
 */
function trustedBy(codeOwner) {
  let authors;
  return (issue) => {
    authors ??= overlapAuthors(actingAs()?.bot() ?? { kind: "shared" }, codeOwner, ambientLogin);
    return trustedAuthor(issue, authors);
  };
}

export function cmdNext(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length) throw new UsageError("next takes no arguments");
  const policy = ctx.policy;
  const repo = policy.board.repo;
  const tracker = trackerFor(policy);
  const choice = pickNext({
    red: openIssues(repo, "main-red", RED_FIELDS).find(trustedMainRed) ?? null,
    read: () => ({ items: tracker.items(), bodies: openIssueBodies(repo) }),
    trusted: trustedBy(policy.codeOwner),
    blockerState: blockerLookup(repo),
    grooming: () => openIssues(repo, "needs-grooming", "number,title,body,labels,author"),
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
