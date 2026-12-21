// Local-only analysis of one consented session (L-4, #1150): prepares it (transcript-input.ts),
// asks the loopback model the trusted policy names about each new human turn, in session order,
// and once more for a class only after a clear yes, through the accounted `decide` entry (#1133).
// It writes no queue and prints nothing; transcript.ts publishes what it returns.
// docs/architecture/correction-loop.md, "Transcript screening".
import {
  readTranscriptClass,
  readTranscriptScreen,
  transcriptProposal,
  transcriptScreens,
} from "@aletha/core";
import type {
  Correction,
  DecisionResult,
  TranscriptProposal,
  TranscriptScreen,
  TranscriptSignal,
} from "@aletha/core";
import { invocation } from "../decide/index.ts";
import type { Invocation } from "../decide/index.ts";
import { decisionTraces, modelLabel } from "./model-id.ts";
import type { DecisionTrace } from "./model-id.ts";
import { prepareTranscriptInput } from "./transcript-input.ts";
import type {
  TranscriptInput,
  TranscriptInputOptions,
  TranscriptInputRefusal,
  TranscriptQueue,
} from "./transcript-input.ts";

/** One clear yes: its row for the queue, always `unclassified`, and what may be shown with it. */
export interface TranscriptFinding {
  readonly row: Correction;
  readonly proposal: TranscriptProposal;
  /** The answers acted on: the screening yes, and the four answers behind a proposed class. */
  readonly decisions: readonly DecisionTrace[];
}

/** What one analysis found. It holds no text, prompt, reply, endpoint or credential. */
export interface TranscriptScreening {
  /** The work tree whose standard queue was read. */
  readonly worktree: string;
  /** What that queue was when it was read: publish only over the same. */
  readonly queue: Pick<TranscriptQueue, "revision" | "identity">;
  /** Clear yeses in session order. */
  readonly findings: readonly TranscriptFinding[];
  /** Human turns whose source the queue already holds, never asked about. */
  readonly known: number;
  readonly no: number;
  readonly unsure: number;
  /** Turns without an answer, in session order: not a no. Reasons are fixed texts. */
  readonly unavailable: readonly { readonly source: string; readonly reason: string }[];
  /** What became of the usage of its requests. */
  readonly accounting: ReturnType<Invocation["accounting"]>;
}

/** What `decide` gave for one step; undefined when the step was not sent. */
type Reply = DecisionResult | { readonly skipped: string } | undefined;
type Step = TranscriptScreen["step"];

/** Sends steps to the policy's local model, the same for the whole run. */
interface Adviser {
  readonly send: (step: Step) => Promise<Reply>;
  readonly traces: (step: Step, reply: Reply, selected?: string) => DecisionTrace[];
  readonly accounting: Invocation["accounting"];
}

/** Every text a request of the run may hold, so no answering model ID may repeat it. */
function privateTexts({ candidates, queue }: TranscriptInput): string[] {
  return [
    ...candidates.flatMap(({ window }) => [window.human, window.agent ?? ""]),
    ...queue.entries.flatMap((entry) => [entry.class, entry.note]),
  ];
}

function adviser(input: TranscriptInput, env: TranscriptInputOptions["env"]): Adviser {
  const { worktree: cwd, policy } = input;
  const call = invocation({ cwd, env }, privateTexts(input));
  const repeats = (id: string) => call.repeatsPrivate(id, policy.decisionModel.model);
  return {
    // No environment for the client: a local provider needs no credential, so none is in reach.
    send: async (step) => ("skipped" in step ? undefined : call.decide(policy, {}, step.request)),
    traces(step, reply, selected) {
      if ("skipped" in step || reply === undefined || "skipped" in reply) return [];
      const model = modelLabel(reply.model, repeats);
      return decisionTraces(step.request, reply, model, selected);
    },
    accounting: call.accounting,
  };
}

/** The class step of one clear yes, asked at most once; the row stays whatever comes back. */
async function classified(
  { send, traces }: Adviser,
  signal: TranscriptSignal,
): Promise<Pick<TranscriptFinding, "proposal" | "decisions">> {
  const reply = await send(signal.step);
  const advice = readTranscriptClass(signal, reply);
  const decisions =
    advice.proposal === null ? [] : traces(signal.step, reply, advice.proposal.class);
  return { proposal: transcriptProposal(advice), decisions };
}

/**
 * Analyses the one session `options` names, with consent for this call only, or says why nothing
 * was asked (`prepareTranscriptInput`). Policy, model, endpoint and queue are those of the
 * prepared snapshot for every request, whatever changes on disk meanwhile. Turns are asked one
 * after another and share no state; a failed request counts its turn as unavailable and the next
 * one is asked. Usage is staged for the ticket checked out at the first request, never for the
 * session or a queued source, and a failed staging changes only `accounting`.
 */
export async function screenTranscript(
  options: TranscriptInputOptions,
): Promise<TranscriptScreening | TranscriptInputRefusal> {
  const input = prepareTranscriptInput(options);
  if ("refused" in input) return input;
  const { worktree, policy, queue, candidates } = input;
  const run = { queued: queue.entries, model: policy.decisionModel.model };
  const screens = transcriptScreens(candidates, run);
  const ask = adviser(input, options.env);
  const findings: TranscriptFinding[] = [];
  const unavailable: { source: string; reason: string }[] = [];
  const counts = { no: 0, unsure: 0 };
  for (const screen of screens) {
    const reply = await ask.send(screen.step);
    const outcome = readTranscriptScreen(screen, reply);
    if (outcome.verdict === "yes") {
      const { proposal, decisions } = await classified(ask, outcome.signal);
      const screened = ask.traces(screen.step, reply);
      findings.push({ row: outcome.signal.row, proposal, decisions: [...screened, ...decisions] });
    } else if (outcome.verdict === "unavailable") {
      unavailable.push({ source: screen.candidate.source, reason: outcome.reason });
    } else counts[outcome.verdict] += 1;
  }
  return {
    worktree,
    queue: { revision: queue.revision, identity: queue.identity },
    findings,
    known: candidates.length - screens.length,
    ...counts,
    unavailable,
    accounting: ask.accounting(),
  };
}
