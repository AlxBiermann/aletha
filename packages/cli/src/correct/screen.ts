// Optional screening of what `correct collect` found (L-1, #1136, #1137): one request per commit
// with untagged comments and per agent pull request with captured review starts, through the
// accounted `decide` entry (#1133). It only reads answers with the calibrated bands of core
// (correction-screen-result.ts) and hands back what they change; collecting, counting and the one
// queue write stay in correct.ts. docs/architecture/correction-loop.md, "Screening a collection".
import { buildScreeningBatches, readScreeningBatch } from "@aletha/core";
import type {
  Correction,
  DecisionResult,
  Policy,
  ScreeningAct,
  ScreeningBatch,
  ScreeningCalibration,
  ScreeningGroup,
  ScreeningInput,
} from "@aletha/core";
import { invocation } from "../decide/index.ts";
import type { Invocation } from "../decide/index.ts";
import { modelLabel, traceLine } from "./model-id.ts";

/** Where and with what one collect run may ask: its own work context and the trusted policy. */
export interface ScreeningRun {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly policy: Policy;
  readonly calibration: Extract<ScreeningCalibration, { calibrated: true }>;
}

/** What screening changes, and what it says on stderr; every other signal stays as it is. */
export interface Screened {
  readonly omissions: readonly ScreeningAct[];
  readonly additions: readonly Correction[];
  /** Decision lines and one line per group that was not screened: no text, path or raw error. */
  readonly notes: readonly string[];
}

const groupName = (group: ScreeningGroup): string =>
  group.kind === "review" ? `pull #${String(group.pull)}` : `commit ${group.commit.slice(0, 7)}`;

const unscreened = (group: ScreeningGroup, reason: string): string =>
  `correct collect: ${groupName(group)} not screened: ${reason}; its signals are unchanged`;

/** The invocation of `run`, whose answering models may repeat none of the texts it may send. */
function boundCall({ cwd, env }: ScreeningRun, { commits, pulls }: ScreeningInput): Invocation {
  const reviews = pulls.flatMap((pull) => pull.reviews);
  return invocation({ cwd, env }, [
    ...commits.flatMap(({ candidates }) => candidates.map(({ text }) => text)),
    ...reviews.flatMap(({ body, diffHunk }) => [body, diffHunk]),
  ]);
}

/** What the reply to one batch changes; a skip or another model than the calibrated changes nothing. */
function readReply(
  batch: ScreeningBatch,
  reply: DecisionResult | { readonly skipped: string },
  { calibration, policy }: ScreeningRun,
  call: Invocation,
): Screened {
  const { group } = batch;
  const nothing = (reason: string) => ({
    omissions: [],
    additions: [],
    notes: [unscreened(group, reason)],
  });
  if ("skipped" in reply) return nothing(reply.skipped);
  if (reply.model !== calibration.model) return nothing("not the calibrated model");
  const { omissions, additions } = readScreeningBatch(batch, reply, calibration);
  const configured = policy.decisionModel?.model ?? "";
  const model = modelLabel(reply.model, (id) => call.repeatsPrivate(id, configured));
  const trace = (value: string) => (act: ScreeningAct) =>
    traceLine({ question: `${groupName(group)} ${act.question}`, value, model });
  const notes = [...omissions.map(trace("no")), ...additions.map(trace("yes"))];
  return { omissions, additions: additions.map(({ row }) => row), notes };
}

/**
 * Asks about `input`, one request per commit, then per pull request, one after another. A group
 * that is too large, or whose request fails or is not answered whole, changes nothing and the next
 * one is asked. Usage is staged for the checked-out ticket, never for a screened one.
 */
export async function screenSignals(input: ScreeningInput, run: ScreeningRun): Promise<Screened> {
  const { batches, bypassed } = buildScreeningBatches(input);
  const call = boundCall(run, input);
  const results: Screened[] = [];
  for (const batch of batches) {
    const reply = await call.decide(run.policy, run.env, batch.request);
    results.push(readReply(batch, reply, run, call));
  }
  const tooLarge = bypassed.map(({ group }) => unscreened(group, "too large"));
  const unstaged = call.accounting() === "failed" ? ["correct collect: usage not staged"] : [];
  return {
    omissions: results.flatMap(({ omissions }) => omissions),
    additions: results.flatMap(({ additions }) => additions),
    notes: [...results.flatMap(({ notes }) => notes), ...tooLarge, ...unstaged],
  };
}
