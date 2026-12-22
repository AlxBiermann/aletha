import { onEvidenceAlone, shownText } from "@aletha/core";
import type { QueueItem } from "@aletha/core";
import { cockpitContext, dayOf, guarded, queueOf, readOpenState } from "./repository.ts";
import type { CockpitContext } from "./repository.ts";

const COMMAND = "cockpit queue";

/** The output formats of `cockpit queue`. */
export const QUEUE_FORMATS = ["text", "json"] as const;

export interface QueueOptions {
  readonly open?: string;
  readonly on?: string;
  readonly format: (typeof QUEUE_FORMATS)[number];
}

/** `[holds up the main line]`, `[ready]` or `[waits for its author]`: the part of the queue. */
function placeOf({ blocks, waitsFor }: QueueItem): string {
  if (blocks !== null) return `holds up the main line: ${blocks}`;
  return waitsFor === "reviewer" ? "ready" : "waits for its author";
}

/** One line per pull request: number, place, why it waits, the judgement and its link. */
function itemLine(item: QueueItem): string {
  const [first = "", ...more] = item.missing;
  const others = more.length === 0 ? "" : ` (and ${String(more.length)} more)`;
  const { passed, criteria } = item.evidence;
  const judged = onEvidenceAlone(item)
    ? `judge on evidence, ${String(passed)} of ${String(criteria)} proofs passed`
    : `missing: ${first}${others}`;
  const { unresolvedThreads: threads } = item;
  const open =
    threads === 0 ? "" : `, ${String(threads)} review thread${threads === 1 ? "" : "s"} unresolved`;
  const reasons = item.reasons.map(({ text }) => text).join("; ");
  const line = `#${String(item.number)} [${placeOf(item)}] ${reasons} | ${judged}${open} | ${item.url}`;
  // Paths and check names are the pull request's: one line each, whatever they hold.
  return shownText(line).replace(/[\n\t]/g, " ");
}

/** `aletha cockpit queue`: prints the review queue; returns the exit code. */
export function runQueue(options: QueueOptions, context: CockpitContext = cockpitContext()) {
  return guarded(context, () => {
    const on = dayOf(COMMAND, options.on, context);
    const state = readOpenState(COMMAND, options.open, context);
    const { repo, url, fetchedAt, pulls } = state.open;
    const items = queueOf(state, on);
    if (options.format === "json") {
      context.log(JSON.stringify({ schema: 1, repo, url, fetchedAt, on, items }, null, 2));
      return;
    }
    context.log(
      `${repo}, fetched ${fetchedAt}: ${String(items.length)} of ${String(pulls.length)} open pull requests wait for a person`,
    );
    for (const item of items) context.log(itemLine(item));
    if (state.fetchHeads !== null) {
      context.log(`to compare every head with its evidence: ${state.fetchHeads}`);
    }
  });
}
