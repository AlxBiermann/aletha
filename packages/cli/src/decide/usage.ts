import { randomUUID } from "node:crypto";
import {
  advisoryUsageLine,
  UsageFileError,
  type AdvisoryUsage,
  type DecisionRequest,
  type DecisionUsage,
} from "@aletha/core";

type WithoutTicket<T> = T extends unknown ? Omit<T, "schema" | "issue"> : never;

/**
 * One POST that left the process, as #1124 records a call. The ticket is the recorder's to
 * add. Never a request, an answer, an address, a credential or a reason.
 */
export type DispatchUsage = WithoutTicket<AdvisoryUsage>;

/** A throw, or a rejection of what it returns, never reaches the advice. It is not awaited. */
export type DispatchObserver = (usage: DispatchUsage) => unknown;

export interface Dispatches {
  /** A POST leaves now. Its ID is random: not from content, the reply, a session or the time. */
  open(): void;
  /** At most once per dispatch. Without a trustworthy report the usage is unknown, never zero. */
  close(reported?: DecisionUsage): void;
}

/** What one decision sends that must not come back as a model ID. */
interface Sent {
  readonly headers: Record<string, string> | undefined;
  readonly request: Pick<DecisionRequest, "state" | "questions">;
}

// The shortest part of a model ID that is compared. Question and option names are often
// shorter (`1`, `a`, `lint`) and would otherwise turn every measurement into an unknown.
const MIN_PART = 7;

/**
 * The whole ID, and from each segment the shortest run of segments with MIN_PART characters.
 * A longer run starts with one of these, so text that holds it holds the shorter one too.
 */
function parts(model: string): string[] {
  const segments = Array.from(model.matchAll(/[^-_.]+/g), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const found = [model];
  for (const [first, { start }] of segments.entries()) {
    const last = segments.find((run, at) => at >= first && run.end - start >= MIN_PART);
    if (last) found.push(model.slice(start, last.end));
  }
  return found;
}

/** The caller's own text: credentials, state, names and wording, not the wire's field names. */
function* texts({ headers, request }: Sent): Generator<string> {
  if (headers) yield* Object.values(headers);
  yield request.state;
  for (const [name, question] of Object.entries(request.questions)) {
    yield name;
    if (question.instructions) yield question.instructions;
    const criteria: Record<string, string | null | undefined> | readonly string[] =
      question.criteria ?? [];
    for (const [option, text] of Object.entries<string | null | undefined>(criteria)) {
      if (question.type === "choice") yield option;
      if (text) yield text;
    }
  }
}

/**
 * A well-shaped model ID can still repeat what the caller sent, alone or between other
 * segments. Any occurrence counts, so a real ID that the text quotes reads as unknown too.
 * Call it only with an ID #1124 accepts: that bounds the parts.
 */
function echoed(model: string, sent: Sent): boolean {
  const found = parts(model);
  for (const text of texts(sent)) {
    if (found.some((part) => text.includes(part))) return true;
  }
  return false;
}

/** #1124 decides what a ticket may record. Any ticket number serves to ask it. */
function recordable(usage: DispatchUsage): boolean {
  try {
    advisoryUsageLine({ schema: 2, issue: 1, ...usage });
    return true;
  } catch (error) {
    if (error instanceof UsageFileError) return false;
    throw error;
  }
}

// Called at once. The executor turns its throw into a rejection, and a promise it returns is
// adopted, so neither failure reaches the advice, a retry or the deadline, nor a diagnostic.
function notify(observer: DispatchObserver, usage: DispatchUsage): void {
  void new Promise((resolve) => {
    resolve(observer(usage));
  }).catch(() => undefined);
}

/** The dispatches of one decision, in order. The provider comes from the checked policy. */
export function dispatches(
  provider: DispatchUsage["provider"],
  observer: DispatchObserver,
  sent: Sent,
): Dispatches {
  let pending: Pick<DispatchUsage, "callId" | "at" | "provider"> | undefined;
  return {
    open() {
      pending = { callId: randomUUID(), at: new Date().toISOString(), provider };
    },
    close(reported) {
      if (!pending) return;
      const dispatch = pending;
      pending = undefined;
      const measured = reported && {
        ...dispatch,
        measurement: "measured" as const,
        model: reported.model,
        input: reported.input,
        output: reported.output,
      };
      notify(
        observer,
        measured && recordable(measured) && !echoed(measured.model, sent)
          ? measured
          : { ...dispatch, measurement: "unknown" },
      );
    },
  };
}
