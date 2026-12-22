import { REVIEW_DECISIONS, SAMPLE_OUTCOMES } from "@aletha/core";
import type { Outcome } from "@aletha/core";
import { runFetch } from "../metrics/index.ts";
import { submitReview } from "./approve.ts";
import type { ReviewAsk } from "./approve.ts";
import { runOpenFetch } from "./fetch.ts";
import type { OpenFetchContext } from "./fetch.ts";
import { redirect, refusal } from "./reply.ts";
import type { Reply } from "./reply.ts";
import { defaultBranch, readOpenState } from "./repository.ts";
import { DEFAULT_SAMPLE_SIZE, DEFAULT_SAMPLE_WINDOW, correctionLine, runRecord } from "./sample.ts";
import { dayNow, isRefreshKind, mergedSince, outcomePage, routesOf } from "./serve-pages.ts";
import type { RefreshKind, Served } from "./serve-pages.ts";

// What the three forms of the running cockpit do. Each runs what a command does and ends in a page
// that says what came of it.

/** What the server keeps besides what its pages show. */
export interface Running extends Served {
  /** The pages of what each form did, by the index in their address. */
  readonly outcomes: string[];
  /** The last form that is being worked on: one after the other, so none judges twice. */
  last: Promise<unknown>;
  /** Aborted when the cockpit ends. */
  readonly stop: AbortSignal;
  /** The review that is on its way to GitHub, as `approval of #11`; null without one. */
  sending: string | null;
}

/** Keeps the page of `outcome` and sends the browser there, so that a reload sends nothing again. */
function told(running: Running, outcome: Outcome, again: RefreshKind | null = null): Reply {
  running.outcomes.push(outcomePage(running, outcome, again));
  // The browser may not get to the page any more.
  if (running.stop.aborted) running.context.log(`cockpit: ${outcome.heading}`);
  return redirect(routesOf(running).outcome(running.outcomes.length - 1));
}

export const toQueue = (running: Running) => ({
  href: routesOf(running).queue,
  label: "Back to the review queue",
});

/** Runs the command `run` and gives its exit code with every line it printed. */
async function printed(
  context: OpenFetchContext,
  run: (context: OpenFetchContext) => Promise<number> | number,
) {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const code = await run({ ...context, log, error: log });
  return { good: code === 0, lines };
}

export async function refetch(running: Running, form: URLSearchParams): Promise<Reply> {
  const what = form.get("what") ?? "";
  if (!isRefreshKind(what)) return refusal(400, "the form names no snapshot");
  const { apiUrl } = running;
  const { good, lines } = await printed(running.context, (context) =>
    what === "open"
      ? runOpenFetch({ apiUrl }, context)
      : runFetch({ apiUrl, since: mergedSince(dayNow(running)) }, context),
  );
  const which = what === "open" ? "open" : "merged";
  const heading = good
    ? `The ${which} pull requests were fetched`
    : `The ${which} pull requests were not fetched`;
  const { overview } = routesOf(running);
  const next = what === "open" ? [] : [{ href: overview, label: "Back to the overview" }];
  const outcome = { good, heading, lines, code: null, next: [...next, toQueue(running)] };
  return told(running, outcome, good ? null : what);
}

const COMMAND = "cockpit serve";
const NOTE = "note";

/** Records what a second look at a merged change found, as `cockpit sample record` does. */
export async function recordSample(running: Running, form: URLSearchParams): Promise<Reply> {
  const outcome = SAMPLE_OUTCOMES.find((name) => name === form.get("outcome"));
  if (outcome === undefined) return refusal(400, "the form names no outcome");
  const { good, lines } = await printed(running.context, (context) =>
    runRecord(
      form.get("commit") ?? "",
      {
        outcome,
        note: form.get(NOTE) ?? "",
        on: form.get("on") ?? "",
        size: DEFAULT_SAMPLE_SIZE,
        window: DEFAULT_SAMPLE_WINDOW,
        ref: defaultBranch(COMMAND, running.root),
      },
      context,
    ),
  );
  const command = lines.find((line) => line.startsWith("aletha correct add "));
  return told(running, {
    good,
    heading: good ? "The second look was recorded" : "The second look was not recorded",
    lines: command === undefined ? lines : lines.slice(0, 1),
    code:
      command === undefined
        ? null
        : { about: "To queue it as a correction, run this yourself:", text: command },
    next: [toQueue(running)],
  });
}

/** What the form about pull request `number` asks for; null for one no page of the cockpit holds. */
function askOf(number: number, form: URLSearchParams): ReviewAsk | null {
  const decision = REVIEW_DECISIONS.find((name) => name === form.get("decision"));
  const head = form.get("head") ?? "";
  const base = form.get("base") ?? "";
  if (decision === undefined || !/^[0-9a-f]{40}$/.test(head) || base === "") return null;
  return { number, decision, head, base, note: form.get(NOTE) ?? "" };
}

export async function review(
  running: Running,
  number: number,
  form: URLSearchParams,
): Promise<Reply> {
  const ask = askOf(number, form);
  if (ask === null) return refusal(400, "the form names no head and no decision");
  const { root, apiUrl, context, stop } = running;
  const { repo, url } = readOpenState(COMMAND, undefined, context).open;
  const pull = `${url}/pull/${String(number)}`;
  const onGithub = { href: pull, label: `#${String(number)} on GitHub, as it is now` };
  const approved = ask.decision === "approve";
  const name = `#${String(number)}`;
  const onSend = () => {
    running.sending = `${approved ? "approval" : "request for changes"} of ${name}`;
  };
  const result = await submitReview(ask, { root, repo, apiUrl, stop, onSend }, context);
  running.sending = null;
  const next = [onGithub, toQueue(running)];
  if ("standing" in result) {
    const heading = approved
      ? `${name} has an approval already`
      : `Changes are requested on ${name} already`;
    const lines = result.standing;
    const outcome = { good: true, label: "Nothing sent", heading, lines, code: null, next };
    return told(running, outcome, "open");
  }
  if ("unknown" in result) {
    const heading = approved
      ? `Nobody knows whether ${name} is approved`
      : `Nobody knows whether changes are requested on ${name}`;
    const lines = result.unknown;
    const outcome = { good: false, label: "Not known", heading, lines, code: null, next };
    return told(running, outcome, "open");
  }
  if ("refused" in result) {
    const heading = approved ? `${name} was not approved` : `No changes were requested on ${name}`;
    return told(running, { good: false, heading, lines: result.refused, code: null, next }, "open");
  }
  running.own.push({
    number,
    headSha: ask.head,
    state: approved ? "APPROVED" : "CHANGES_REQUESTED",
    sentAt: context.now().toISOString(),
  });
  return told(running, {
    good: true,
    heading: approved ? `${name} is approved` : `Changes are requested on ${name}`,
    lines: [`GitHub has your review of the head ${ask.head.slice(0, 10)}. Nothing was merged.`],
    code: approved
      ? null
      : {
          about: "If agents should not make this mistake again, queue it as a correction yourself:",
          text: correctionLine(pull, ask.note.trim()),
        },
    next: [{ href: result.sent, label: "Your review on GitHub" }, toQueue(running)],
  });
}
